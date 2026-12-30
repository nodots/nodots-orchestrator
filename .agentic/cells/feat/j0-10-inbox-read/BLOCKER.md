# BLOCKER: J0.10 — CI on PR #583 is red on a browser test whose expectation holds only until the unblock read answers

**Bucket:** on a decision
**Kind:** human-decision
**Class:** baseline
**Reference:** PR #583, run 52814086350 (`standards`), `plugins/fleet/ui/e2e/gate-gv0.spec.js:176`
**Owner:** the coordinator
**Un-blocks when:** J0.10-b is decided, and for option (a) the PR that corrects the spec is merged into `development`

## What was needed, and why

The package is implemented, `development` (with #579) is merged in, and the
branch is pushed at 82b299a. PR #583 is open against `development`.

- Worktree, `bash scripts/test.sh --changed` at 82b299a, run once: exit 0,
  `ALL PASS`, 405 `PASS` lines, no `FAIL`; `ui: e2e` passed.
- CI at the same head (the merge ref was this head: `development` was still
  beeefca at 18:33Z): `Commit checks` passed; `standards` failed in `ui: e2e`
  with 1 failed, 5 did not run, 116 passed. The stamp check is red because
  `standards` is.

The one failure, `plugins/fleet/ui/e2e/gate-gv0.spec.js:195` (test at `:184`):

```
Locator:  getByRole('region', { name: 'Blocked', exact: true }).getByRole('article', { name: 'P1.8', exact: true }).locator('[data-line="decision"]')
Expected: "alarm"
Received: "ask"
14 × locator resolved to <div data-kind="ask" data-line="decision" ...>
```

Classified under worker contract §5 as deterministic, with zero re-runs: it
maps to a readable code path.

- The fixture's newest cycle record holds `unlaunchable` on #18 (P1.8):
  `plugins/fleet/tests/fixtures/ui/fleet/state/cycles/20261128T080000Z-0005.json:9`.
- `unlaunchable` is a queued code: `plugins/fleet/src/alarm-catalog.js:35`
  (`NOT_QUEUED`) does not name it. Since J0.6 (#575) every queued alarm is an
  item of the unblock list (`plugins/fleet/src/unblock.js:233-262`,
  `:481-486`), so the list of fleet `fleet` holds `alarm:unlaunchable#18`.
- `plugins/fleet/ui/src/views/Board.jsx:96-97`: a package with an alarm item
  of the unblock list is `ask`. `:98-99` answers `alarm` only when there is no
  such item, and `:85-88` says so: while the unblock read is loading, or when
  it failed, the alarm text stands.
- So P1.8's card is `alarm` from the first render until
  `GET /api/fleets/fleet/unblock` answers (`Board.jsx:576-593`), and `ask`
  from then on. `gate-gv0.spec.js:176` expects `alarm`, an expectation written
  on 2026-12-27 (39d2631), before J0.6. The test passes when line `:195` runs
  before the read answers, and fails when it runs after. In CI the read had
  answered: all 14 polls over 5 s read `ask`.
- `plugins/fleet/ui/e2e/board.spec.js:213-215` has the same shape: it expects
  the link `Open alarm unlaunchable for P1.8`, which `FixLink`
  (`Board.jsx:304-316`) renders only for kind `alarm`.

This package does not cause it. The unblock route's read is the code that was
there, moved (`git diff 290460b a947769 -- plugins/fleet/src/ui/routes/unblock.js`),
its answers are byte-identical (`plugins/fleet/tests/ui-inbox.test.sh`, section
H), no UI file is changed, and the UI calls neither new route. The same test
passed in the worktree at the same head.

Not verified: I could not read the settled unblock list of the gate fixture in
this session (running `fleet unblock list` on a fixture copy was refused by the
permission rules). The settled value `ask` is from the CI log and the code
above.

## Alternatives searched

- Correct the two specs here — `plugins/fleet/ui/e2e/**` is outside
  `allowedPaths`.
- Change `Board.jsx` so P1.8 stays `alarm` — `plugins/fleet/ui/src/**` is in
  `forbiddenPaths`, and `ask` is what J0.6 and J0.11 specify for an alarm item.
- Re-run the CI job — the red is deterministic; §5 gives it zero re-runs. A
  green from a re-run would be the race won, and it would say nothing.
- Push again — a push is a change, never a way to run tests. Nothing is
  pushed after 82b299a; this file is committed locally only.
- Revert the unblock route's move — it does not change the read or its
  timing, and the issue asks for the move.

## The ask

J0.10-b: CI on #583 is red only on `gate-gv0.spec.js:195`, which expects P1.8's Blocked card to be `alarm` and passes only when it runs before the unblock read answers; the settled value is `ask`. How should J0.10 go on? (a) Cut a package that corrects the expectation for P1.8 in `plugins/fleet/ui/e2e/gate-gv0.spec.js:176` and `plugins/fleet/ui/e2e/board.spec.js:213-215` to the settled `ask` (waiting for the unblock read); when it is merged, re-dispatch J0.10 to merge `development`, run the check once and push. (b) Widen J0.10's lane to those two spec files and correct them in #583. (c) Re-run the failed CI job on #583 once and merge on green, leaving the race on `development`. : (a) : decide-by the next PR whose changed paths select the UI stage : cost-of-waiting J0.10 stays unmerged and JV0 (#556) waits on it; until the specs are corrected, every PR that runs the UI stage can go red on the same line
