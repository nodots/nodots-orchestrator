# HANDOFF: U2.3 launch from the Board and Dependencies views (#284)

## Done
- `plugins/fleet/tests/ui-launch.test.sh`: written first. Against the tree without the route it failed 35 of 42 checks (the route was a 404). The busy-first check was also seen failing (1 of 43) before its fix.
- `plugins/fleet/src/ui/routes/launch.js`: `POST /api/fleets/:id/actions/launch`, body `{ issue }`. It runs `fleet launch <issue> --apply --config <file>` through `runExclusive`/`runFleet` (`src/ui/actions.js:101`, `:136`). Refusals, in order, each running and logging nothing:
  - 400: the issue is not a positive integer.
  - 409: another action is running (`running(fleet)`, checked before any tracker read).
  - 404: the issue is not a package of the epic.
  - 409: the package is not `launchable` in a fresh read of the model (`model.js:172`). The message lists every reason.
  The read model is synchronous, and `runExclusive` takes the fleet before its first await (`actions.js:105`), so nothing can start between the check and the launch. The server picks the route up through `loadRoutes` (`server.js:102`).
- `ui/src/views/Board.jsx`: exports `DispatchButton` and `launchOutcome`. A card shows Dispatch only when `p.launchable`. A run counts as dispatched only when it exits 0 and `report.launched` holds the issue. Otherwise the card shows the exit (or timeout) and the alarms or stderr.
- `ui/src/views/Dependencies.jsx`: the side panel shows the same `DispatchButton` for the selected package. `SidePanel.jsx` is outside the lane, so the button renders under it, in the same `Paper`.
- Tests:
  - `ui/test/launch.test.jsx` (vitest).
  - `ui/e2e/launch.spec.js` (Playwright, the U0.3 fixture fleet). It points `FLEET_UI_FLEET_BIN` at a stub, which `e2e/server.js` passes through its env, so a click goes through the real route and runner but launches nothing.
- Review pass (implement+review): no Important findings. Four nits fixed:
  - busy is checked first;
  - stdout JSON is never shown raw;
  - the disabled-button comment is corrected;
  - the reason for a missing cell: label reads cleanly.

## Not done, by design
- After a dispatch, the packages are not re-read: `App.jsx` is forbidden and owns the read. A remounted button is enabled again. A second click gets the server's 409, because the package now has a session.

## Next
- The coordinator merges into `u/integration`. U2.4 can reuse `DispatchButton`'s pattern for its action.

## Plan check

Package issue still matches: yes
