#!/usr/bin/env node
// Usage: node inventory.mjs [projectDir] [--connectors "claude.ai A,claude.ai B"] [--table]
// (--table prints markdown tables instead of JSON)
// Prints a JSON inventory of everything that can load into a Claude Code session for this project:
// plugins, MCP servers (user, local, project, claude.ai connectors) and skills, each with its
// current state here and a rough token estimate. Read-only.
import fs from 'node:fs';
import path from 'node:path';
import {
    CLAUDE_DIR,
    CLAUDE_JSON,
    approxTokens,
    listSkillDirs,
    matchingProjectKeys,
    parseFrontmatter,
    readJson,
    resolveProjectDir,
    safeReaddir,
} from './lib.mjs';

const args = process.argv.slice(2);
const flagValue = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
};
const positionalArg = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--connectors');
const projectDir = resolveProjectDir(positionalArg);

if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
    console.error(`Project directory not found: ${projectDir}`);
    process.exit(1);
}

// ---------- settings in the three scopes (low to high precedence) ----------
const files = {
    user: path.join(CLAUDE_DIR, 'settings.json'),
    project: path.join(projectDir, '.claude', 'settings.json'),
    local: path.join(projectDir, '.claude', 'settings.local.json'),
};
const SCOPES = ['user', 'project', 'local'];
const settings = Object.fromEntries(SCOPES.map((scope) => [scope, readJson(files[scope]) || {}]));

/** Merge an object-valued setting key by key; remember which scope set each entry last. */
const mergeObjectSetting = (key) => {
    const merged = {};
    for (const scope of SCOPES) {
        for (const [k, value] of Object.entries(settings[scope][key] || {})) merged[k] = { value, scope };
    }
    return merged;
};
/** Union of an array-valued setting across scopes. */
const mergeArraySetting = (key) => [...new Set(SCOPES.flatMap((scope) => settings[scope][key] || []))];
/** Scalar setting: the highest-precedence scope that defines it. */
const scalarSetting = (key) => {
    const scope = SCOPES.findLast((s) => key in settings[s]);
    return scope ? { value: settings[scope][key], scope } : undefined;
};

const claudeJson = readJson(CLAUDE_JSON) || {};
const projectKeys = matchingProjectKeys(claudeJson, projectDir);
const projectEntries = projectKeys.map((k) => claudeJson.projects[k]);

