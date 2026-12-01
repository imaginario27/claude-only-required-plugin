#!/usr/bin/env node
// Usage:
//   node apply.mjs <plan.json> [--dry-run]     apply a plan
//   node apply.mjs --reset [projectDir] [--dry-run]   undo what earlier applies wrote in local scope
//
// Plan format (every field optional except projectDir):
// {
//   "projectDir": "C:/path/to/project",
//   "confirmedShared": false,            // must be true to write anything under "team"
//   "gitignore": false,                  // true: append .claude/settings.local.json to .gitignore if it is not ignored
//   "team": {                            // SHARED: written to files that are committed
//     "plugins": ["name@marketplace"],                         // .claude/settings.json enabledPlugins: true
//     "marketplaces": { "name": { "source": { "source": "github", "repo": "owner/repo" } } },
//     "skillOverrides": { "skill-name": "off" },
//     "mcpServers": { "server": { "type": "http", "url": "https://..." } }   // .mcp.json
//   },
//   "off": {                             // PERSONAL, this project only: never committed
//     "plugins": ["name@marketplace"],                         // .claude/settings.local.json enabledPlugins: false
//     "skills": ["skill-name"] | { "skill-name": "name-only" },  // skillOverrides (default "off")
//     "mcpServers": ["airui", "claude.ai Notion"],             // ~/.claude.json projects[path].disabledMcpServers
//     "projectMcpServers": ["server"],                         // settings.local.json disabledMcpjsonServers
//     "allConnectors": false                                   // settings.local.json disableClaudeAiConnectors
//   }
// }
// Never writes ~/.claude/settings.json. Backs every touched file up and keeps a journal so --reset can undo local changes.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
    CLAUDE_DIR,
    CLAUDE_JSON,
    deepEqual,
    matchingProjectKeys,
    normKey,
    readJson,
    readTextIfExists,
    resolveProjectDir,
    writeJsonAtomic,
} from './lib.mjs';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const positionalArg = argv.find((a) => !a.startsWith('--'));

const fail = (msg) => {
    console.error(`only-required: ${msg}`);
    process.exit(1);
};
const print = (obj) => console.log(JSON.stringify(obj, null, 2));

const STATE_DIR = path.join(CLAUDE_DIR, 'only-required');
const SKILL_STATES = new Set(['on', 'name-only', 'user-invocable-only', 'off']);
const PLUGIN_ID = /^[\w.-]+@[\w.-]+$/;
const SKILL_NAME = /^[\w.:-]+$/;
const SELF = 'only-required';

// ---------- paths, state and backups ----------
const projectHash = (dir) => crypto.createHash('sha1').update(normKey(dir)).digest('hex').slice(0, 12);
const journalFile = (dir) => path.join(STATE_DIR, 'journal', `${projectHash(dir)}.json`);
const stamp = () => new Date().toISOString().replaceAll(/[:.]/g, '-');
const backupDirFor = (dir, prefix = '') => path.join(STATE_DIR, 'backups', projectHash(dir), `${prefix}${stamp()}`);

const backupFile = (file, dir) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, file.replaceAll(/[:\\/]/g, '_')));
};

const saveJournal = (file, journal) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(journal, null, 2));
};

const valueAt = (obj, keyPath) => keyPath.reduce((node, key) => node?.[key], obj);

// ---------- a tiny transactional JSON editor ----------
const createEditor = () => {
    const docs = new Map(); // file -> { obj, text, existed }
    const changes = [];

    const load = (file) => {
        if (!docs.has(file)) {
            const text = readTextIfExists(file);
            docs.set(file, { obj: text === null ? {} : readJson(file) || {}, text, existed: text !== null });
        }
        return docs.get(file);
    };

    /** The object that holds the last key of keyPath, creating objects on the way. */
    const parentOf = (doc, keyPath) =>
        keyPath.slice(0, -1).reduce((node, key) => {
            if (typeof node[key] !== 'object' || node[key] === null || Array.isArray(node[key])) node[key] = {};
            return node[key];
        }, doc.obj);

    const set = (file, scope, keyPath, value) => {
        const doc = load(file);
        const parent = parentOf(doc, keyPath);
        const last = keyPath.at(-1);
        const existed = Object.hasOwn(parent, last);
        if (existed && deepEqual(parent[last], value)) return false;
        changes.push({ file, scope, keyPath, op: 'set', existed, before: parent[last], value, fileCreated: !doc.existed });
        parent[last] = value;
        return true;
    };

    /** Add items to an array setting; returns the items that were actually new. */
    const addToArray = (file, scope, keyPath, items) => {
        const doc = load(file);
        const parent = parentOf(doc, keyPath);
        const last = keyPath.at(-1);
        const existed = Array.isArray(parent[last]);
        const current = existed ? parent[last] : [];
        const added = items.filter((i) => !current.includes(i));
        if (added.length === 0) return [];
        changes.push({ file, scope, keyPath, op: 'arrayAdd', existed, items: added, fileCreated: !doc.existed });
        parent[last] = [...current, ...added];
        return added;
    };

    const commit = (backupDir) => {
        for (const file of new Set(changes.map((c) => c.file))) {
            const doc = docs.get(file);
            if (doc.existed) backupFile(file, backupDir);
            writeJsonAtomic(file, doc.obj, doc.text);
        }
    };

    return { docs, changes, load, set, addToArray, commit };
};

