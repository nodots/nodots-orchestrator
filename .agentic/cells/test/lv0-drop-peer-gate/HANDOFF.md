# HANDOFF: LV0 — drop peer gate (#423)

## Done

- `plugins/fleet/tests/gate-lv0-drop.test.sh` (90 checks, all pass locally). On a
  copy of `tests/fixtures/uv3/` (its `setup.sh`): a real `fleet cycle --apply` on
  `other`, then `fleet export --out --host lab-box`, then `bin/fleet-ship-snapshot`
  through `tests/stubs/sftp` into a drop directory.
  - Server A: `fleet-ui --config <other>` with the uv3 `gh`: the reference answers.
  - Server B: `fleet-ui --drop <dir>#lab` alone, in a directory with no config, with
    a `gh` that logs and exits 1. Round trip of packages (rows with `launchable`
    false, edges), cycle ids, open and resolved alarms, and sessions (A's, scrubbed
    with `src/snapshot.js` `scrub` and without `stateDir`).
  - The shipped file equals the export byte for byte; no L-D3 key
    (`snapshot.REMOVED`), no string starting with `/`, no fixture root.
  - The export's `gh` calls hold no write; B's `gh` log stays empty after every
    read route, `/api/programs`, `/api/fleet-status` and all nine action routes.
  - Refusals: every non-GET route under `/api/fleets/drop-lab/` is 403 and runs no
    fleet command; a rename that fails (`SFTP_STUB_FAIL=rename`) leaves a valid
    `snapshot.json.tmp` alone, and that drop is a 502 naming `snapshot.json` (the
    tmp is never read); a truncated file and `fleet-snapshot/2` are each a 502
    naming the fault; `fleet-ship-snapshot` refuses the truncated file (64); an
    export with a leaked `scratchDir` exits 70, writes nothing, and the
    export-then-ship pipeline (as `drop/fleet-ship.service` runs it) ships nothing.
  - Staleness: `FLEET_DROP_STALE_MINUTES=1`, `at` an hour back: `stale` true,
    `ageSeconds` about 3600, rows still served.
- `plugins/fleet/ui/e2e/gate-lv0-drop.spec.js` (7 tests, all pass locally). Starts
  its own fleet-ui with the `tests/fixtures/ui/` fleet and `--drop` on a snapshot
  exported and shipped from uv3 `other` in its setup; `e2e/server.js` is not used.
  "All fleets": Board shows O1.1 and O1.2 as `fleet drop-lab` with no button, and
  the local P1.4's Dispatch; the drop group is headed
  `drop-lab · acme/other #7 · drop lab-box` with a `snapshot N min` badge and no
  action button in Workers, Alarms and Cycles (Cycles' only buttons select a
  cycle record, `ui/src/views/Cycles.jsx:344`); Dependencies puts acme/other#7
  in the drop band; the local fleet keeps Stop, Resume, Dispatch and the app bar
  actions; every action route is 403 with the stub fleet command silent. A
  second server, `FLEET_DROP_STALE_MINUTES=1` and `at` an hour old, shows
  `· stale` in the group and the app bar.
- No implementation file was edited; no fault was found in L0.1–L0.4b.

## Notes for a cold session

- uv3's `other` has no session records (external worker `x`), so the sessions
  round trip compares `{ sessions: [], ... }` shapes; the L-D3 scrub of sessions
  rows is covered by `tests/export.test.sh` on the ui fixture.
- Run the gate alone with `bash plugins/fleet/tests/gate-lv0-drop.test.sh` and
  the spec with `npm --prefix plugins/fleet/ui run e2e -- e2e/gate-lv0-drop.spec.js`
  (after `npm --prefix plugins/fleet/ui ci`).

## Next

- CI's Standards checks run `bash scripts/test.sh` on the PR; stamp VERIFIED
  against that run at the head sha.

## Plan check

Package issue still matches: yes
