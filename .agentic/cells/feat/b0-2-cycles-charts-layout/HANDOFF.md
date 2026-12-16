# HANDOFF: B0.2 — Cycles page: charts on top, full width

## Done

- `plugins/fleet/ui/src/views/Cycles.jsx`: `SeriesChart` draws into a 640×200
  `viewBox` with `width="100%"`, `height: auto` and `min-height: 200px`, so the
  plot scales with its figure and marks and text keep their proportions. Font
  12, padding widened to fit it. Every `data-testid` and `<title>` is kept;
  `SERIES` is unchanged.
- `CountsChart`: a CSS grid, one column, two columns at `min-width: 1200px`,
  still rendered above the Outcome filter, list and detail.
- `test/cycles.test.jsx`: every chart SVG has `width="100%"` and a `viewBox`.
- `e2e/cycles.spec.js`: at 1920×1080 each figure is ≥45% of `main`'s content
  width, ≥200 px high, its baseline ≥90% of the figure's width, two per row,
  and the grid sits above the filter, list and detail; at 1000 px each chart
  has its own row and is ≥200 px high.
- The new tests failed against the pre-change tree (unit: width `240` not
  `100%`; e2e: figure width 258 < 752.4, height 109.9 < 200), and pass after.
  `bash scripts/test.sh` ends `ALL PASS`.

## Next

Review and merge the `[READY]: B0.2` PR. B0.4 adds Blocked to `SERIES`; the
grid places a fifth chart on its own row with no further change.

## Plan check

Package issue still matches: yes
