Rules for this repository, from `CLAUDE.md`, which governs:

- Use American spelling: color, center, organize.
- `bash scripts/test.sh --changed` runs what CI runs on a PR: the tests for the files changed against `origin/development`. It must end `ALL PASS`. `bash scripts/test.sh` runs every test.
- Run each check from the worktree root in the form listed: `bash scripts/test.sh --changed`, with no `cd` prefix and no absolute path. A worker session refused both forms.
- The default branch is `development`. Never commit on it; work on a feature branch and open a PR.
- `plugins/agentic-work-packages/hooks/*.cjs` and their copies under `assets/hooks/` stay byte-identical.
- The plugin `references/` govern `docs/`.
- The tracker issue is the single source of truth for intent and spec. No `intent.md` or `spec.md` in git.
