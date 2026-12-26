# BLOCKER: G0.2 — row.alarms and the fixture alarm break two goldens outside the lane

**Bucket:** on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** #512 (Scope of work: `row.alarms` on every row; the fixture `launch-trust` alarm)
**Owner:** the coordinator (epic #509's owner)
**Un-blocks when:** `SCOPE.json` for G0.2 adds `plugins/fleet/tests/fixtures/uv0/packages.expected.json` and `plugins/fleet/tests/fixtures/uv1/expected.json` (or #512 records another decision)

## Done so far (on this branch)

- `plugins/fleet/src/ui/model.js`: `row.alarms = [{ code, detail }]` (commit 9f868b1).
  Local fleets read the newest cycle record on every packages call; drop fleets
  use the snapshot's `alarms.open`; GitHub peers `[]`.
- `plugins/fleet/tests/ui-row-alarms.test.sh`: written first (14 of 17 failed
  before the change); now also checks P1.5's fixture `launch-trust` alarm.
- G0.2-a decided as option (1): the fixture record
  `tests/fixtures/ui/fleet/state/cycles/20261128T080000Z-0005.json` now holds
  `launch-trust` on #15 (P1.5, queued). `ui-read-api.test.sh:185` and
  `ui/e2e/alarms.spec.js:89` updated for it.
- The alarm's detail starts `./api`, not `@ROOT@/api`: `gate-u0-server.test.sh:111`
  asserts the packages body holds no path of the run's temp directory, and an
  absolute detail would put one in P1.5's `alarms`. The Trust view
  (`src/ui/routes/trust.js:31-32`) therefore does not link this fixture alarm
  to a target; `ui-trust.test.sh` keeps its own records for that.

## Evidence

`bash scripts/test.sh --changed` on this tree: exit 1, `FAILED`. Every fleet
test passes but one, and the UI e2e has 1 failed, 99 passed:

- `FAIL  plugins/fleet/tests/gate-u0-server.test.sh  --- 35 checks, 1 failed`
  (`3: /api/fleets/fleet/packages is byte-equal to fixtures/uv0/packages.expected.json`)
- `✘ e2e/gate-u1-views.spec.js:166:1 › 4. Alarms: the open alarms, and the resolved ones under Resolved`

In-lane suites pass: ui-row-alarms (18 checks), ui-read-api (89), ui-drop (95),
ui-peers (96), ui-trust (41), export (70), gate-lv0-drop (93), and all four
`e2e/alarms.spec.js` tests.

## What was needed, and why

Two golden files outside `allowedPaths` pin what this package changes:

- `plugins/fleet/tests/fixtures/uv0/packages.expected.json`:
  `tests/gate-u0-server.test.sh:134-139` compares `GET /packages` byte for byte
  with it. Every row now has an `alarms` field (P1.3, P1.5, P1.8 non-empty), so
  gate U0 fails until the golden is regenerated. G0.1 had to do the same for
  `lastActivity` (commit 41a9e27, "G0.1: lastActivity in the U0 packages golden").
- `plugins/fleet/tests/fixtures/uv1/expected.json:37`: `alarms.open` is
  `["escalation-cap", "latched", "unlaunchable"]`; `ui/e2e/gate-u1-views.spec.js:171-172`
  asserts the Open tab count and codes from it. The fixture alarm adds
  `launch-trust`.

## Alternatives searched

- Leave `alarms` off rows that have none — still changes P1.3/P1.5/P1.8 in the
  golden, and the issue requires `[]` on every row.
- Drop the fixture alarm — uv1 then passes, but uv0 still fails on the row
  field, and G0.2-a already chose to land the alarm.
- Put the alarm in a newer record — changes the newest record and the cycle
  list, breaking `ui-read-api.test.sh:176-177`, `export.test.sh:49` and
  `uv1/expected.json` "cycles" too (searched by the first attempt).

## The ask

G0.2-b: widen G0.2's lane by the two goldens? Options: (1) add
`plugins/fleet/tests/fixtures/uv0/packages.expected.json` and
`plugins/fleet/tests/fixtures/uv1/expected.json` to `allowedPaths`; I
regenerate the uv0 golden with `UV0_ACTUAL_OUT` (`gate-u0-server.test.sh:132`)
and add `launch-trust` to uv1's `alarms.open`; (2) another package owns the
goldens and G0.2 merges red on gate U0/U1 (not recommended).
: Recommend (1), as G0.1 did for `lastActivity`.
: decide-by G0.6 dispatch
: cost-of-waiting G0.2 cannot open a green `[READY]` PR; G0.6 (Blocked column) waits on `row.alarms`.
