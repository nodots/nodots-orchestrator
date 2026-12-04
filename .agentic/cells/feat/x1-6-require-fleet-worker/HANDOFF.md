# HANDOFF: X1.6 — opt-in require-fleet-worker.js

## Done

- `plugins/agentic-work-packages/hooks/require-fleet-worker.js` plus its byte-identical copy under `assets/hooks/`. It is a `PreToolUse` `Edit|Write` hook. When `FLEET_WORKER_ID` is unset or empty, it refuses with exit 2:
  - a write of a lane `SCOPE.json` (at the root, or under `.agentic/cells/` or `.auto-shop/cells/`) on any branch;
  - any write on a branch that has a lane.
  - It finds the repository from the target file, with symlinks followed and the session's `GIT_*` variables dropped.
  - It fails open and loud, with one stderr line. A git failure other than "not a git repository" also takes that path.
- `assets/settings-snippet-optional.json` wires it under `PreToolUse` `Edit|Write`. `hooks/hooks.json` and `settings-snippet.json` are unchanged, and the test asserts they do not wire it.
- `SKILL.md` adds it to the step 7 opt-in list, says to copy opt-in scripts to `.claude/hooks/`, and adds a row to the Files table.
- `assets/tests/require-fleet-worker.test.sh`: 59 checks.
  - The test was written first. Against the tree with no hook, 44 of its 49 checks failed.
  - The internal review found two Important issues: a silent pass on a git failure, and a file symlink that was not followed. It also found nits: `..name` read as outside the repo, case-sensitive lane-file match, the header `sed` range, the SKILL.md copy step, and an inherited `GIT_DIR`.
  - Each review finding got a test, which failed (7 red) before the fix.
- The EDI source (`nodots/EDI-Automation` PR #93) could not be read from this host: the repository did not resolve. The hook is built from the behavior spelled out in issue #252.

## Next

- Coordinator review and merge of the `[READY]: X1.6` PR.

## Plan check

Package issue still matches: yes