const summarize = (c) => ({
    scope: c.scope,
    file: c.file,
    key: c.keyPath.join('.'),
    change: c.op === 'arrayAdd' ? `add ${JSON.stringify(c.items)}` : `set ${JSON.stringify(c.value)}`,
});

/** Re-read each file from disk and confirm the change is really there. */
const isApplied = (c) => {
    const node = valueAt(readJson(c.file), c.keyPath);
    return c.op === 'set' ? deepEqual(node, c.value) : Array.isArray(node) && c.items.every((i) => node.includes(i));
};
const verify = (changes) => changes.filter((c) => !isApplied(c)).map(summarize);

// ---------- validation ----------
const SENSITIVE_KEY = /key|token|secret|passw|auth|credential/i;
const URL_SECRET = /[?&](api[_-]?key|key|token|access_token|secret)=(?!\$\{)[^&]+/i;
const isReference = (v) => /\$\{[^}]+\}/.test(v);

const literalEntries = (name, section, obj) =>
    Object.entries(obj || {})
        .filter(([k, v]) => SENSITIVE_KEY.test(k) && typeof v === 'string' && !isReference(v))
        .map(([k]) => `${name}.${section}.${k}`);

const literalArgs = (name, args) =>
    (args || []).flatMap((a) => {
        const m = typeof a === 'string' ? /^--?([\w-]+)=(.*)$/.exec(a) : null;
        return m && SENSITIVE_KEY.test(m[1]) && !isReference(m[2]) ? [`${name}.args (${m[1]})`] : [];
    });

const literalUrl = (name, url) => (typeof url === 'string' && URL_SECRET.test(url) ? [`${name}.url (query secret)`] : []);

const findLiteralSecrets = (name, cfg) => {
    const c = cfg ?? {};
    return [
        ...literalEntries(name, 'env', c.env),
        ...literalEntries(name, 'headers', c.headers),
        ...literalArgs(name, c.args),
        ...literalUrl(name, c.url),
    ];
};

const offSkillEntries = (off) => (Array.isArray(off.skills) ? off.skills.map((n) => [n, 'off']) : Object.entries(off.skills || {}));
const isSelfSkill = (name) => name === SELF || name.startsWith(`${SELF}:`);
const hasEntries = (v) => Boolean(v) && Object.keys(v).length > 0;

const validatePlugins = ({ team = {}, off = {} }) => {
    const errors = [...(team.plugins || []), ...(off.plugins || [])]
        .filter((id) => !PLUGIN_ID.test(id))
        .map((id) => `invalid plugin id: ${id}`);
    if ((off.plugins || []).some((id) => id.split('@')[0] === SELF)) errors.push('refusing to turn off the only-required plugin itself.');
    return errors;
};

const validateSkills = ({ team = {}, off = {} }) => {
    const errors = [];
    for (const [name, state] of [...offSkillEntries(off), ...Object.entries(team.skillOverrides || {})]) {
        if (!SKILL_NAME.test(name)) errors.push(`invalid skill name: ${name}`);
        if (isSelfSkill(name)) errors.push('refusing to turn off the only-required skill itself.');
        if (!SKILL_STATES.has(state)) errors.push(`invalid skillOverrides value: ${state}`);
    }
    return errors;
};

const validateServers = ({ team = {}, off = {} }) => {
    const errors = [];
    for (const n of [...(off.mcpServers || []), ...(off.projectMcpServers || [])]) {
        if (typeof n !== 'string' || !n.trim()) errors.push('MCP server names must be non-empty strings.');
        else if (n.includes(SELF)) errors.push('refusing to touch a server that belongs to only-required.');
    }
    for (const [name, cfg] of Object.entries(team.mcpServers || {})) {
        errors.push(...findLiteralSecrets(name, cfg).map((p) => `literal secret in shared MCP config (${p}); use \${ENV_VAR} instead.`));
    }
    return errors;
};

const validate = (plan) => {
    const errors = [...validatePlugins(plan), ...validateSkills(plan), ...validateServers(plan)];
    const writesShared = Object.values(plan.team || {}).some(hasEntries);
    if (writesShared && plan.confirmedShared !== true) {
        errors.push('plan.team writes shared files: set "confirmedShared": true only after the user confirmed.');
    }
    return errors;
};

