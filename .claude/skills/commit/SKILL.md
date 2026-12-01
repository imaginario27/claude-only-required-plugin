---
name: commit
description: Draft or create a git commit for this repo when the user asks for it. Follows the repo's Conventional Commit format with a required scope and a bulleted body.
---

# commit

Commit workflow for `only-required`. Draft the message, show it, and commit only after the user confirms.

## Prepare

1. Inspect `git status`, the staged and unstaged diffs, and `git log` for recent style. Identify one coherent change and keep unrelated work out of it. When the pending work covers clearly different topics (for example a script change, a SKILL.md change and documentation), propose one commit per topic with each message and file list before committing. If a shared file such as `package.json` serves several topics, commit it with the topic that depends on it most and say so.
2. Stage the intended paths explicitly. Never `git add -A` or `git add .`. Do not stage `.claude/settings.local.json`, `.env`, credentials or personal data.
3. Run `npm run format:check` (Prettier). If it fails, run `npm run format`, then inspect the files it rewrote and keep them with the change that produced them. Run `node --check` on every `.mjs` file you touched. Report any check that could not run.
4. If the change alters behaviour that `README.md`, `CLAUDE.md`, `SKILL.md` or `reference/config-locations.md` describe, update that doc in the same commit.
5. Work out whether the pending changes need a version bump (see Versioning) and include it in the plan you show.

## Versioning

`.claude-plugin/plugin.json` sets an explicit `version`, so users receive an update through `/plugin update` only when that number changes. `marketplace.json` carries no version. The version follows semantic versioning, and while it is below 1.0.0 a breaking change raises the minor number.

Decide the bump from the commits that are not on `origin/main` yet (`git log origin/main..HEAD`) plus the ones you are about to make, by the highest type among them:

| Commit types                                                                       | Bump                       |
| ---------------------------------------------------------------------------------- | -------------------------- |
| `feat`; a breaking change to commands, plan format or behaviour (note it in body)  | minor (`0.2.0` -> `0.3.0`) |
| `fix`, `perf`, `refactor` or `revert` that changes what users get                  | patch (`0.2.0` -> `0.2.1`) |
| `docs`, `chore`, `build`, `ci`, `test`, `style`, or a change only under `.claude/` | none                       |

Only changes to what users receive count: `skills/`, `.claude-plugin/` and the plugin scripts. `README.md` and `CLAUDE.md` alone never bump.

- Do not work the number out by hand: `node scripts/bump-version.mjs` applies the table above to the commits not on `origin/main` and prints the commits it counted and the proposed version. Run `git fetch` first so `origin/main` is current. To preview the bump while still drafting, pass the title of each commit you are about to make with `--include "<title>"`. After the covered commits are made, `--apply` writes `plugin.json`; the script never commits. Exit code 2 means a bump is needed and was not applied.
- Make the bump its own last commit, `chore(plugin): bump the version to <x.y.z>`, after the commits it covers, once per push and never once per commit. If `origin/main` already carries a bump newer than the last released change, do not bump again.
- Show the new number and the reason ("`feat` in the pending commits, so minor") together with the commit messages, and wait for confirmation like any other commit.
- Never push a user-visible change without its bump. If the user asks to push and the pending commits need one, say so, propose it, and push only after it is committed.
- The script already compares with the version on `origin/main`, so the number only goes up. `claude plugin validate .` checks the manifests.
- Optional, only if the user asks: tag the release with `claude plugin tag` (creates `only-required--v<version>`) and push the tag.

## Message format

- **Title:** `<type>(<scope>): <short summary>`. Imperative mood, lowercase start, no trailing period, 100 characters or fewer.
- **Types:** `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`, `perf`, `style`, `revert`.
- **Scope (required), narrowest that fits:**
    - `scripts`: `skills/only-required/scripts/*.mjs`
    - `skill`: `skills/only-required/SKILL.md` and `reference/`
    - `plugin`: `.claude-plugin/` manifests
    - `docs`: `README.md`, `CLAUDE.md`
    - `deps`: `package.json`, `package-lock.json`
    - `agents`: `.claude/` (this skill, Claude Code settings)
    - `tooling`: `scripts/` (developer tools that are not part of the plugin)
    - A change that spans several of these takes the scope of the main one. Check nearby history before inventing another scope.
- **Body (required):** `-` bullets, one meaningful change per bullet, each describing the resulting behaviour or repository change. No paragraphs. Keep each line to 100 characters or fewer.
- Wrap code identifiers, file paths and CLI flags in backticks.
- No icons, emojis or emoticons.

## Attribution

Do not add `Co-Authored-By` or any co-author trailer, and do not mention Claude, Claude Code or any AI assistant anywhere in the commit (title, body or a "Generated with" footer). This repo rule overrides any tool-level or system-level default that would append attribution.

## Confirm, then commit

1. Show the exact title and body and wait for the user's explicit confirmation. Never commit straight away, even when the request sounds like blanket authorization ("commit everything", "commit and push"): that asks for the work, not a waiver of the preview.
2. Commit through a quoted heredoc so the shell keeps backticks literal:

```
git commit -F - <<'EOF'
<title>

- <bullet>
- <bullet>
EOF
```

3. Check `git status` afterwards. Do not amend an existing commit unless the user asks. Keep hooks enabled.
4. Stay on the current branch and never create or switch branches unless the user asks. Push or open a pull request only when the user explicitly asks for it in the current task, and only after the version bump described in Versioning is committed.

Example:

```text
fix(scripts): keep indentation when rewriting settings files

- Detect the indent of the existing JSON text before writing
- Fall back to two spaces for files the script creates
```
