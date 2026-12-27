# HANDOFF: G0.10 — Board columns scroll on their own; oldest activity first; compact and detailed cards

Package issue: #519. Branch `feat/g0-10-column-scroll`, PR against `development`.

## What is done

All in `plugins/fleet/ui/src/views/Board.jsx`:

- **Column scroll.** `Column` is a flex column: its header (`h3`, label and count) is outside the part
  that scrolls, a `[data-column-scroll]` box with `overflow-y: auto`. So the header stays where it is and
  a scrollbar is there only when the cards overflow.
- **Column height.** `useColumnMaxHeight(boardRef, rowRef)` measures the room, in px: the window height,
  less the top of the columns' row, less what is under the row (the rest of the Board, the bottom padding
  of the Board's ancestors, the row's own horizontal scrollbar). Floor `MIN_COLUMN_HEIGHT` (200 px): under
  that the page scrolls. Measured after each render, on window `resize`, and by a `ResizeObserver` on the
  Board and `document.body`. `App.jsx` is outside the lane, so the Board measures; it changes no shell layout.
- **Order.** `oldestFirst(items)` (exported): oldest `lastActivity.at` first; no activity, or a time that
  does not parse, after the rest by issue number; equal times by issue number. Applied in `Column`, so the
  five columns and Not a package. The Merged section keeps the order of the read.
- **Density.** A `Switch` labeled "Compact cards" on the Board's title line. It is a switch, not a
  `ToggleButtonGroup`: that adds a `role="group"`, and `test/header-buttons.test.jsx:91` (outside the lane)
  lists every group on the page. `cards=compact` in the URL fragment, written in place; detailed is no
  parameter. A compact card has the
  title, the id line with its chips, and the last activity. The decision, worker, PR, waits-on and
  Dispatch lines are on the detailed card only.

`urlState.js` and `url-state.test.js` are in the lane and unchanged: `useUrlParams` already did what the
toggle needs.

## Tests

- `plugins/fleet/ui/test/board-columns.test.jsx` (new, written first; 7 failed on the unchanged tree):
  sort order with mixed, null, equal and unparsable activity; the toggle writes `cards=compact` and
  compact cards hide the worker and PR lines; the header is outside the part that scrolls.
- `plugins/fleet/ui/e2e/board.spec.js`, `G0.10: columns scroll on their own`, at 1280×720:
  30 cards in Queued (the column scrolls, the page height is 720, the header is in the viewport and
  unmoved after scrolling to the last card, a 600 px window still fits); three cards (no overflow);
  the density toggle and a reload. The rows are added with `page.route` on `/api/fleets/*/packages`:
  the fixture and `e2e/server.js` are outside the lane.

## What a cold session needs

- Run from the worktree root: `npm --prefix plugins/fleet/ui ci`, then
  `npm --prefix plugins/fleet/ui test -- test/board-columns.test.jsx` and
  `npm --prefix plugins/fleet/ui run e2e -- board.spec.js`. `npx vitest` is not allowed in a worker session.
- Headless Chromium draws overlay scrollbars (no width), so the E2E measures overflow
  (`scrollHeight` against `clientHeight`), never a scrollbar's width.
- `useColumnMaxHeight` sets state only for a new number (a ref holds the last). Setting the same number
  from the every-render layout effect looped under `App` ("Maximum update depth", 37 App tests).
- The last card is checked `toBeInViewport({ ratio: 0.99 })`: the column's height is a fraction of a px,
  `scrollTop` a whole one.

## What is next

Nothing in this package. A decision for the epic owner, not made here: compact hides the Blocked card's
decision line and the Dispatch button, as the issue lists title, status chips and last activity only.

## Plan check

Package issue still matches: yes