// ---------- building the changes from a plan ----------
const applyTeam = (team, projectDir, editor) => {
    const shared = path.join(projectDir, '.claude', 'settings.json');
    const mcpFile = path.join(projectDir, '.mcp.json');
    const skipped = [];
    for (const id of team.plugins || []) editor.set(shared, 'shared', ['enabledPlugins', id], true);
    for (const [name, def] of Object.entries(team.marketplaces || {})) {
        if (editor.load(shared).obj.extraKnownMarketplaces?.[name])
            skipped.push(`marketplace "${name}" already declared in .claude/settings.json`);
        else editor.set(shared, 'shared', ['extraKnownMarketplaces', name], def);
    }
    for (const [name, state] of Object.entries(team.skillOverrides || {})) editor.set(shared, 'shared', ['skillOverrides', name], state);
    for (const [name, cfg] of Object.entries(team.mcpServers || {})) {
        if (editor.load(mcpFile).obj.mcpServers?.[name]) skipped.push(`MCP server "${name}" already in .mcp.json`);
        else editor.set(mcpFile, 'shared', ['mcpServers', name], cfg);
    }
    return skipped;
};

/** disabledMcpServers lives in ~/.claude.json under every spelling of this project's path. */
const disableInClaudeJson = (names, projectDir, editor) => {
    const keys = matchingProjectKeys(editor.load(CLAUDE_JSON).obj, projectDir);
    const targets = keys.length > 0 ? keys : [projectDir.replaceAll('\\', '/')];
    for (const key of targets) editor.addToArray(CLAUDE_JSON, 'local', ['projects', key, 'disabledMcpServers'], names);
};

const applyOff = (off, projectDir, editor) => {
    const local = path.join(projectDir, '.claude', 'settings.local.json');
    for (const id of off.plugins || []) editor.set(local, 'local', ['enabledPlugins', id], false);
    for (const [name, state] of offSkillEntries(off)) editor.set(local, 'local', ['skillOverrides', name], state);
    if (off.projectMcpServers?.length) editor.addToArray(local, 'local', ['disabledMcpjsonServers'], off.projectMcpServers);
    if (off.allConnectors === true) editor.set(local, 'local', ['disableClaudeAiConnectors'], true);
    if (off.mcpServers?.length) disableInClaudeJson(off.mcpServers, projectDir, editor);
};

const applyPlan = (plan, projectDir, editor) => {
    const skipped = applyTeam(plan.team || {}, projectDir, editor);
    applyOff(plan.off || {}, projectDir, editor);
    return skipped;
};

const gitignoreStatus = (projectDir) => {
    try {
        // git is resolved from PATH on purpose: it is the user's own tool and the call is read-only.
        execFileSync('git', ['-C', projectDir, 'check-ignore', '-q', '.claude/settings.local.json'], { stdio: 'ignore' }); // NOSONAR
        return 'ignored';
    } catch (e) {
        return e.status === 1 ? 'not-ignored' : 'not-a-git-repo';
    }
};

/** Add the local settings file to .gitignore when asked to; otherwise warn. Returns the final state. */
const handleGitignore = (plan, projectDir, editor, warnings) => {
    if (!editor.changes.some((c) => c.file.endsWith('settings.local.json'))) return 'n/a';
    const state = gitignoreStatus(projectDir);
    if (state !== 'not-ignored') return state;
    if (plan.gitignore === true && !dryRun) {
        const file = path.join(projectDir, '.gitignore');
        const prev = readTextIfExists(file) ?? '';
        fs.writeFileSync(file, `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}.claude/settings.local.json\n`);
        return 'added-to-.gitignore';
    }
    warnings.push(
        '.claude/settings.local.json is NOT git-ignored. Ask the user, then re-run with "gitignore": true (or add the line manually).',
    );
    return state;
};

// ---------- apply ----------
const writeAndRecord = (editor, projectDir, backupDir) => {
    editor.commit(backupDir);
    const file = journalFile(projectDir);
    const journal = readJson(file) || { applies: [] };
    journal.applies.push({ at: new Date().toISOString(), projectDir, changes: editor.changes });
    saveJournal(file, journal);
    return verify(editor.changes);
};

