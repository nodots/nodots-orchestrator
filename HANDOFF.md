# HANDOFF: UW.1 — Unblock wizard: Apply in reach, latched as an item (nodots/nodots-orchestrator#433)

Branch `fix/ui-unblock-wizard-flow`, cut from development 60beb4f (contains #432).
Not pushed; no PR opened, nothing posted to GitHub.

## Done

- The latch is an item whenever `state.json` is latched (what `fleet cycle`
  refuses on, `src/cycle.js` `if (state.latched && apply)`), whatever the newest
  cycle record holds. `src/unblock.js` `latchItem()`: id `latched`, source
  `latch`, listed first, options Resume (`record` + `resume`, note required,
  recommended) and Stay latched (record only, a hold). A `latched` alarm in the
  record no longer makes an item (`alarmItems` skips it). The drop-peer route
  (`src/ui/routes/unblock.js`) builds the same item from the snapshot's latch.
- Manual lane step: an option whose label matches
  `/allowedPaths|SCOPE\.json|\bre-?cut\b|\bwiden/i` gets a `manual` step after
  `record` (`withManualSteps`), detail "re-cut the lane in #<issue>'s
  `### SCOPE.json` before the next cycle; this wizard does not edit issue
  bodies", with the issue URL. Apply reports it `ok` and runs nothing.
- `UnblockWizard.jsx`: Preview and Apply in `DialogActions` (Back, Preview,
  Apply, Next, Close); per-step state lifted to the wizard (`derive()`). Next on
  an item step not applied opens "Continue without applying?" (Stay /
  Continue); Continue labels the step `skipped`. No confirmation for a peer
  (read-only). Run cycle disabled with "Nothing is applied: a cycle now would
  meet the same blocks." at 0 applied, and with "the fleet is latched; resume
  it first" while a latch item exists and no applied run of it ran `resume`.
  A plan step with a URL shows a `#<issue>` link.

## Tests

- `tests/unblock.test.sh`: section F rewritten (latch from state.json, first,
  one item, Resume/Stay), new section K (manual step). 104 checks.
- `ui/test/unblock-wizard.test.jsx`: 6 new tests; old ones moved to footer
  buttons and the Next confirmation. Fixture
  `ui/test/fixtures/unblock-items-latched.json` added, `unblock-items.json`
  re-recorded (manual steps).
- `ui/e2e/unblock-flow.spec.js` (1512x900, latched fixture); server setup moved
  to `ui/e2e/unblock-fleet.js`, shared with `unblock.spec.js`. Run against
  60beb4f it fails ("Unblock (4 blocked)" never appears).

## Next

- Push, PR into `development`, stamp.
- Open questions are in the package report: "re-cut" matches "re-cut this
  branch from `main`" (N3.4-a option a), which is a branch, not a lane.
