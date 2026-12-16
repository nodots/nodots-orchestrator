# HANDOFF: B0.1 — Backlog as column 0 on the Board, with fault badges

## Done

- `plugins/fleet/ui/src/columns.js`: `Backlog` is first in `COLUMNS`. `placeOf` returns `'backlog'` where it returned `'unplaced'`. `countPackages` counts `backlog` in place of `unplaced`. The new `faultOf(p)` returns a reason or null: SCOPE.json problems, an unknown `cell:` label, or no label with a PR, checked in that order.
- `plugins/fleet/ui/src/views/Board.jsx`: Backlog renders in the swimlane `Stack`, and the "No column" block is gone. Backlog cards carry a warning `Chip` naming the `faultOf` reason, and no label chip. Other columns show no fault chip.
- `plugins/fleet/ui/src/App.jsx`: the `Backlog` tile is always shown, after `Packages`. The `No column` tile is gone.
- Tests:
  - new `test/columns.test.js`;
  - `src/views/Board.test.jsx`: column order, fault chips on constructed rows, no chip on queued P1.9;
  - `test/refresh.test.jsx`: the Backlog tile equals the Backlog column;
  - `e2e/board.spec.js`: the first heading is `Backlog (0)` on the fixture fleet.
- Before the change, `bash scripts/test.sh` failed only on the new assertions: 12 unit tests and 1 E2E. After it, ALL PASS.

## Next

- Coordinator review and merge of the `[READY]: B0.1` PR.

## Resume notes

- The worker session can run only `bash scripts/test.sh`. Direct `npx vitest` and compound commands are refused.
- The fixture `plugins/fleet/tests/fixtures/ui/**` is unchanged, as the package requires.

## Plan check

Package issue still matches: yes
