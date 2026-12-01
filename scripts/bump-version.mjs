#!/usr/bin/env node
// Development tool, not part of the plugin. Decides the next plugin version from the commits that are
// not on the base branch yet, following the rules in .claude/skills/commit/SKILL.md (section Versioning).
//
// Usage: node scripts/bump-version.mjs [--apply] [--include "<commit title>"]... [--base origin/main]
//
//   (no flags)   print the commits considered and the proposed version. Changes nothing.
//   --apply      write the new version into .claude-plugin/plugin.json (it does not commit).
//   --include    add the title of a commit you are about to make, to preview the bump before committing.
//   --base       the ref to compare with (default origin/main). Run `git fetch` first so it is current.
//
// Only commits that touch what users receive (skills/ and .claude-plugin/) count. A commit that only
// changes docs, .claude/ or dev tooling never bumps, whatever its type.
//
// Exit codes: 0 nothing to do or bump applied, 1 error, 2 a bump is needed and was not applied.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = '.claude-plugin/plugin.json';
const USER_VISIBLE = ['skills/', '.claude-plugin/'];
const PATCH_TYPES = new Set(['fix', 'perf', 'refactor', 'revert']);
const LEVELS = ['none', 'patch', 'minor', 'major'];
const COMMIT_TITLE = /^(\w+)(?:\([^)]*\))?(!)?:/;

const args = process.argv.slice(2);
const flagValues = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const base = flagValues('--base')[0] ?? 'origin/main';

// execFileSync passes arguments untouched, so Git Bash on Windows cannot rewrite `origin/main:path`.
// git is resolved from the PATH on purpose: this is a local developer tool and the path differs per machine.
const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }); // NOSONAR

const parseVersion = (text) => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
    if (!m) throw new Error(`"${text}" is not a x.y.z version`);
    return m.slice(1).map(Number);
};
const compareVersions = (a, b) => {
    const i = a.findIndex((n, idx) => n !== b[idx]);
    return i === -1 ? 0 : a[i] - b[i];
};

const levelOf = (subject, body) => {
    const m = COMMIT_TITLE.exec(subject);
    if (!m) return 'none';
    if (m[2] || /BREAKING CHANGE/.test(body)) return 'major';
    if (m[1] === 'feat') return 'minor';
    return PATCH_TYPES.has(m[1]) ? 'patch' : 'none';
};

const readCommits = () => {
    const out = git('log', `${base}..HEAD`, '--name-only', '--format=%x1e%s%x1f%b%x1f');
    return out
        .split('\x1e')
        .slice(1)
        .map((record) => {
            const [subject, body, rest] = record.split('\x1f');
            const files = rest.split(/\r?\n/).filter(Boolean);
            const visible = files.some((f) => USER_VISIBLE.some((prefix) => f.startsWith(prefix)));
            return { subject, level: visible ? levelOf(subject, body) : 'none', source: 'commit' };
        });
};

const included = () => flagValues('--include').map((subject) => ({ subject, level: levelOf(subject, ''), source: 'planned' }));

// Below 1.0.0 a breaking change raises the minor number, not the major one.
const nextVersion = (version, level) => {
    const [major, minor, patch] = version;
    if (level === 'major' && major > 0) return [major + 1, 0, 0];
    if (level === 'patch') return [major, minor, patch + 1];
    return [major, minor + 1, 0];
};

const writeVersion = (target) => {
    const file = path.join(ROOT, MANIFEST);
    const text = fs.readFileSync(file, 'utf8');
    const updated = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${target}$2`);
    if (updated === text) throw new Error(`Could not find "version" in ${MANIFEST}`);
    fs.writeFileSync(file, updated);
};

const main = () => {
    const baseVersion = parseVersion(JSON.parse(git('show', `${base}:${MANIFEST}`)).version);
    const current = parseVersion(JSON.parse(fs.readFileSync(path.join(ROOT, MANIFEST), 'utf8')).version);
    const commits = [...readCommits(), ...included()];
    const level = commits.reduce((top, c) => (LEVELS.indexOf(c.level) > LEVELS.indexOf(top) ? c.level : top), 'none');

    console.log(`Base ${base}: ${baseVersion.join('.')}   manifest now: ${current.join('.')}`);
    for (const c of commits) console.log(`  ${c.level.padEnd(5)} ${c.source === 'planned' ? '(planned) ' : ''}${c.subject}`);
    if (commits.length === 0) console.log('  no commits ahead of the base');

    if (level === 'none') {
        console.log('No version bump needed: nothing user-visible is pending.');
        return 0;
    }
    const target = nextVersion(baseVersion, level);
    const shown = level === 'major' && baseVersion[0] === 0 ? 'minor, breaking change below 1.0.0' : level;
    const label = `${baseVersion.join('.')} -> ${target.join('.')} (${shown})`;
    if (compareVersions(current, target) >= 0) {
        console.log(`Already bumped: the manifest is at ${current.join('.')}, which covers ${label}.`);
        return 0;
    }
    if (args.includes('--apply')) {
        writeVersion(target.join('.'));
        console.log(`Bumped ${MANIFEST} to ${target.join('.')}. Commit it as: chore(plugin): bump the version to ${target.join('.')}`);
        return 0;
    }
    console.log(`Bump needed: ${label}. Run with --apply to write it.`);
    return 2;
};

try {
    process.exitCode = main();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