const runApply = (planPath) => {
    const plan = readJson(path.resolve(planPath));
    if (!plan) fail(`plan file not found: ${planPath}`);
    if (!plan.projectDir) fail('plan.projectDir is required.');
    const projectDir = resolveProjectDir(plan.projectDir);
    if (!fs.existsSync(projectDir)) fail(`project directory not found: ${projectDir}`);

    const errors = validate(plan);
    if (errors.length > 0) {
        console.error(JSON.stringify({ applied: false, errors }, null, 2));
        process.exit(2);
    }

    const editor = createEditor();
    const skipped = applyPlan(plan, projectDir, editor);
    if (editor.changes.length === 0) {
        print({ applied: !dryRun, dryRun, changes: [], skipped, note: 'Nothing to change: the configuration already matches the plan.' });
        return;
    }

    const warnings = [];
    const backupDir = backupDirFor(projectDir);
    const failures = dryRun ? [] : writeAndRecord(editor, projectDir, backupDir);
    if (failures.length > 0) {
        warnings.push(
            'Some changes were not found on disk after writing (a running Claude Code session may have overwritten the file). Use /mcp, /skills or /plugin to set them from inside the session.',
        );
    }
    const gitignore = handleGitignore(plan, projectDir, editor, warnings);

    print({
        applied: !dryRun,
        dryRun,
        changes: editor.changes.map(summarize),
        skipped,
        warnings,
        verified: dryRun ? null : failures.length === 0,
        gitignore,
        backupDir: dryRun ? null : backupDir,
        next: 'Restart the Claude Code session, then run /context to compare.',
    });
};

// ---------- reset: revert local-scope changes recorded in the journal ----------
const isEmptyObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;

/** After reverting a key, drop the empty containers above it (never a top-level key of ~/.claude.json such as `projects`). */
const pruneUp = (root, keyPath, file) => {
    const minDepth = file === CLAUDE_JSON ? 2 : 1;
    for (let depth = keyPath.length - 1; depth >= minDepth; depth--) {
        const node = valueAt(root, keyPath.slice(0, depth - 1));
        const key = keyPath[depth - 1];
        if (!isEmptyObject(node?.[key])) break;
        delete node[key];
    }
};

const pruneEmpty = (obj) => {
    for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            pruneEmpty(v);
            if (isEmptyObject(v)) delete obj[k];
        }
    }
};

const revertChange = (doc, change) => {
    const parent = valueAt(doc.obj, change.keyPath.slice(0, -1));
    if (!parent) return;
    const last = change.keyPath.at(-1);
    if (change.op === 'set') {
        if (change.existed) parent[last] = change.before;
        else delete parent[last];
    } else if (Array.isArray(parent[last])) {
        parent[last] = parent[last].filter((i) => !change.items.includes(i));
        if (parent[last].length === 0 && !change.existed) delete parent[last];
    }
    if (!change.existed) pruneUp(doc.obj, change.keyPath, change.file);
};

/** Write the reverted documents. Returns the files that were deleted because the skill had created them. */
const writeReverted = (docs, localChanges, backupDir) => {
    const removed = [];
    for (const [file, doc] of docs) {
        const createdByUs = localChanges.some((c) => c.file === file && c.fileCreated);
        if (createdByUs) pruneEmpty(doc.obj);
        const empty = Object.keys(doc.obj).length === 0;
        if (doc.existed) backupFile(file, backupDir);
        if (createdByUs && empty) {
            fs.rmSync(file, { force: true });
            removed.push(file);
        } else if (doc.existed || !empty) {
            writeJsonAtomic(file, doc.obj, doc.text);
        }
    }
    return removed;
};

const withoutLocalChanges = (journal) => ({
    ...journal,
    applies: journal.applies
        .map((a) => ({ ...a, changes: a.changes.filter((c) => c.scope !== 'local') }))
        .filter((a) => a.changes.length > 0),
});

const runReset = (projectDir) => {
    const file = journalFile(projectDir);
    const journal = readJson(file) || { applies: [] };
    const localChanges = journal.applies.flatMap((a) => a.changes.filter((c) => c.scope === 'local')).reverse();
    if (localChanges.length === 0) {
        print({ reset: true, reverted: [], note: 'Nothing recorded for this project: no local changes to revert.' });
        return;
    }

    const editor = createEditor();
    for (const change of localChanges) revertChange(editor.load(change.file), change);

    let deletedFiles = [];
    if (!dryRun) {
        deletedFiles = writeReverted(editor.docs, localChanges, backupDirFor(projectDir, 'reset-'));
        saveJournal(file, withoutLocalChanges(journal));
    }
    print({
        reset: true,
        dryRun,
        reverted: localChanges.map(summarize),
        deletedFiles,
        sharedFilesUntouched: 'Shared files (.claude/settings.json, .mcp.json) are never reverted automatically: use git.',
        next: 'Restart the Claude Code session for the changes to take effect.',
    });
};

// ---------- main ----------
if (argv.includes('--reset')) runReset(resolveProjectDir(positionalArg));
else if (positionalArg) runApply(positionalArg);
else fail('usage: node apply.mjs <plan.json> [--dry-run]  |  node apply.mjs --reset [projectDir]');
