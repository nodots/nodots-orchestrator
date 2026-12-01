# HANDOFF: U1.6 (#280) — Config view (read) and the doctor panel

## Done

- `plugins/fleet/src/ui/routes/config.js`: `GET /api/fleets/:id/config` -> `{ file, raw, loaded }`, both read from the file at request time (a file that does not load is a 422). `GET /api/fleets/:id/doctor` runs `node $FLEET_UI_FLEET_BIN doctor --config <file>` (default `bin/fleet.js`) as an async child (U-D4). One child per config at a time, at most one started per 60 s. Lines come back as `{ level, text }`, with level `ok`, `warn` or `fail` from doctor's prefixes, `info` for an unprefixed stdout line, and `stderr` for a stderr line. A run is killed after 5 min and reported `timedOut`. `passed` is exit 0 only.
- `plugins/fleet/ui/src/views/Config.jsx`: sections Program, Coordinators (with the X-D1 warning when unset), Targets, Workers, Models and sessions, Escalation, Review, Paths, and Other for any key no section names. Every leaf is a disabled field labeled by its path. A Form tab and a JSON tab (file and loaded), and the doctor panel.
- Tests: `plugins/fleet/tests/ui-config-route.test.sh` (17 checks), `plugins/fleet/ui/test/config.test.jsx` (9 tests), `plugins/fleet/ui/e2e/config.spec.js` (5 tests). The E2E writes its stub fleet command to a temp dir, because `tests/stubs/**` is outside the lane.

## Next

- U2.4 makes the form editable.
- `board.spec.js` opens the Config view against the real `bin/fleet.js doctor` on the fixture. That run starts a child, and the doctor route answers 200 whatever doctor's exit code.

## Plan check

Package issue still matches: yes
