// Shared helpers for inventory.mjs and apply.mjs. Node 18+, no dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();
export const CLAUDE_DIR = path.join(HOME, '.claude');
export const CLAUDE_JSON = path.join(HOME, '.claude.json');

/** Read a text file. Returns null when it does not exist. */
export const readTextIfExists = (file) => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
    }
};

/** Read a JSON file. Returns null when it does not exist; throws a clear error when it is invalid. */
export const readJson = (file) => {
    const raw = readTextIfExists(file);
    if (raw === null) return null;
    const text = raw.replace(/^﻿/, '');
    if (text.trim() === '') return {};
    try {
        return JSON.parse(text);
    } catch (e) {
        throw new Error(`Cannot parse ${file}: ${e.message}`);
    }
};

/** Directory entries, or an empty list when the directory cannot be read. */
export const safeReaddir = (dir, options) => {
    try {
        return fs.readdirSync(dir, options);
    } catch {
        return [];
    }
};

/** Resolve a project directory, accepting Git Bash style paths (/c/Users/...) on Windows. */
export const resolveProjectDir = (input) => {
    const raw = input || process.cwd();
    const gitBash = process.platform === 'win32' ? /^\/([a-zA-Z])\/(.*)$/.exec(raw) : null;
    return path.resolve(gitBash ? `${gitBash[1]}:/${gitBash[2]}` : raw);
};

const trimTrailingSlashes = (s) => {
    let end = s.length;
    while (end > 0 && s[end - 1] === '/') end--;
    return s.slice(0, end);
};

/** Normalized key used to compare project paths (forward slashes, no trailing slash, case-insensitive on Windows). */
export const normKey = (p) => {
    const normalized = trimTrailingSlashes(path.resolve(p).replaceAll('\\', '/'));
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

/** Keys of ~/.claude.json `projects` that point to projectDir (Claude Code may store several spellings). */
export const matchingProjectKeys = (claudeJson, projectDir) => {
    const target = normKey(projectDir);
    return Object.keys(claudeJson?.projects || {}).filter((k) => normKey(k) === target);
};

/** Indented lines that continue the value of the frontmatter key at `start`. */
const collectIndented = (lines, start) => {
    const parts = [];
    let last = start;
    while (last + 1 < lines.length && /^\s+\S/.test(lines[last + 1])) {
        last++;
        parts.push(lines[last].trim());
    }
    return { text: parts.join(' '), last };
};

/** Lines between the opening and closing `---` of a frontmatter block, or null when there is none. */
const frontmatterLines = (text) => {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    if (lines[0] !== '---') return null;
    const end = lines.indexOf('---', 1);
    return end === -1 ? null : lines.slice(1, end);
};

/** Split a `key: value` frontmatter line, or null when the line is not one. */
const splitKeyValue = (line) => {
    const colon = line.indexOf(':');
    const key = line.slice(0, colon);
    return colon > 0 && /^[\w-]+$/.test(key) ? { key, value: line.slice(colon + 1).trim() } : null;
};

/** Minimal frontmatter reader: handles plain, quoted and folded/literal block scalars. */
export const parseFrontmatter = (text) => {
    const lines = frontmatterLines(text);
    const out = {};
    if (!lines) return out;
    let i = 0;
    while (i < lines.length) {
        const kv = splitKeyValue(lines[i]);
        const { text: rest, last } = collectIndented(lines, i);
        if (kv) {
            const inline = /^[>|][+-]?$/.test(kv.value) ? '' : kv.value;
            out[kv.key] = [inline, rest]
                .filter(Boolean)
                .join(' ')
                .trim()
                .replace(/^(["'])([\s\S]*)\1$/, '$2');
        }
        i = (kv ? last : i) + 1;
    }
    return out;
};

/** Rough token estimate (about 4 characters per token). */
export const approxTokens = (text) => Math.ceil((text || '').length / 4);

/** Skill folders (those containing SKILL.md) directly inside `dir`. */
export const listSkillDirs = (dir, { skip = [] } = {}) =>
    safeReaddir(dir, { withFileTypes: true })
        .filter((e) => !e.name.startsWith('.') && !skip.includes(e.name))
        .map((e) => ({ folder: e.name, file: path.join(dir, e.name, 'SKILL.md') }))
        .filter((s) => fs.existsSync(s.file));

/** Detect the indentation of an existing JSON text so edits keep the file's style. */
export const detectIndent = (text) => /^[{[]\r?\n([ \t]+)\S/.exec(text)?.[1] ?? '  ';

/** Write JSON atomically (temp file + rename), keeping the original indentation. */
export const writeJsonAtomic = (file, obj, originalText) => {
    const indent = originalText ? detectIndent(originalText) : '  ';
    const body = `${JSON.stringify(obj, null, indent)}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.only-required-${process.pid}.tmp`;
    fs.writeFileSync(tmp, body, 'utf8');
    try {
        fs.renameSync(tmp, file);
    } catch (e) {
        fs.rmSync(tmp, { force: true });
        // Windows can refuse to replace a file another process holds open: fall back to a direct write.
        if (e.code !== 'EPERM' && e.code !== 'EBUSY') throw e;
        fs.writeFileSync(file, body, 'utf8');
    }
};

export const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
