# Where Claude Code loads things from, and how to turn each off per project

Checked against the official Claude Code docs (plugins, MCP, skills, settings) and a real configuration.

## Scopes

| Scope                  | Files                                                                      | Committed?                              |
| ---------------------- | -------------------------------------------------------------------------- | --------------------------------------- |
| Shared (project)       | `.claude/settings.json`, `.mcp.json`, `.claude/skills/`                    | yes                                     |
| Personal, this project | `.claude/settings.local.json`, `~/.claude.json` → `projects["<path>"]`     | no                                      |
| Global (user)          | `~/.claude/settings.json`, `~/.claude.json` top level, `~/.claude/skills/` | no, and `only-required` never writes it |

Precedence for settings: managed > command line > local > project > user. Object settings such as `enabledPlugins` and `skillOverrides` merge key by key. Array settings merge instead of replacing. Deny rules beat allow rules.

## Per kind

| Kind                     | Where it comes from                                           | Turn off for this project only                                                                         |
| ------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Plugin                   | `enabledPlugins` in user settings                             | `enabledPlugins: { "name@marketplace": false }` in `.claude/settings.local.json`                       |
| Plugin skills            | inside the plugin                                             | only by turning off the whole plugin                                                                   |
| User skill               | `~/.claude/skills/<name>/SKILL.md`                            | `skillOverrides: { "<name>": "off" }` in `.claude/settings.local.json`                                 |
| claude.ai synced skill   | `~/.claude/skills/synced/<bucket>/<name>/`                    | same `skillOverrides`                                                                                  |
| User or local MCP server | `~/.claude.json` → `mcpServers` / `projects[path].mcpServers` | add the name to `~/.claude.json` → `projects[path].disabledMcpServers` (what the `/mcp` toggle writes) |
| claude.ai connector      | the account                                                   | same `disabledMcpServers`, using the full name, e.g. `claude.ai Notion`                                |
| All claude.ai connectors | the account                                                   | `disableClaudeAiConnectors: true` in `.claude/settings.local.json`                                     |
| Project MCP server       | `.mcp.json`                                                   | name in `disabledMcpjsonServers` in `.claude/settings.local.json`                                      |

`skillOverrides` values: `on`, `name-only`, `user-invocable-only`, `off`.

## Notes

- `~/.claude.json` may contain the same project under several spellings (`C:/x/p` and `c:/x/p`). `apply.mjs` writes to every spelling that matches.
- The docs describe `disabledMcpServers` as what `/mcp` records but do not describe editing it by hand. `apply.mjs` touches only that key, makes a backup, and checks the result. If a running session overwrites the file, use `/mcp`.
- Claude Code adds `.claude/settings.local.json` to the global git ignore on its own. `apply.mjs` still checks with `git check-ignore`.
- A committed `enabledPlugins` entry does not download the plugin. Each teammate runs `claude plugin install <name>@<marketplace> --scope project` once, after trusting the folder.
- MCP tools use tool search by default: only names and server instructions load at session start. Skills and plugins (descriptions, hooks) cost more per item.
- `claude plugin details <name>` shows a plugin's always-on token cost. `/context` shows what is loaded in the current session.
