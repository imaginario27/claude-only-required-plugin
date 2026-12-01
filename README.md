# only-required

A Claude Code plugin that keeps a project's context small. It lists everything a session loads (plugins, MCP servers, claude.ai connectors, skills), works out what the current project needs, and turns off the rest for that project only.

It uses Claude Code's own configuration files. There is no new format to learn, and what the team shares stays separate from what is personal.

## Install

Anyone can install it. This repository is its own marketplace, and it is not listed in any central catalog, so you register it first and then install the plugin. Once per machine, in any Claude Code session:

```
/plugin marketplace add imaginario27/claude-only-required-plugin
/plugin install only-required@only-required
```

Use exactly `imaginario27/claude-only-required-plugin`. A fork under another account is a different marketplace and is not maintained here.

1. The first command registers this repository as a marketplace named `only-required`.
2. The second installs the `only-required` plugin from that marketplace.

## Update

Updating is two steps: refresh the marketplace so Claude Code sees the new version, then update the plugin. In any Claude Code session:

```
/plugin marketplace update only-required
/plugin update only-required@only-required
```

Or from a terminal:

```
claude plugin marketplace update only-required
claude plugin update only-required@only-required
```

Restart Claude Code afterwards to load the new version. If the plugin says it is already up to date, the repository has no newer release yet.

## Use

In the project you want to trim:

```
/only-required:trim
```

Plugin skills are namespaced as `<plugin>:<skill>`, so the command is `/only-required:trim`.

| Command                       | What it does                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `/only-required:trim`         | Full flow: inventory, proposal, confirmation, apply.                                 |
| `/only-required:trim preview` | Tables of what loads here and its state, plus what is left to trim. Changes nothing. |
| `/only-required:trim reset`   | Undoes the local changes the skill made in this project.                             |

The flow:

1. **Inventory.** Reads plugins, MCP servers, connectors and skills, with where each comes from, its current state here and a rough token estimate.
2. **Analysis.** Reads `package.json`, `composer.json`, `CLAUDE.md`, the README, `.mcp.json` and similar files to see what the project is.
3. **Proposal.** A table with three buckets and a reason per row:
    - **Project (team):** anyone working here needs it.
    - **Personal:** useful to you here, not imposed on others.
    - **Turn off here:** adds nothing in this project.
4. **Confirmation.** Nothing is written until you confirm. Files that get committed need a second, explicit confirmation.
5. **Apply.** Writes the configuration, backs up every file it touches, and checks the result.
6. **Measure.** Compares `/context` before and after and shows an approximate saving as a bar chart in the terminal:

    ```
    Skills                   before ████████████████████████  10.0k
                             after  ███████░░░░░░░░░░░░░░░░░   3.1k   -6.9k
    ```

User-level items (a plugin enabled in `~/.claude/settings.json`, your own skills, user MCP servers) are included. They are turned off only for this project, through local overrides; your global settings are never touched.

Restart the session afterwards and run `/context` to compare. Plugin, skill and MCP settings are read at startup, so the current session keeps showing what it already loaded.

## What it writes

| To turn off                              | Written to                                                           | Committed? |
| ---------------------------------------- | -------------------------------------------------------------------- | ---------- |
| A plugin                                 | `.claude/settings.local.json` → `enabledPlugins: { "x@mkt": false }` | no         |
| A user or synced skill                   | `.claude/settings.local.json` → `skillOverrides: { "name": "off" }`  | no         |
| A user MCP server or claude.ai connector | `~/.claude.json` → this project's `disabledMcpServers`               | no         |
| A server from the project's `.mcp.json`  | `.claude/settings.local.json` → `disabledMcpjsonServers`             | no         |
| Plugins and servers the team needs       | `.claude/settings.json`, `.mcp.json`                                 | yes        |

It never writes `~/.claude/settings.json`, never puts literal secrets in shared files (use `${ENV_VAR}`), and never turns itself off.

Skills that belong to a plugin cannot be turned off one by one. They go with the whole plugin.

## Working in a team

If the project needs a plugin, put it in the **Project (team)** bucket. The skill writes it to `.claude/settings.json`. Committing that file does not install the plugin: each teammate runs this once after trusting the folder:

```
claude plugin install <name>@<marketplace> --scope project
```

The skill offers to add that command to the project's README or `CLAUDE.md`. To share `only-required` itself with the team, put `only-required@only-required` in the team bucket.

Personal choices stay in `.claude/settings.local.json` and `~/.claude.json`, so they never reach other people.

## Undo and safety

- Every touched file is backed up to `~/.claude/only-required/backups/`.
- Every change is recorded in a journal, so `/only-required:trim reset` reverts exactly what the skill wrote locally and leaves your other settings alone.
- Shared files are not reverted automatically. Use `git`.
- Scripts support `--dry-run`.

## Limits

- `disabledMcpServers` in `~/.claude.json` is what the `/mcp` toggle writes. The docs don't describe editing it by hand. If a running session overwrites the file, the skill reports it and you can set those items from `/mcp`.
- MCP tools use tool search, so they cost little at startup. Most of the saving comes from plugins and skills.
- The token figures in the proposal are estimates (characters ÷ 4 of names and descriptions). The saving reported at the end is measured: the skill runs `claude -p "/context"` in the project before and after applying, in fresh processes, and compares Claude Code's own numbers. They are rounded to about 100 tokens, and only the categories the trim can change (skills, agents, MCP tools and instructions) count as savings. If `claude` is not on the PATH, the measurement is skipped and the saving stays an estimate.

## Scripts

Plain Node 18+ with no dependencies, in `skills/only-required/scripts/`:

```
node inventory.mjs [projectDir] [--connectors "claude.ai A,claude.ai B"]
node apply.mjs <plan.json> [--dry-run]
node apply.mjs --reset [projectDir] [--dry-run]
```

The plan format is documented at the top of `apply.mjs`. `reference/config-locations.md` lists where each kind of item is configured.
