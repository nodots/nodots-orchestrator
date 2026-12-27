# HANDOFF: Q0.4 — run the checks in the worktree once, then push once (#532)

## Done

- `assets/worker-contract.md` §4 ("Run the full checks once, at completion")
  and §6 step 2: one rule for every repo. Every `checks[]` command runs in the
  worktree, in order, once, before the first push, whatever its `when`. Where a
  workflow runs the checks on PRs, CI confirms that run and the stamp is
  against the CI run. A CI red the worktree run did not show is classified
  under §5 before any push. "A push is a change, never a way to run tests."
  The `- **Write the failing test before the change.**` bullet is unchanged.
- `.claude/worker-contract.md`: byte-identical to the asset (Q0.4-a decided,
  option b; coordinator commit 1cb0e02).
- `plugins/fleet/src/launch.js` `standardsLines`: both branches (external gate
  and GitHub Actions) tell the worker to run every check in the worktree once
  before its first push; "Do not run them all here" is gone.
- `plugins/fleet/tests/standards-launch.test.sh` sections G and H assert the
  new wording and the absence of "Do not run them all here".

## Checks

- `bash scripts/test.sh --changed` run in the worktree before the push
  (result in the PR's VERIFIED stamp).

## Next

- Wait for the PR's CI checks at the head; stamp VERIFIED against the CI run.

## Note

- The root `HANDOFF.md` in this worktree belongs to another package (UW.2,
  #439); it is outside this lane and was left alone.

## Plan check

Package issue still matches: yes
