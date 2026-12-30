# BLOCKER: J0.10 — the pre-push check is red on three browser tests that are red on `development` (#579)

**Bucket:** blocked on a merge
**Kind:** tracked-task
**Class:** baseline
**Reference:** #579 (J0.11, branch `fix/j0-11-board-trust-and-snapshot`, worker h)
**Owner:** the coordinator
**Un-blocks when:** the PR that closes #579 is merged into `development`

## What was needed, and why

The package is implemented and committed on `feat/j0-10-inbox-read` (a947769),
not pushed. No PR is open.

The one run of `bash scripts/test.sh --changed` in the worktree ended `FAILED`.
Every static stage and all 105 fixture tests passed, the two new ones too
(`ui-inbox.test.sh` 79 checks, `journal-cli.test.sh` 57 checks), and the
suites the issue names (`unblock`, `ui-server`, `ui-read-api`, `ui-peers`,
`ui-drop`, `gate-u3-fleets`, `gate-lv0-drop`). The UI stage's e2e step failed:
3 failed, 5 did not run, 114 passed.

- `plugins/fleet/ui/e2e/drop.spec.js:184` (test at `:166`): the header of a
  drop fleet has 1 button, expected 0.
- `plugins/fleet/ui/e2e/drop.spec.js:206` (test at `:201`): the same.
- `plugins/fleet/ui/e2e/gate-gv0.spec.js:195` (test at `:184`): the Blocked
  card of O1.1 has `data-kind="ask"`, expected `trust`.

Classified under worker contract §5 as deterministic, with zero re-runs: these
are the three tests #579 names, with the same expected and received values.
#579 says they pass at 8a429a1 and fail at af52bbb, the merge of #575 (J0.6),
which is in this branch's base (8bb84f8). The cause is in
`plugins/fleet/ui/src/views/Board.jsx` and
`plugins/fleet/ui/src/components/unblock/UnblockButton.jsx`. Both are under
`plugins/fleet/ui/src/**`, a forbidden path of this lane, and in J0.11's lane.
This package changes no UI file, and the UI calls neither new route.

`--changed` selects the UI stage for this package's paths, so CI on a PR would
be red at the head for the same reason. `[READY]` needs a green check at the
head, so the PR is not opened.

## Alternatives searched

- Fix the two UI conditions here — `plugins/fleet/ui/src/**` is in this lane's
  `forbiddenPaths`, and it is J0.11's work.
- Edit the two specs to match — `plugins/fleet/ui/e2e/**` is outside
  `allowedPaths`, and it would relax an assertion until it holds.
- Run the check again — the red is deterministic; §5 gives it zero re-runs.
- Push and open the PR with the red — a `[READY]` PR means the head is
  verified, and CI would run the same stage.
- Revert the unblock route's move to see if the red goes — not needed: the
  failing assertions are on behavior #579 traces to #575, and
  `GET /api/fleets/:id/unblock` answers byte for byte what the shared read
  does (`ui-inbox.test.sh`, section H).

## The ask

J0.10-a: The pre-push check is red only on the three browser tests of #579. How should J0.10 go on? (a) Wait: when the PR for #579 is merged, re-dispatch J0.10; the worker merges `development` into the branch, runs `bash scripts/test.sh --changed` once, pushes and opens the PR. (b) Push now and open the `[READY]` PR with CI red on those three tests, to be merged after #579. : (a) : decide-by the merge of #579 : cost-of-waiting J0.10 stays unmerged, and JV0 (#556) waits on it and on #579
