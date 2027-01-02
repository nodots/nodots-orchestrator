# HANDOFF: UW.3 (#625) the unblock wizard on a finished fleet

## Done
- Finished rule (coordinator revision): at least one package `cell:merged` and none left; left = open and not `cell:merged`, or carrying another `cell:*` label; closed with no `cell:*` label is not left; n counts `cell:merged` only. `completeOf` in `src/unblock.js`; the same rule in `finishedLatch` (`ui/src/attention.js`) on a peer's rows' `state` and `status`. Rows carry both. `status` is the row's first `cell:*` label, so a peer row with `cell:merged` plus a second `cell:*` label is not seen as left there; the server sees it.
- `plugins/fleet/src/unblock.js`: `latchItem(latched, complete)` (complete = `{ merged: n }`, question "All n packages are merged: the fleet is finished ...", recommended `stay`); `completeOf(packages)` (rule above); `list()` skips a parked session whose package has `cell:merged`.
- `plugins/fleet/src/reap.js`: a parked session whose package PR is MERGED is closed, outcome `pr`, whether or not BLOCKER.md is present; no relaunch, branch and worktree untouched.
- UI: `UnblockWizard.jsx` (Close fleet via CloseFleetButton on the complete latch item, closed note, no Run cycle after a close, Run cycle acts-on-decisions), `ActionButton.jsx` (`decidedAt`, exit-79 wait ends on a cycle that began after the last apply), `UnblockButton.jsx` (passes `fleet`), `attention.js` (a peer's latch with every row merged is the finished latch).
- Tests: `tests/unblock-finished.test.sh`, `tests/pr-match.test.sh` (assertion changed, see below), `ui/test/unblock-wizard.test.jsx`, `ui/test/attention.test.js`, `ui/e2e/unblock-finished.spec.js`, `ui/e2e/unblock-fleet.js` (`merged` option), fixture `ui/test/fixtures/unblock-items-finished.json` (latchItem's own output).

## Differences from the issue
- `src/cycle.js` is unchanged. Reaping a merged PR is movement, so the cycle that settles the session never latches; the next latch reason is built after the session is closed and names nothing merged. A cell:merged label with no PR is relabeled by sync, so a cycle.js filter could never apply.
- `tests/pr-match.test.sh` asserted the old behavior (merged PR + BLOCKER.md present stays parked); it now asserts the new one, with negatives for an open PR and for no PR.
- The Run cycle comparison uses the browser clock for the end of the last apply and the server clock for the lock start. A cycle the daemon starts between the resume step and the apply's response can therefore read as "before" and be waited for, as today.
- A peer's latch has no package list on the server (src/ui is forbidden), so attention.js derives `complete` from the package rows; the question text is duplicated there and a test holds it equal to latchItem's.
- Without a `fleet` prop (Now and Board callers are outside the lane), the wizard reads GET /api/fleets for the fleet's repo and epic; a failed read is shown, no button.
