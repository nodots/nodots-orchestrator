# HANDOFF: U2.1 action runner (#282)

## Done
- `plugins/fleet/tests/ui-actions.test.sh`: written first; against the tree without the runner it failed 41 of 45 checks (routes 404, module missing).
- `plugins/fleet/src/ui/actions.js`: `runExclusive(fleet, name, fn)` (one action per config file, 409 naming the running one; one line per run to `<stateDir>/ui-actions.jsonl`, opened 0600 and fchmod 0600) and `runFleet(fleet, args)` (async `spawn` of `$FLEET_UI_FLEET_BIN` or `bin/fleet.js` under this node, argv array, no shell, SIGKILL at `maxCycleMinutes`). The spawn/timeout shape mirrors the doctor runner in `src/ui/routes/config.js:49-88`.
- `plugins/fleet/src/ui/routes/actions.js`: `POST /api/fleets/:id/actions/{dry-run,cycle,resume}`. Resume validates `{ reason }` (string, not blank, at most 500 characters, no NUL) before anything runs. The server picks the file up through `loadRoutes` (`src/ui/server.js:102`), so no server change.
- Review pass (implement+review): two Important findings fixed in 548859a. A log write that fails no longer replaces the action's result or error. It is reported on stderr and as `logError`. A regression check was added and seen failing first (EISDIR) before the fix.

## Not done, by design
- No UI and no browser E2E: decision U2.1-D1 on #270 moved them to U2.1b (#324).
- Review nits left as they are: SIGKILL at exactly `maxCycleMinutes` leaves `cycle.lock` for the next cycle to take over as stale (`cycle.js:128`), and the issue asks for that timeout. stdout over 1 MB has no report (`truncated` is true). `spawnFleet` duplicates `runDoctor`, which is outside this lane.

## Next
- U2.2-U2.4 call `require('../actions').runExclusive` so single-flight holds across every action.

## Plan check

Package issue still matches: yes
