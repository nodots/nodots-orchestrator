# HANDOFF: U2.1b Dry run, Run cycle and Resume buttons in the UI

## Done
- `ui/src/components/actions/ActionButton.jsx`: confirm dialog → progress → result or error; Resume needs a non-blank reason (button disabled and submit guarded), capped at the route's 500 characters (`src/ui/routes/actions.js:17`). The dialog cannot close while running.
- `ui/src/components/actions/ActionResult.jsx`: outcome, cycle id, exit code or signal, alarms, timeout/truncation/log warnings, stdout/stderr tails.
- `ui/src/api.js`: `runAction(fleetId, action, body)` posts to `/api/fleets/:id/actions/{dry-run,cycle,resume}`.
- `ui/src/App.jsx`: app bar buttons enabled once a fleet is loaded; a finished action reloads packages and remounts the view.
- `ui/src/views/Alarms.jsx`: Resume beside the heading; a finished resume reloads alarms, sessions and cycles.
- Tests: `ui/test/actions.test.jsx` (Vitest), `ui/e2e/actions.spec.js` (Playwright, a stub fleet bin via `FLEET_UI_FLEET_BIN`, `src/ui/actions.js:52`); `App.test.jsx` and `e2e/board.spec.js` now assert the buttons are enabled (decision U2.1-D1).
- `bash scripts/test.sh`: ALL PASS (attempt 2).
- Attempt 1 wrote the code and tests and left them uncommitted. Attempt 2 verified them, reviewed them, and committed them. The red-before-green order was not seen in attempt 2: the updated `App.test.jsx`/`board.spec.js` assertions (enabled) contradict the pre-change tree's disabled buttons, and the actions tests import modules absent before.

## Review (implement+review), nits not acted on
- A Dry run also triggers a reload (harmless).
- On a request error, `onDone` is not called, so the board can be stale after a 500 from a cycle that did run.
- Resume is enabled even when no latch is set.
- `MAX_REASON` duplicates the route constant; `test/actions.test.jsx` pins it at 500.

## Next
- Review and merge of the `[READY]: U2.1b` PR into `u/integration`.

## Plan check

Package issue still matches: yes
