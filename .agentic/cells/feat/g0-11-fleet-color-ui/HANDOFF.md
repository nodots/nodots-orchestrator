# HANDOFF: G0.11 — Fleet color in the UI: card stripe, dot in the fleet picker, header band (nodots/nodots-orchestrator#520)

Branch `feat/g0-11-fleet-color-ui`, from development 466760d. Attempt 2: attempt 1
stopped on the lane (G0.11-1); the lane was re-cut to take in the six test files
that query the picker, and this attempt did the work.

The `HANDOFF.md` at the repo root is another package's (UW.2), left in the tree
before this one. It is outside this lane and was not changed.

## Done

- **Helpers.** `plugins/fleet/ui/src/components/FleetGroup.jsx`: `fleetColor(fleet, mode)`
  (the palette value of `fleet.color` in that mode, or null), `useFleetColor`,
  `useFleetStripe` (the card's inline `borderLeft: 4px solid <color>`, or
  undefined), `FleetDot` (an `aria-hidden` span, `data-fleet-dot="<name>"`).
  Values come from `ui/src/palette.js` `colorHex`, which is not changed.
- **Picker.** `src/App.jsx`: the `TextField select` is no longer native. Each
  fleet's `MenuItem` is its dot and its label; All fleets has no dot. The
  closed picker shows the picked entry, dot included. `SelectDisplayProps`
  sets `aria-labelledby` to the label alone, so the accessible name is exactly
  "Fleet" in a browser (MUI's default adds the picked entry's text). The URL
  state is the same `setFleetId` (a history entry).
- **Band.** `src/App.jsx`: with one fleet picked, a 4 px `data-fleet-band` box
  after the app bar, in the fleet's color. It is `position: absolute` at its
  place in the flow, so it moves nothing. None for All fleets.
- **Stripe.** `src/views/Board.jsx` `PackageCard`; `src/views/Workers.jsx`
  `WorkerCard` and the peer cards of `PeerWorkers` (both take `fleet` now).
- **All fleets.** The fleet chip on a Board card has the dot in its label;
  the `FleetGroup` heading has the dot before the name.
- **No color.** A fleet whose `color` is null (a drop fleet whose snapshot
  cannot be read, `src/ui/model.js:318`) has no dot, stripe or band. Its name
  is shown as before.

## Tests

- `ui/test/fleet-color-ui.test.jsx` (new, 8 tests, written first: 8 failed on
  466760d): the picker's name, its dots and All fleets without one; a fleet
  with no color; a pick writes the URL as a history entry; keyboard (ArrowDown
  opens, ArrowDown moves, Enter picks); the band for one fleet and not for All
  fleets; Board stripes of two fleets differ and match the chip's dot; Workers
  stripes and the FleetGroup heading's dot; dark mode values.
- `ui/e2e/fleet-of-fleets.spec.js` (4 new tests, on the local fleet and the
  peer): the picker's dots in two colors; in All fleets every card's stripe
  equals its fleet's dot, on the Board and on Workers; a fleet picked from the
  keyboard shows the band under the app bar, 4 px, and `main` starts where the
  bar ends; dark mode.
- Picker-query updates only, for the Select: `ui/src/App.test.jsx`,
  `ui/test/closed-fleets.test.jsx`, `ui/test/drop.test.jsx`,
  `ui/test/fleet-of-fleets.test.jsx`, `ui/test/url-state.test.jsx`,
  `ui/e2e/drop.spec.js`, `ui/e2e/gate-lv0-drop.spec.js`,
  `ui/e2e/gate-u3-fleets.spec.js`. No assertion on behavior was changed.
- `ui/e2e/board.spec.js` and `ui/e2e/url-state.spec.js` are in the lane and
  were not changed.

## Learned

- The band first took 4 px of the flow. `e2e/board.spec.js:472` ("a column
  with three cards shows no scrollbar", 1280x720) then failed: the third card
  was 3 px out of the viewport. The band was moved out of the flow; that test
  is unchanged.
- An MUI menu scales while it opens: a dot's bounding box read then is not its
  size. The E2E reads the computed `width` and `height`.
- While the picker's list is open the page behind it is `aria-hidden`: a unit
  test that queries the picker then needs `{ hidden: true }`.
- `npm --prefix plugins/fleet/ui exec -- vitest` runs in the repo root, not
  the package: use `npm --prefix plugins/fleet/ui test -- <file>`.

## Final run (head 2ae1b97, before this file's commit)

- `bash scripts/test.sh --changed`: `selected: 0 fixture test(s), ui yes, evals no`;
  `PASS ui: ci`, `browsers`, `lint`, `test`, `build`, `e2e`; `ALL PASS`.
- Unit: 37 files, 333 tests passed. E2E: 116 tests.

## Next

- CI on the PR (`bash scripts/test.sh --changed`) is the evidence; no stamp is
  posted when it is green at the head.
- For review: the picker's accessible name is "Fleet" alone, as the issue
  asks. MUI's default would name it "Fleet <picked entry>"; the picked entry
  is the combobox's text content instead.

## Plan check

Package issue still matches: yes
