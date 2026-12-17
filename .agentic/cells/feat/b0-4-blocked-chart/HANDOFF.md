# HANDOFF: B0.4 — Blocked chart on the Cycles page (#397)

## Done
- `plugins/fleet/ui/src/views/Cycles.jsx:24-30` `SERIES`: added `{ key: 'blocked', label: 'Blocked' }` after Active. The chart now has five figures in order: Merged, Awaiting review, Active, Blocked, Queued. Nothing else in the view changed; `SeriesChart` already draws a null count as a hollow "no count" marker.
- `plugins/fleet/ui/test/cycles.test.jsx`: written first and run red (2 failures: no Blocked figure; SVG count 4). Changes:
  - `record()` default `counts.blocked` 1 → 3, so the default record's blocked value is distinct from its other counts.
  - Figure indexes shifted for Queued (`figures[3]` → `figures[4]`); figure-name list and SVG count updated to five.
  - New assertions: Blocked titles are `0002: 3`, `0003: no count`, `0004: 0`, `0005: 0` (oldest first), and the no-count record is a marker below the baseline.
- `plugins/fleet/ui/e2e/cycles.spec.js`: `Blocked` added to the chart series checks and to `SERIES_NAMES`; the Blocked points are checked to be titled `<cycleId>: 1` for all five fixture records (fixture `counts.blocked` is 1 in each; fixtures not edited).
- Unit tests after change: 179/179 pass; `npm --prefix plugins/fleet/ui run lint` clean.

## Interpretation
- The package says the Blocked figure has one point per record "on records where `blocked` differs from every other count". I read that as: the unit test uses a blocked value distinct from the other counts so a wrong field cannot pass. I did not add any filtering to the chart itself. If the coordinator meant a runtime filter, that would be a scope change to the package issue.

## Next
- Run `bash scripts/test.sh` from the worktree root on the final head; push; open the `[READY]: B0.4` PR against `development` with `Closes #397`; post the `VERIFIED:` stamp.

## Plan check

Package issue still matches: yes