// ---------- plugins ----------
const enabledPlugins = mergeObjectSetting('enabledPlugins');
const installed = readJson(path.join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'))?.plugins || {};

const countSkills = (dir) =>
    listSkillDirs(path.join(dir, 'skills')).map((s) => {
        const fm = parseFrontmatter(fs.readFileSync(s.file, 'utf8'));
        return approxTokens(`${fm.name || s.folder} ${fm.description || ''}`);
    });

const countCommands = (dir) =>
    safeReaddir(path.join(dir, 'commands'))
        .filter((n) => n.endsWith('.md'))
        .map((n) => {
            const fm = parseFrontmatter(fs.readFileSync(path.join(dir, 'commands', n), 'utf8'));
            return approxTokens(`${n} ${fm.description || ''}`);
        });

const describePluginDir = (dir) => {
    if (!dir || !fs.existsSync(dir)) return { skills: 0, commands: 0, hasMcp: false, hasHooks: false, approxTokens: 0 };
    const skillTokens = countSkills(dir);
    const commandTokens = countCommands(dir);
    const manifest = readJson(path.join(dir, '.claude-plugin', 'plugin.json')) || {};
    return {
        skills: skillTokens.length,
        commands: commandTokens.length,
        hasMcp: fs.existsSync(path.join(dir, '.mcp.json')) || Boolean(manifest.mcpServers),
        hasHooks: fs.existsSync(path.join(dir, 'hooks', 'hooks.json')) || Boolean(manifest.hooks),
        approxTokens: [...skillTokens, ...commandTokens].reduce((a, b) => a + b, 0),
    };
};

const pluginIds = [...new Set([...Object.keys(installed), ...Object.keys(enabledPlugins)])];
const plugins = pluginIds.map((id) => {
    const [name, marketplace] = id.split('@');
    const entries = installed[id] || [];
    const entry = entries.find((e) => e.scope === 'user') || entries[0];
    const enabled = enabledPlugins[id];
    return {
        id,
        name,
        marketplace,
        version: entry?.version,
        installed: entries.length > 0,
        enabled: enabled?.value === true,
        setIn: enabled?.scope ?? null,
        ...describePluginDir(entry?.installPath),
    };
});

// ---------- MCP servers and connectors ----------
const disabledMcpServers = new Set(projectEntries.flatMap((e) => e.disabledMcpServers || []));
const disabledJson = new Set([
    ...mergeArraySetting('disabledMcpjsonServers'),
    ...projectEntries.flatMap((e) => e.disabledMcpjsonServers || []),
]);
const enabledJson = new Set([
    ...mergeArraySetting('enabledMcpjsonServers'),
    ...projectEntries.flatMap((e) => e.enabledMcpjsonServers || []),
]);
const enableAllProject = scalarSetting('enableAllProjectMcpServers')?.value === true;
const connectorsOff = scalarSetting('disableClaudeAiConnectors');

const describeServer = (cfg) => cfg?.url || [cfg?.command, ...(cfg?.args || [])].filter(Boolean).join(' ') || undefined;
const serverState = (name) => (disabledMcpServers.has(name) ? 'disabled' : 'enabled');

const projectFileState = (name) => {
    if (disabledJson.has(name)) return 'disabled';
    return enabledJson.has(name) || enableAllProject ? 'enabled' : 'pending-approval';
};

const connectorState = (name) => {
    if (connectorsOff?.value === true) return `disabled (disableClaudeAiConnectors in ${connectorsOff.scope})`;
    return serverState(name);
};

const userServers = Object.entries(claudeJson.mcpServers || {}).map(([name, cfg]) => ({
    name,
    source: 'user',
    target: describeServer(cfg),
    state: serverState(name),
}));

const localServers = [...new Map(projectEntries.flatMap((e) => Object.entries(e.mcpServers || {}))).entries()].map(([name, cfg]) => ({
    name,
    source: 'local',
    target: describeServer(cfg),
    state: serverState(name),
}));

const projectMcpFile = readJson(path.join(projectDir, '.mcp.json'));
const projectFileServers = Object.entries(projectMcpFile?.mcpServers || {}).map(([name, cfg]) => ({
    name,
    source: 'project (.mcp.json, shared)',
    target: describeServer(cfg),
    state: projectFileState(name),
}));

const extraConnectors = (flagValue('--connectors') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const connectors = [...new Set([...(claudeJson.claudeAiMcpEverConnected || []), ...extraConnectors])].map((name) => ({
    name,
    source: 'claude.ai connector',
    state: connectorState(name),
}));

const mcpServers = [...userServers, ...localServers, ...projectFileServers, ...connectors];

// ---------- skills ----------
const overrides = mergeObjectSetting('skillOverrides');

const collectSkills = (dir, source, opts) =>
    listSkillDirs(dir, opts).map((s) => {
        const fm = parseFrontmatter(fs.readFileSync(s.file, 'utf8'));
        const name = fm.name || s.folder;
        return {
            name,
            source,
            state: overrides[name]?.value || 'on',
            overriddenIn: overrides[name]?.scope ?? null,
            approxTokens: approxTokens(`${name} ${fm.description || ''}`),
            description: (fm.description || '').slice(0, 160),
        };
    });

const syncedRoot = path.join(CLAUDE_DIR, 'skills', 'synced');
const syncedSkills = safeReaddir(syncedRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .flatMap((d) => collectSkills(path.join(syncedRoot, d.name), 'claude.ai (synced)'));

const skills = [
    ...collectSkills(path.join(CLAUDE_DIR, 'skills'), 'user', { skip: ['synced'] }),
    ...syncedSkills,
    ...collectSkills(path.join(projectDir, '.claude', 'skills'), 'project (shared)'),
];

// ---------- light project signals for the analysis step ----------
const topLevel = safeReaddir(projectDir)
    .filter((n) => n !== 'node_modules' && n !== '.git')
    .slice(0, 80);
const pkg = readJson(path.join(projectDir, 'package.json'));
const composer = readJson(path.join(projectDir, 'composer.json'));
const projectSignals = {
    topLevel,
    dependencies: pkg ? Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).slice(0, 120) : [],
    composer: composer ? Object.keys({ ...composer.require, ...composer['require-dev'] }).slice(0, 60) : [],
    flags: {
        claudeMd: fs.existsSync(path.join(projectDir, 'CLAUDE.md')) || fs.existsSync(path.join(projectDir, '.claude', 'CLAUDE.md')),
        readme: topLevel.some((n) => /^readme/i.test(n)),
        docker: topLevel.some((n) => /^(docker-compose|compose)\.ya?ml$/i.test(n) || n === 'Dockerfile'),
        projectMcpFile: Boolean(projectMcpFile),
        sharedSettings: fs.existsSync(files.project),
    },
};

const sumTokens = (list) => list.reduce((n, x) => n + (x.approxTokens || 0), 0);

const totals = {
    pluginTokensEnabled: sumTokens(plugins.filter((p) => p.enabled)),
    skillTokensOn: sumTokens(skills.filter((s) => s.state === 'on')),
    note: 'approxTokens = characters / 4 of names + descriptions. MCP tools are deferred (tool search), so only their names load; they are not counted.',
};

// ---------- --table: the same inventory as markdown tables for the terminal ----------
const mdTable = (headers, rows) => {
    const line = (cells) => `| ${cells.join(' | ')} |`;
    return [line(headers), line(headers.map((h) => (h.startsWith('Tokens') ? '---:' : '---'))), ...rows.map(line)].join('\n');
};
const byTokens = (a, b) => (b.approxTokens || 0) - (a.approxTokens || 0);
const tokenCell = (item) => (item.approxTokens ? `~${item.approxTokens}` : '-');
const withScope = (label, scope) => (scope ? `${label} (${scope})` : label);
const pluginState = (p) => (p.enabled ? 'on' : withScope('off', p.setIn));
const skillState = (s) => (s.state === 'on' ? 'on' : withScope('off', s.overriddenIn));

const renderTables = () =>
    [
        `**Plugins** (${plugins.filter((p) => p.enabled).length} on of ${plugins.length})`,
        mdTable(
            ['Plugin', 'Skills', 'State', 'Tokens (est.)'],
            [...plugins].sort(byTokens).map((p) => [p.id, String(p.skills), pluginState(p), tokenCell(p)]),
        ),
        `**MCP servers and connectors** (${mcpServers.length})`,
        mdTable(
            ['Name', 'Source', 'State'],
            mcpServers.map((m) => [m.name, m.source, m.state]),
        ),
        `**Skills** (${skills.filter((s) => s.state === 'on').length} on of ${skills.length}, outside plugins)`,
        mdTable(
            ['Skill', 'Source', 'State', 'Tokens (est.)'],
            [...skills].sort(byTokens).map((s) => [s.name, s.source, skillState(s), tokenCell(s)]),
        ),
        `Loaded now: about ${totals.pluginTokensEnabled + totals.skillTokensOn} tokens of plugin and skill names and descriptions (estimate; MCP tools are deferred).`,
    ].join('\n\n');

if (args.includes('--table')) {
    console.log(renderTables());
} else {
    console.log(
        JSON.stringify(
            {
                projectDir,
                settingsFiles: files,
                claudeJsonProjectKeys: projectKeys,
                plugins,
                mcpServers,
                skills,
                projectSignals,
                totals,
            },
            null,
            2,
        ),
    );
}
