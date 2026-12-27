# BLOCKER: G0.6 — existing UI tests outside the lane assert the old columns

**Bucket:** on a decision
**Kind:** human-decision
**Class:** scope
**Reference:** #515 (G0.6), lane `.agentic/cells/feat/g0-6-blocked-column/SCOPE.json`
**Owner:** coordinator (owner of epic #509)
**Un-blocks when:** SCOPE.json `allowedPaths` for G0.6 lists the nine test files below (or the issue names another package to carry their updates)

## What was needed, and why

The change is built and its own tests pass on this branch (commit after
`de730ba`):

- `ui/src/columns.js`: columns Backlog, Blocked, Queued, Active, Awaiting
  review; `placeOf` answers `blocked` for `cell:blocked`, a fault (`faultOf`)
  or an open `unlaunchable`/`launch-*` alarm on `row.alarms`; still answers
  `merged` for a closed merged package; no Merged column. `countPackages`
  counts `blocked` as the Blocked column.
- `ui/src/views/Board.jsx`: Blocked column with a warning chip naming why;
  Merged is a collapsed section under the columns (`section` "Merged"),
  toggled like Not a package, kept in the URL as `merged=1`, scrolled into
  view when it opens.
- `ui/src/App.jsx`: Blocked tile after Backlog; Merged tile holds a button
  that sets `view=board&merged=1` and scrolls to the section.
- Tests in the lane, written first and red on the old tree, now green:
  `test/columns.test.js`, `src/views/Board.test.jsx`,
  `test/header-buttons.test.jsx`, `e2e/board.spec.js`.

Acceptance criterion 5 says "Existing UI unit and E2E suites pass, with only
column assertions updated". The column assertions that break are in files
outside `allowedPaths`. `bash scripts/test.sh --changed` on this branch:

```
Test Files  4 failed | 26 passed (30)
     Tests  5 failed | 259 passed (264)
7 failed · 6 did not run · 92 passed   (e2e)
```

Every failure is the intended behavior change, none is a bug:

| File (under `plugins/fleet/ui/`) | Line | Why it fails |
|---|---|---|
| `src/App.test.jsx` | 62 | Active tile expects 2; the blocked package now leaves Active (1) |
| `test/fleet-of-fleets.test.jsx` | 132 | Q51 expected in a Merged column; the section is collapsed |
| `test/fleet-of-fleets.test.jsx` | 176 | Config view asserts no button in `main`; the Merged tile is a button |
| `test/drop.test.jsx` | 191 | same: no button in `main` on Config |
| `test/launch.test.jsx` | 62 | P1.1 (merged) card looked up; the section is collapsed |
| `e2e/drop.spec.js` | 172 | D1.1 expected in a Merged column |
| `e2e/fleet-of-fleets.spec.js` | 223 | no button in `main` on Config |
| `e2e/gate-b0-polish.spec.js` | 182 | second column heading expected Queued; it is Blocked |
| `e2e/gate-lv0-drop.spec.js` | 177, 312 | O1.1 (merged) card looked up on the Board; collapsed |
| `e2e/gate-u1-views.spec.js` | 122 | expected board map has the blocked/fault packages in Queued/Active |

Six e2e tests did not run after these failures; they may hold more column
assertions.

## Alternatives searched

- Keep the cards of the collapsed Merged section mounted but hidden — fails:
  Testing Library and Playwright skip hidden elements, so the Merged lookups
  still fail, and it would be a hack that hides the column, not removes it.
- Keep a `cell:blocked` package counted in Active as well — fails: the issue
  says a Blocked package "is in no other column", and criterion 4 says
  "Active holds no blocked package".
- Make the Merged tile a link (`<a href="#view=board&merged=1">`), not a
  button — would clear the three "no button in main" failures, but the issue
  says the Merged tile "is a button"; and the other six files still fail.
- Edit the nine files by shell to route around the lane hook — forbidden by
  the worker contract §1.

## The ask

G0.6-lane: widen G0.6's `allowedPaths` to the nine test files above, so their
column assertions can be updated (options: a) widen this lane; b) a follow-up
package that updates them, merged with this one; c) make the Merged tile a
link and widen for the remaining six) : recommend a), the change is assertion
updates only, the criterion already calls for them : decide-by next
coordinator cycle : cost-of-waiting G0.6 cannot go [READY]; packages that
depend on it in #509 wait.
