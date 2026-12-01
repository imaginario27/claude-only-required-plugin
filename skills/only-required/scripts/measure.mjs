#!/usr/bin/env node
// Usage: node measure.mjs [projectDir]                          measure the context this project loads
//        node measure.mjs --compare <before.json> <after.json> [--text]   difference between two measurements
//                                                                  (--text prints a bar chart instead of JSON)
// Runs `claude -p "/context"` in the project directory and parses Claude Code's own "Context Usage"
// report, so the numbers are the ones /context shows, not estimates. Every run starts a fresh
// Claude Code process, which reads the settings from disk, so it reflects changes written by
// apply.mjs without restarting the current session. `/context` is a built-in command and does not
// call the model. Read-only. Figures like "10k" are rounded by Claude Code (about 100 tokens).
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { readJson, resolveProjectDir } from './lib.mjs';

const args = process.argv.slice(2);
const TRIM_CATEGORIES = ['Skills', 'Custom agents', 'MCP tools', 'MCP server instructions'];
const BAR_WIDTH = 24;
const NOTE = 'Claude Code rounds these figures to about 100 tokens and MCP figures vary slightly between runs.';

const toTokens = (text) => {
    const m = /^([\d.]+)(k|m)?$/i.exec(text.trim());
    if (!m) return null;
    const unit = { k: 1e3, m: 1e6 }[m[2]?.toLowerCase()] ?? 1;
    return Math.round(Number(m[1]) * unit);
};

const parseReport = (text) => {
    const total = /\*\*Tokens:\*\*\s*([\d.]+[km]?)\s*\/\s*([\d.]+[km]?)/i.exec(text);
    if (!total) return null;
    const section = /### Estimated usage by category([\s\S]*?)(?:\n### |$)/.exec(text)?.[1] ?? '';
    const categories = {};
    for (const line of section.split(/\r?\n/)) {
        const cells = line.split('|').map((c) => c.trim());
        const tokens = cells.length >= 4 ? toTokens(cells[2]) : null;
        if (tokens !== null && cells[1] && cells[1] !== 'Category') categories[cells[1]] = tokens;
    }
    return { total: toTokens(total[1]), window: toTokens(total[2]), categories };
};

const measure = () => {
    const projectDir = resolveProjectDir(args[0]);
    if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
        console.error(`Project directory not found: ${projectDir}`);
        process.exit(1);
    }
    // Spawned from Node, "/context" reaches claude untouched (Git Bash would rewrite it as a path). On Windows the
    // shell resolves claude.exe or claude.cmd, and a single command string avoids Node's args-with-shell warning.
    const options = { cwd: projectDir, encoding: 'utf8', timeout: 120000 };
    const run =
        process.platform === 'win32'
            ? spawnSync('claude -p /context', { ...options, shell: true })
            : spawnSync('claude', ['-p', '/context'], options);
    if (run.error || run.status !== 0) {
        console.error(`Could not run claude: ${run.error?.message || run.stderr || `exit ${run.status}`}`);
        process.exit(1);
    }
    const report = parseReport(run.stdout);
    if (!report) {
        console.error('Could not read a Context Usage report from `claude -p "/context"`.');
        process.exit(1);
    }
    console.log(JSON.stringify({ projectDir, measuredAt: new Date().toISOString(), ...report }, null, 2));
};

const formatTokens = (n) => {
    if (n >= 1e6) return `${n / 1e6}M`;
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
};

const bar = (value, max) => {
    const filled = max > 0 ? Math.round((value / max) * BAR_WIDTH) : 0;
    return '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled);
};

const categoryRows = (before, after) => {
    const max = Math.max(1, ...TRIM_CATEGORIES.flatMap((name) => [before.categories[name] ?? 0, after.categories[name] ?? 0]));
    return TRIM_CATEGORIES.filter((name) => (before.categories[name] ?? 0) > 0 || (after.categories[name] ?? 0) > 0).flatMap((name) => {
        const [b, a] = [before.categories[name] ?? 0, after.categories[name] ?? 0];
        const sign = a < b ? '-' : '+';
        const delta = a === b ? 'no change' : `${sign}${formatTokens(Math.abs(b - a))}`;
        return [
            `${name.padEnd(24)} before ${bar(b, max)} ${formatTokens(b).padStart(6)}`,
            `${''.padEnd(24)} after  ${bar(a, max)} ${formatTokens(a).padStart(6)}   ${delta}`,
        ];
    });
};

const renderChart = (before, after, attributable) => {
    const share = before.window ? ((attributable / before.window) * 100).toFixed(1) : '?';
    return [
        'Context loaded at startup, before and after (from /context)',
        '',
        ...categoryRows(before, after),
        '',
        `Saved: about ${formatTokens(attributable)} tokens (${share}% of the ${formatTokens(before.window ?? 0)} window)`,
        `Total in context: ${formatTokens(before.total)} -> ${formatTokens(after.total)}, which also includes shifts unrelated to the trim`,
        `Approximate: ${NOTE}`,
    ].join('\n');
};

const compare = () => {
    const [beforeFile, afterFile] = args.slice(1).filter((a) => !a.startsWith('--'));
    const before = readJson(beforeFile);
    const after = readJson(afterFile);
    if (!before?.categories || !after?.categories) {
        console.error('Usage: node measure.mjs --compare <before.json> <after.json>');
        process.exit(1);
    }
    const names = [...new Set([...Object.keys(before.categories), ...Object.keys(after.categories)])];
    const byCategory = Object.fromEntries(
        names
            .map((name) => [name, { before: before.categories[name] ?? 0, after: after.categories[name] ?? 0 }])
            .map(([name, v]) => [name, { ...v, saved: v.before - v.after }])
            .filter(([, v]) => v.saved !== 0),
    );
    // "System tools" and the deferred rows move on their own between runs, so the headline figure only sums
    // the categories that turning off plugins, skills and MCP servers can change.
    const attributable = TRIM_CATEGORIES.reduce((sum, name) => sum + (byCategory[name]?.saved ?? 0), 0);
    const result = {
        approximate: true,
        note: NOTE,
        before: before.total,
        after: after.total,
        saved: before.total - after.total,
        attributable,
        window: after.window,
        byCategory,
    };
    if (args.includes('--text')) console.log(renderChart(before, after, attributable));
    else console.log(JSON.stringify(result, null, 2));
};

if (args[0] === '--compare') compare();
else measure();
