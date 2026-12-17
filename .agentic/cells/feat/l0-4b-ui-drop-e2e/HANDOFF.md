# HANDOFF: L0.4b — UI: browser E2E for a drop fleet against a real snapshot

## Done

- New `plugins/fleet/ui/e2e/drop.spec.js`. It starts its own fleet-ui, as
  `e2e/fleet-of-fleets.spec.js` and `e2e/gate-u3-fleets.spec.js` do:
  `--config <fixtures/ui fleet> --drop <tmp>/drop#lab`, where
  `<tmp>/drop/snapshot.json` is a copy of
  `plugins/fleet/tests/fixtures/ui-drop/valid/snapshot.json` with `at` set to
  now. `e2e/server.js` is unchanged.
- The local fleet sits beside the drop fleet in the same UI, so the "action
  buttons the same UI shows for a local fleet" are observed, not assumed: test 1
  asserts Dry run, Run cycle, Close fleet, Dispatch P1.4, Stop, Resume and Edit
  for `fleet`; the drop tests assert none of them (`ACTION`) for `drop-lab`.
- Acceptance criteria covered:
  - badge `snapshot <n> min` in the app bar, titled with the snapshot's host and
    `at` (`ui/src/components/FleetGroup.jsx:35`, `ui/src/App.jsx:267`);
  - Board: D1.1 in Merged, D1.2 in Active, D1.3 in Queued with no Dispatch
    (the server sets `launchable: false`, `src/ui/model.js:319`);
  - Cycles: the snapshot's two records, newest selected;
  - no action button for `drop-lab` in Board, Workers, Alarms, Cycles,
    Dependencies or Config, and the stub fleet command (`FLEET_UI_FLEET_BIN`)
    records no call;
  - Workers: cards for a, b and x from the snapshot, and no request path
    containing `/workers/` (`ui/src/views/Workers.jsx:500`).

## Not run here

The worker session could not run `npm ci`, `node --check` or Playwright in the
worktree: each was refused for want of approval. The Standards checks workflow
runs `bash scripts/test.sh`, which runs the UI e2e suite
(`scripts/test.sh:182`), so CI on the PR is the first run of this spec. No
implementation file changed, so "failing test first" applies as: the spec
asserts L0.3 and L0.4 behavior already merged.

First CI run (standards, run 50010055678, head acb4067): 4 of 5 drop tests
passed; "no action button in any view" failed on the stub-call log, which held
`doctor --config <local fleet config>`. That call comes from the local fleet's
Config view in test 1, not from the drop fleet: a spec bug. The assertion now
requires every recorded call to name the local fleet's config.

## Next

- Wait for the PR's checks. A red in `drop.spec.js` is a diagnosis: a selector
  of this spec is fixed here; a shape mismatch between L0.3 and L0.4 is a
  BLOCKER naming the package that owns it (L0.3 #421 or L0.4 #422).

## Plan check

Package issue still matches: yes
