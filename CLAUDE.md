# Project instructions

## Rule 1: the plugins require no change in the repo that uses them

agentic-work-packages and fleet must work in a target repo as it is. They may not require code, config, hook or settings changes in that repo, and nothing here may make, propose or ask for one.

- Never run `fleet install` against a target repo, with or without `--copy`.
- Never open a PR, push a branch or commit in a target repo to satisfy the plugins.
- When a check or a launch asks for files in a target repo, report it as a defect in the plugins and fix the plugins.

Use American spelling: color, center, organize.

## Test

One command runs every test, including the node tests under `evals/`. It exits non-zero on any failure, and on a test glob that matches nothing:

```
bash scripts/test.sh
```

CI runs `bash scripts/test.sh --changed` on each pull request: the static stages, then the tests for the files changed against `origin/development`, chosen by area by `scripts/select-tests.sh`. A docs-only change runs no test. Run the same form before you open a PR.

Run it from the worktree root in that form. A worker session refused `cd <worktree> && bash scripts/test.sh` and `bash <absolute path>/scripts/test.sh`; neither matches the allow rule `Bash(bash scripts/*)`.

Healthy output ends like this (tail of a real run; one `PASS` line per test file):

```
PASS  scripts/tests/test-sh.test.sh  --- 22 checks, 0 failed
=== eval tests (node, no model calls) ===
PASS  evals/tests/contract-option.test.js  --- 13 checks, 0 failed
PASS  evals/gates/v2-degraded-contract.test.js  --- 15 checks, 0 failed
ALL PASS
```

## Rules

- **Branch.** The default branch is `development`. Never commit on it; work on a feature branch and open a PR.
- **Hook copies.** `plugins/agentic-work-packages/hooks/*.cjs` and `plugins/agentic-work-packages/skills/agentic-work-packages/assets/hooks/*.cjs` stay byte-identical. `scripts/test.sh` checks it.
- **Plugin references govern docs.** The plugin `references/` govern `docs/`.

## Where intent and spec live

The playbook's Plan and Design stages commit an `intent.md` and a `spec.md` to version control. This repo keeps those artifacts in the tracker.

- The epic is the intent artifact: Context, Success criteria, Out of scope.
- Each package issue is the spec and the plan: goal, scope of work, `SCOPE.json`, acceptance criteria, dependencies.
- The tracker issue is the single source of truth. No `intent.md` or `spec.md` is kept in git.
- An intent or spec restated in a file in git is a copy, and the issue governs.
- A change of scope is an edit to the package issue, not to a file.
