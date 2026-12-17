# HANDOFF: B0.9 — UI state in the URL: Board and Cycles selections

Issue #400, branch `feat/b0-9-url-state-views`.

## Done

- `plugins/fleet/ui/src/views/Cycles.jsx` `FleetCycles`: takes `inUrl`. When true
  (one fleet), the outcome filter reads and writes `outcome` (`all` removes it) and
  the selected record reads and writes `cycle`, through `useUrlParams` from
  `src/urlState.js` (B0.8), with `replaceState`. An outcome no record has falls back
  to `all`; a `cycle` not in the shown records falls back to the newest shown (the
  existing `shown.find(...) || shown[0]`). `Cycles` passes `inUrl={!all}`, so in
  All fleets each group keeps its own local state and the URL is neither read nor
  written.
- `plugins/fleet/ui/src/views/Board.jsx` `Board`: `showOther` is `other === '1'` in
  the URL; the toggle writes `other=1` or removes it, in place. Applies to one fleet
  and All fleets alike (the issue does not exclude All fleets for the Board).
- Tests: `test/url-state-views.test.jsx` (6 unit tests) and
  `e2e/url-state-views.spec.js` (2 e2e tests, the issue's two reload criteria). The
  Board e2e adds a `package: false` row to the fixture's packages through
  `page.route`, since the fixture has no Not a package row of its own.
- Failing test first: before the change, 3 of the 6 unit tests and both e2e tests
  failed on their URL assertions (`bash scripts/test.sh`, `FAILED`). The fallback
  and All-fleets unit tests passed before the change too: they guard behavior the
  change must keep.

## Not done / notes for the next package

- `cycle` and `outcome` are not keepOnHistory parameters, and nothing clears them on a
  view or fleet change (that would be `App.jsx`, forbidden here). A stale `cycle` from
  another fleet falls back to the newest record; a stale `outcome` that the new fleet
  also has still filters it.

## Plan check

Package issue still matches: yes
