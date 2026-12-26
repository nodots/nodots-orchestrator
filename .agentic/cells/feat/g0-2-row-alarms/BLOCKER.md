# BLOCKER: G0.2 — the fixture launch-trust alarm breaks two suites outside the lane

**Bucket:** on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** #512 (Scope of work, last bullet: "Fixture: add one `launch-trust` alarm on a queued package to the newest record")
**Owner:** the coordinator (epic #509's owner)
**Un-blocks when:** #512 or `SCOPE.json` records a decision on the ask below

## Done so far (committed on this branch)

- `plugins/fleet/src/ui/model.js`: `row.alarms = [{ code, detail }]` on every
  package row. Local fleets: `alarmsByIssue(alarms(fleet).open)`, read from
  `<stateDir>/cycles/` on each `packages` call, not cached with the tracker
  data (next to `lock`). Drop fleets: the snapshot's `alarms.open`. GitHub
  peers: `[]` (`rowsOf` default). An alarm with no issue is on no row.
- `plugins/fleet/tests/ui-row-alarms.test.sh`: written first; 14 of 17 checks
  failed on the pre-change tree, 17 of 17 pass after. Covers: newest-record
  alarm on its row, older-only alarm absent, issue-less alarm on no row, a new
  record shown without `refresh=1` and with no tracker call, no records -> `[]`,
  drop fleet rows carry the snapshot's open alarms, peer rows carry `[]`.
- Run here, all `0 failed`: ui-row-alarms (17), ui-read-api (89), ui-drop (95),
  ui-peers (96), gate-lv0-drop (93), export (70).

Not done: the fixture bullet, and the PR (a `[READY]` title would be false
while an acceptance item is open).

## What was needed, and why

The package asks for one `launch-trust` alarm on a queued package in the
newest fixture record, `plugins/fleet/tests/fixtures/ui/fleet/state/cycles/20261128T080000Z-0005.json`,
called "additive". It is not additive for two suites that assert the exact
open-alarm set of that record:

- `plugins/fleet/tests/ui-read-api.test.sh:183-186` asserts the open list is
  exactly `escalation-cap#13, latched#, unlaunchable#18`. A fourth alarm fails
  it, and "Existing ui-read-api suite passes" is an acceptance criterion.
- `plugins/fleet/ui/e2e/alarms.spec.js:89` asserts the open codes are exactly
  `['unlaunchable', 'escalation-cap', 'latched']`; its kind-filter test
  (`:124-131`) also expects exact row lists per kind.

Both files are outside `allowedPaths`, so the fixture edit cannot land green
in this lane.

A second, smaller point: `routes/trust.js:31-32` ties a `launch-trust` alarm to
a target by `detail` starting with the target's absolute `localPath`. A static
record cannot know that path, so a fixture alarm the Trust view links needs
`@ROOT@` in its detail and a substitution in `fixtures/ui/setup.sh` (in lane),
as `ui-trust.test.sh:35` does for its own records.

## Alternatives searched

- Add the alarm in a new, newer record (0006) instead of 0005 — changes
  `newest` and the cycle count; breaks `ui-read-api.test.sh:176-177,182` and
  `export.test.sh:49`, more than the original.
- Add it to an older record only — it is then resolved, not open, and is on no
  row: not what the bullet asks for.
- Have each later test write the record at run time (as `ui-trust.test.sh:35`
  does) — works with no lane change, but drops the bullet's intent that the
  shared fixture carry one for later UI packages, the gate and the fixture dev UI.

## The ask

G0.2-a: How does the fixture launch-trust alarm land? Options:
(1) widen G0.2's lane by `plugins/fleet/tests/ui-read-api.test.sh` and
`plugins/fleet/ui/e2e/alarms.spec.js`, and I add the alarm (on P1.5, #15, with
`@ROOT@/api ...` detail substituted by `setup.sh`) and update the two exact
expectations; (2) drop the bullet from G0.2, ship the row field now, and move
the fixture alarm to the package that first needs it (G0.6 or the gate) with
those two files in its lane; (3) drop it entirely; tests write their own
record at run time.
: Recommend (1) — two assertion lines, and the shared fixture then has the
Blocked-column case every later package expects.
: decide-by G0.6 dispatch
: cost-of-waiting G0.2 cannot open its `[READY]` PR; the Blocked column (G0.6), which places packages by `row.alarms`, waits on it.
