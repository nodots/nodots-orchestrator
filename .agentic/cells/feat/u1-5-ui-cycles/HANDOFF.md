# HANDOFF: U1.5 Cycles view

## Done
- `plugins/fleet/ui/test/cycles.test.jsx` was written and committed first. Against the placeholder view, 8 of 8 failed (`Unable to find role="list" and name "Cycle records"`).
- `plugins/fleet/ui/src/views/Cycles.jsx` reads `GET /api/fleets/:id/cycles`, which returns records newest first (`plugins/fleet/src/ui/model.js:201`). It shows:
  - A counts chart: four small charts (Merged, Awaiting review, Active, Queued). Each has its own 0..max scale and one point per record, oldest on the left. A record with no count gets a hollow marker below the axis, titled `no count`, and is never plotted as a zero. The chart ignores the filter.
  - An outcome filter, which narrows the list. The detail panel follows the filter.
  - The list, with each record's outcome and streak.
  - A detail panel. Movement comes first, then counts, then each non-empty section. Titles, line formats and count words follow `plugins/fleet/src/report.js` `render()`.
  - `assignHeld` (`cycle.js:234`), which the text report leaves out, shown as "Not assigned". Any other field with no title is shown by its key, so the view never drops a section.
- `plugins/fleet/ui/e2e/cycles.spec.js` runs against the fixture fleet. It checks the five records newest first with outcome and streak, one point per record in each series, the filter, and the detail sections.
- Review: one independent pass followed REVIEW.md. It had no Important findings. I fixed all five nits it listed, plus the null-outcome caption. It also flagged the untracked root `node_modules/`, a vitest cache I had created; I deleted it.

## Next
- Review and merge the `[READY]: U1.5` PR against `u/integration`.

## Notes
- Run vitest as `npm --prefix plugins/fleet/ui exec -- vitest run --root plugins/fleet/ui ...`. A bare run from the repo root skips the jsdom config and writes a cache to `<root>/node_modules`, which the lane hook flags.
- I did not take a screenshot of the chart. The layout is checked only through the DOM assertions in the unit and E2E tests.

## Plan check

Package issue still matches: yes
