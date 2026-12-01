# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Claude Code plugin (`only-required`) that trims a project's context: it inventories the plugins, MCP servers, claude.ai connectors and skills a session loads, proposes which to turn off for the current project, and writes that using Claude Code's native config files. It is distributed through its own marketplace (`.claude-plugin/marketplace.json`, `source: "./"`), so this repo root is both the marketplace and the plugin. `README.md` covers install and user-facing behaviour.

All content is in English: code, SKILL.md, README, and every message the skill shows or writes into a user's project.

## Commands

There is no build, linter config or test suite. The root `package.json` only holds dev tooling (Prettier); the plugin scripts themselves are plain Node 18+ ESM with no dependencies, in `skills/only-required/scripts/`:

```
node inventory.mjs [projectDir] [--connectors "claude.ai A,claude.ai B"]   # read-only JSON inventory
node inventory.mjs [projectDir] --table                                    # same inventory as markdown tables (the preview mode)
node apply.mjs <plan.json> [--dry-run]                                     # apply a plan
node apply.mjs --reset [projectDir] [--dry-run]                            # undo local-scope changes
node measure.mjs [projectDir]                                              # real token figures from `claude -p "/context"`
node measure.mjs --compare before.json after.json [--text]                 # saving between two measurements (--text: bar chart)
node --check <file>.mjs                                                    # syntax check
```

`scripts/bump-version.mjs` (repo root, not shipped with the plugin) is the developer tool that decides the next version:

```
node scripts/bump-version.mjs [--include "<commit title>"] [--apply]       # propose, preview or write the bump
```

The plan format is documented in the header comment of `apply.mjs`.

Formatting uses Prettier (`.prettierrc`: 4 spaces, semicolons, single quotes, 140 columns). Run `npm install` once, then:

```
npm run format          # prettier --write .
npm run format:check    # prettier --check ., run before every commit
npm run refresh         # after a push: refresh the local marketplace and update the installed plugin
```

### Testing `apply.mjs` safely

`apply.mjs` writes to the real `~/.claude.json`, so never test against it. Isolate it: create a throwaway project dir and a fake home containing a `.claude.json`, then point `USERPROFILE` at the fake home (`os.homedir()` reads it on Windows; use `HOME` on POSIX) and run `--dry-run`, apply, a second apply (must be a no-op), and `--reset`. To exercise the "not git-ignored" branch, also set `XDG_CONFIG_HOME`, `GIT_CONFIG_GLOBAL` (to an empty file) and `GIT_CONFIG_NOSYSTEM=1`, because Claude Code already adds `.claude/settings.local.json` to the user's global git ignore.

## Architecture

Three files cooperate; the skill (`skills/only-required/SKILL.md`) is the orchestration layer that Claude follows:

1. **`inventory.mjs`** reads every source of loaded items and prints one JSON document: user/project/local settings (merged key by key, precedence user < project < local), `~/.claude/plugins/installed_plugins.json` plus each plugin's install dir (skills, commands, hooks, `.mcp.json`), MCP servers from `~/.claude.json` and the project `.mcp.json`, connectors from `claudeAiMcpEverConnected` (plus `--connectors`), and skills from `~/.claude/skills`, `~/.claude/skills/synced/<bucket>/` and the project. Token figures are `chars / 4` estimates of names and descriptions.
2. **`SKILL.md`** has Claude analyze the project, sort items into Project (team) / Personal / Turn off here, get confirmation, then write a plan JSON to the scratchpad.
3. **`apply.mjs`** turns the plan into edits through a small transactional `Editor` (`set` and `arrayAdd` operations). It validates first, writes atomically, re-reads the files to verify, and records every change in a journal (`~/.claude/only-required/journal/<project hash>.json`) with backups under `~/.claude/only-required/backups/`. `--reset` replays the journal in reverse for `local`-scope changes only; shared files are never auto-reverted.

`measure.mjs` is the fourth script: it parses the report of `claude -p "/context"` run in the project directory. Each run is a fresh process that reads settings from disk, so the skill measures before and after `apply.mjs` without restarting the session. Only `Skills`, `Custom agents`, `MCP tools` and `MCP server instructions` count as savings (`TRIM_CATEGORIES`); `System tools` moves between runs on its own. `/context` is a built-in command, so it costs no model call, but the output format is Claude Code's and may change: the parser returns an error instead of guessing.

`lib.mjs` holds the shared helpers (JSON read/atomic write that preserves indentation, project path normalization, frontmatter parser).

### Where each kind is turned off (the non-obvious part)

| Item                                       | Written to                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| Plugin                                     | `.claude/settings.local.json` → `enabledPlugins: {id: false}`                   |
| User/synced skill                          | `.claude/settings.local.json` → `skillOverrides: {name: "off"}`                 |
| User/local MCP server, claude.ai connector | `~/.claude.json` → `projects[path].disabledMcpServers`                          |
| Project `.mcp.json` server                 | `.claude/settings.local.json` → `disabledMcpjsonServers`                        |
| Team-needed plugins/servers                | `.claude/settings.json`, `.mcp.json` (committed, needs `confirmedShared: true`) |

Plugin skills cannot be turned off individually, only with their whole plugin. `~/.claude.json` can hold the same project under several spellings (`C:/x/p` and `c:/x/p`); `apply.mjs` writes to every matching key (`matchingProjectKeys` in `lib.mjs`). The docs describe `disabledMcpServers` as what `/mcp` writes but not hand-editing, so a running session may overwrite it: `apply.mjs` verifies and reports `verified: false`. Full reference: `skills/only-required/reference/config-locations.md`.

### Invariants enforced in `apply.mjs`

Never write `~/.claude/settings.json`; never turn off `only-required` itself; refuse literal secrets in shared MCP config (must be `${ENV_VAR}`); refuse shared writes without `confirmedShared: true`. Keep these when changing the script.

## Releasing

`.claude-plugin/plugin.json` sets an explicit `version`, so users only receive an update when that number changes. A user-visible change that reaches `main` without a bump leaves `/plugin update` reporting "already up to date". The `commit` skill (`.claude/skills/commit/SKILL.md`, section Versioning) owns the rules: which commit types bump minor or patch, that the bump is its own last `chore(plugin)` commit before a push, and that a push is not made without it. `scripts/bump-version.mjs` applies those rules, so the number is computed, not guessed. `marketplace.json` carries no version. `claude plugin validate .` checks both manifests.

## Conventions

- Use arrow functions everywhere (`const name = () => {}`), including helpers and callbacks. Do not use `function` declarations.
- Keep the code free of linter warnings (the IDE reports SonarJS rules, e.g. cognitive complexity, `Set` for membership checks, `replaceAll`, `.find` over `.filter()[0]`).
- Commits follow the `commit` skill in `.claude/skills/commit/SKILL.md`: `<type>(<scope>): <summary>` with a required scope, a body of `-` bullets, no AI attribution, and the message shown for confirmation before `git commit`.
- `SKILL.md` has `disable-model-invocation: true` on purpose: it only runs when the user invokes it, and its description stays out of the context it is meant to trim.
