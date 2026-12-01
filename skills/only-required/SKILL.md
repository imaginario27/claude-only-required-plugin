---
name: trim
description: Trim what Claude Code loads for the current project. Inventories the plugins, MCP servers, claude.ai connectors and skills loaded in this session (including the ones enabled at user level), works out which ones the project needs, and after confirmation turns off the rest for this project only, keeping team-shared settings apart from personal ones. Run as /only-required:trim, /only-required:trim preview or /only-required:trim reset.
argument-hint: '[preview | reset]'
disable-model-invocation: true
---

# only-required

Keep the context of this project lean. Everything is **proposed first and written only after the user confirms**.

The scripts are in `scripts/` next to this file. Resolve their path from the skill's base directory shown when this skill loaded. Run them with `node`. Use the project's working directory as `projectDir`.

Mode from `$ARGUMENTS`:

- empty: full workflow below. User-level items (plugins in `~/.claude/settings.json`, skills in `~/.claude/skills`, user MCP servers) are in scope too: they are turned off only for this project, through local overrides, never in the user's global settings.
- `preview`: change nothing. Run `node scripts/inventory.mjs <projectDir> --connectors "<names>" --table` and paste its markdown tables in your reply unchanged (tool output is not reliably visible to the user): plugins, MCP servers and connectors, and skills, with their state here and estimated tokens. Then run `node scripts/measure.mjs <projectDir>` and add one line with the real total and the `Skills` figure from `/context`, flagged as approximate. Finish with at most three lines: what is still on and looks heavy or unrelated to the project (step 2's analysis, which skips what is already off), and that `/only-required:trim` applies it after confirmation. If nothing is left to turn off, say so.
- `reset`: run `node scripts/apply.mjs --reset <projectDir> --dry-run`, show what would be reverted, ask to confirm, then run it without `--dry-run`. Tell the user to restart the session. Shared files are never reverted by the script; point to `git` for those.

Reply in the language the user is writing in. Keep the output short.

## Workflow

### 1. Inventory

```
node scripts/inventory.mjs <projectDir> --connectors "<names>"
```

For `--connectors`, pass the claude.ai connectors visible in this session's MCP server list (names starting with `claude.ai `), comma separated. The script also reads the ones Claude Code has seen before.

The JSON lists `plugins`, `mcpServers`, `skills`, `projectSignals` and `totals`, each item with its source, current state and an `approxTokens` estimate. MCP tools are deferred, so they cost little; skills and plugins weigh the most.

Then take the **baseline measurement**, before anything is written. It runs `claude -p "/context"` in the project directory and returns the same figures `/context` shows (it takes a few seconds and does not call the model):

```
node scripts/measure.mjs <projectDir> > <scratchpad>/before.json
```

If it fails (for example `claude` is not on the PATH), continue without it and say in the final summary that the saving is an estimate.

### 2. Analyze the project

Use `projectSignals` first, then read only what you need: `CLAUDE.md`, `README`, `package.json` / `composer.json`, `docker-compose`, `.mcp.json`, `.claude/settings.json`. Work out the stack and the kind of work done here (frontend, WordPress, design, docs…).

Decide each item with evidence from the project. Rules:

- **Respect earlier runs.** An item whose state is already off here (`enabled: false`, `disabled`, `skillOverrides` set to off, from this skill or by hand) is settled: do not propose it again and do not count its tokens as a saving. List it as "already off" so the user sees the full picture. If the user switched something off that the project clearly needs, mention it as a suggestion to turn back on, never do it silently. If everything unneeded is already off, say there is nothing left to trim and stop.
- **Keep** anything the project names or depends on: its `.mcp.json`, `.claude/settings.json`, `.claude/skills/`, `CLAUDE.md`, README, dependencies.
- **Turn off** an item when nothing in the project relates to it. A tool for another stack or domain (WordPress tools in a Nuxt app, a design plugin in a backend service) is the typical case.
- **Unsure → keep**, and mark it "unsure" in the table. Never turn something off on a guess.
- Sort the proposal by cost: plugins and skills with the most `approxTokens` first.

### 3. Propose

Show one table per bucket, one line of reason per row, with the approximate token saving (label it as an estimate; the real figure is measured after applying):

| Bucket             | Meaning                                   | Written to                                                      |
| ------------------ | ----------------------------------------- | --------------------------------------------------------------- |
| **Project (team)** | Anyone working here needs it.             | `.claude/settings.json`, `.mcp.json` (committed)                |
| **Personal**       | Useful to me here, not imposed on others. | nothing, left as is                                             |
| **Turn off here**  | Adds nothing in this project.             | `.claude/settings.local.json`, `~/.claude.json` (not committed) |

Rules for the "Project (team)" bucket: only include items that the project clearly needs and that teammates would not otherwise have. If the team already declared something in `.claude/settings.json`, respect it: a user may turn it off only for themselves, in local scope, and you must warn them.

Then ask with AskUserQuestion (options are limited to four, so do not list every item as an option):

1. "What should I apply?": _Apply all (Recommended)_ / _Only my personal changes (nothing shared)_ / _Let me adjust_. If they adjust, take their edits in free text, show the table again and ask again.
2. Only if "Project (team)" is not empty and they chose to apply it: list the exact shared files and entries that will be written and ask for explicit confirmation.

### 4. Apply

Write a plan file in your scratchpad (never in the project). The format is documented at the top of `scripts/apply.mjs`. Short form:

```json
{
    "projectDir": "…",
    "confirmedShared": true,
    "gitignore": false,
    "team": { "plugins": [], "marketplaces": {}, "skillOverrides": {}, "mcpServers": {} },
    "off": { "plugins": [], "skills": [], "mcpServers": [], "projectMcpServers": [], "allConnectors": false }
}
```

Set `confirmedShared: true` only if the user confirmed the shared writes in step 3. Then:

```
node scripts/apply.mjs <plan.json> --dry-run     # show the exact changes first
node scripts/apply.mjs <plan.json>
```

Where each kind goes (the script does this for you; see `reference/config-locations.md`):

| Turn off                               | Written as                                                            |
| -------------------------------------- | --------------------------------------------------------------------- |
| Plugin                                 | `enabledPlugins: { "x@mkt": false }` in `.claude/settings.local.json` |
| User skill                             | `skillOverrides: { "name": "off" }` in `.claude/settings.local.json`  |
| User or local MCP, claude.ai connector | `disabledMcpServers` in `~/.claude.json` under this project           |
| Server from the project `.mcp.json`    | `disabledMcpjsonServers` in `.claude/settings.local.json`             |
| Every claude.ai connector              | `disableClaudeAiConnectors: true` in `.claude/settings.local.json`    |

Skills that belong to a plugin cannot be turned off one by one: they go only with the whole plugin.

Read the result:

- `warnings` not empty: tell the user. If `.claude/settings.local.json` is not git-ignored, ask whether to add it, then re-run with `"gitignore": true`.
- `verified: false`: a running Claude Code session may have overwritten `~/.claude.json`. Tell the user to set those items from inside the session with `/mcp`, `/skills` or `/plugin` instead.
- `skipped`: say what was already in place.

To make the plugin itself available to teammates, offer to add it to the team bucket: `plugins: ["only-required@only-required"]` plus `marketplaces: { "only-required": { "source": { "source": "github", "repo": "imaginario27/claude-only-required-plugin" } } }`. Committing this does not download the plugin: each teammate runs `claude plugin install only-required@only-required --scope project` once after trusting the folder. Offer to add that command to a short section of the project's README or CLAUDE.md. Do the same for any other plugin you put in the team bucket.

### 5. Wrap up

Measure again, in a fresh process, so the new settings are read from disk without restarting this session, and compare with the baseline:

```
node scripts/measure.mjs <projectDir> > <scratchpad>/after.json
node scripts/measure.mjs --compare <scratchpad>/before.json <scratchpad>/after.json --text
```

`--text` prints a bar chart per category and the saving. **Paste that output in your reply inside a code block**, unchanged: tool output is not reliably visible to the user. Always present the saving as **approximate** ("about", "≈"); the chart already says so. The saving is `attributable`: the tokens saved in the categories that turning things off can change (`Skills`, `Custom agents`, `MCP tools`, `MCP server instructions`). Without `--text` the command prints the same data as JSON, with `byCategory` for the rest. `System tools` and the deferred rows shift between runs for reasons unrelated to this skill, and MCP figures vary a little with how many connectors have connected, so do not count them as savings. If an item's change did not show up (for example `verified: false`), say so instead of claiming it.

Then give a short summary: what was turned off, the measured saving, what was written to shared files, and where the backup is. Tell the user to **restart the session**: plugin, skill and MCP settings are read at startup, so the current session keeps showing everything it already loaded (user-level plugins included) until then. Mention `/only-required:trim reset` to undo the local changes.

## Hard rules

- Never turn off this plugin or skill (`only-required`). The script refuses.
- Never write `~/.claude/settings.json` (global settings). There is no code path for it.
- Never write literal secrets into shared files. Use `${ENV_VAR}`. The script refuses otherwise.
- Never write shared files without the user's explicit confirmation of the exact entries.
- Never edit the config files by hand when `apply.mjs` can do it: it makes a backup and keeps a journal for `reset`. If `node` is not available, edit the same keys with Read and Edit, tell the user it is a manual edit, and back the file up first.
