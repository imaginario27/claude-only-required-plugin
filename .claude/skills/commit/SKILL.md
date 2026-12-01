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
4. Stay on the current branch and never create or switch branches unless the user asks. Push or open a pull request only when the user explicitly asks for it in the current task.

Example:

```text
fix(scripts): keep indentation when rewriting settings files

- Detect the indent of the existing JSON text before writing
- Fall back to two spaces for files the script creates
```
