# HANDOFF: G0.6 — Blocked column; Merged a collapsed section (#515)

## Done

- Attempt 1 (610c9d0): the change and its own tests.
  - `ui/src/columns.js`: columns Backlog, Blocked, Queued, Active, Awaiting
    review. `placeOf` answers `blocked` for `cell:blocked`, a fault
    (`faultOf`) or an open `unlaunchable`/`launch-*` alarm on `row.alarms`;
    `merged` for a closed merged package, which no column holds.
    `countPackages().blocked` counts the Blocked column.
  - `ui/src/views/Board.jsx`: Blocked column; `MergedSection` (id
    `board-merged`), collapsed unless `merged=1`, scrolled into view on open.
  - `ui/src/App.jsx`: Blocked tile after Backlog; Merged tile is a button
    ("Show n merged") that sets `view=board&merged=1`.
  - Tests first: `test/columns.test.js`, `src/views/Board.test.jsx`,
    `test/header-buttons.test.jsx`, `e2e/board.spec.js`.
- Attempt 1 stopped on BLOCKER G0.6-lane (nine test files outside the lane);
  decided (a), the lane widened (fdafcda).
- Attempt 2: column assertions only, in the files the issue lists:
  - `src/App.test.jsx`: Active tile 2 → 1 (the cell:blocked package left it).
  - `test/fleet-of-fleets.test.jsx`, `e2e/drop.spec.js`,
    `e2e/gate-lv0-drop.spec.js`: open the Merged section before looking up a
    merged card. `test/launch.test.jsx`: `#merged=1` for the P1.1 lookup,
    hash cleared in `afterEach`.
  - `test/fleet-of-fleets.test.jsx`, `test/drop.test.jsx`,
    `e2e/fleet-of-fleets.spec.js`: Config shows no button in `main` but the
    Merged tile.
  - `e2e/gate-b0-polish.spec.js`: second heading Blocked, third Queued.
  - `e2e/gate-u1-views.spec.js`: `tests/fixtures/uv1/expected.json` is outside
    the lane, so the spec moves P1.5, P1.8, P1.9, P1.12 to Blocked from it and
    opens Merged.

## Next

- `bash scripts/test.sh --changed` green, PR `[READY]: G0.6` into
  `development` with "Closes #515", wait for CI, stamp VERIFIED against it.
- The root `HANDOFF.md` is another package's (UW.2, #439), not this one's.

## Plan check

Package issue still matches: yes
