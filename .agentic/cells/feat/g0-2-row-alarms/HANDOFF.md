# HANDOFF: G0.2 — Open alarms on each package row (#512)

## Done

- `plugins/fleet/src/ui/model.js`: `row.alarms = [{ code, detail }]`, the
  alarms with the row's issue that `model.alarms` counts open (newest cycle
  record). `alarmsByIssue` skips an alarm with no issue. Local fleets read
  `<stateDir>/cycles/` on every packages call (not cached with tracker data,
  like `lock`); drop fleets use the snapshot's `alarms.open`; GitHub peers `[]`.
- `tests/ui-row-alarms.test.sh` (written first; 14 of 17 failed before the
  change): unlaunchable on its row, older-record alarm absent, no-issue alarm
  on no row, drop rows, peer `[]`, new record shown without `refresh=1`,
  P1.5's fixture `launch-trust` alarm. 18 checks.
- Fixture (G0.2-a, option 1): newest record
  `tests/fixtures/ui/fleet/state/cycles/20261128T080000Z-0005.json` holds
  `launch-trust` on #15 (P1.5, queued). Its detail starts `./api`, not an
  absolute path, because `gate-u0-server.test.sh:111` forbids temp paths in
  the packages body.
- Updated for it: `ui-read-api.test.sh:185`, `ui/e2e/alarms.spec.js:89`.
- Goldens (G0.2-b, option 1): `tests/fixtures/uv0/packages.expected.json`
  gains `"alarms"` on every row (P1.3 escalation-cap, P1.5 launch-trust, P1.8
  unlaunchable, the rest `[]`), placed after `lastActivity` as `rowsOf` emits
  it. Edited by hand: running `UV0_ACTUAL_OUT=... bash plugins/fleet/tests/...`
  is outside the session's allow rule. `tests/fixtures/uv1/expected.json`
  `alarms.open` gains `launch-trust` (sorted, as
  `e2e/gate-u1-views.spec.js:169` sorts).

## Next

- CI on the PR is the evidence; stamp VERIFIED against the CI run.

## Plan check

Package issue still matches: yes
