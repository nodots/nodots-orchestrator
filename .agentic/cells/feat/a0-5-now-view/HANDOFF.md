# HANDOFF: A0.5 — the Now view

Package issue: #589. Branch `feat/a0-5-now-view`, base `development`, worker f.

**Complete; the `[READY]: A0.5` PR is opened against `development` with this commit.** Ask A0.5-a was decided on 2026-12-31: the lane gained `plugins/fleet/ui/e2e/board.spec.js`, and attempt 2 made the edit there.

## Done

- `plugins/fleet/ui/src/views/Now.jsx` — the view. It is given the fleets the shell shows (`<Now fleets={[...]} />`) and makes its own reads: `/api/inbox`, `/api/activity?since=<the mark>`, and per fleet what the fleet answers (`src/ui/peers.js:297-298`): a fleet of this machine its packages, sessions, config, blockers and `cycles?limit=1`; a drop fleet its packages, sessions and cycles; a GitHub peer its packages. A read a fleet does not have is not made, and its place is null. Read again every 30 s while the page is visible, when it becomes visible, and when the wizard closes.
- `plugins/fleet/ui/src/components/now/Needs.jsx` — Needs you (n): the items of `ui/src/attention.js`. Its header comment is the contract.
- `plugins/fleet/ui/src/views/index.js` — Now registered last, icon `now` (`components/ViewIcon.jsx`).
- `plugins/fleet/ui/src/App.jsx` — a view with `standalone` gets the fleets shown and no packages or tiles; one with `allFleetsDefault` opens on All fleets when the URL names no fleet it shows (`pickFleet`). The app bar wraps on a narrow page.
- `plugins/fleet/ui/src/components/unblock/UnblockWizard.jsx` — `initialOption`, and `optionText` exported.
- `plugins/fleet/ui/src/api.js` — `getInbox()`, `getActivity(since)`.
- Tests, committed first (fdd8063) and failing then: `ui/test/now.test.jsx` (17 tests), `ui/e2e/now.spec.js` (4 tests) on `plugins/fleet/tests/fixtures/ui-now/setup.sh` (a latched fleet, a parked ask, a red PR, a green PR).
- The view lists of `App.test.jsx:52-55`, `test/nav-rail.test.jsx:86`, `e2e/trust.spec.js:88` and `e2e/nav-rail.spec.js:16` take the seventh view.

- `e2e/board.spec.js` (attempt 2): `VIEWS` at `:51` gains `'Now'` and the title at `:537` says seven. That alone left the test red: its tour of the views now ends on Now, which opens on All fleets (`App.jsx:133`, `pickFleet`), where the shell shows no Dry run or Run cycle button, and `:550-551` assert both enabled. The test now clicks Board after the tour (`:549`), which shows the first open fleet again. No assertion changed.

## Decisions the issue did not spell out

- **A failed read with no earlier answer** is `{ error }` in place of the answer: `attention.js` then lists the fleet as unread, and Needs you shows `<fleet>: not read: <error>`.
- **A failed read with an earlier answer** keeps that answer, and the page says `Not read again: <read>: <error>. Shown as read <time>.` above the Status block. While any read is kept, an empty list reads `Not known whether anything needs you`, never `Nothing needs you`, and the heading gives no `(0)`.
- **The wizard's list** is the fleet's items of the inbox answer at the moment an option is chosen, with the fleet's lock from the newest inbox read. No `GET /unblock` is made. A read made while the wizard is open does not change the list it works on.
- **The latch, and a decision with no option,** have one button, `Open the unblock wizard`.
- **A read-only item** has no button: its options are a list, and it says `Decided on <host>, the machine this fleet runs on.` (a drop fleet's `host`), or without the host for a fleet that has none.
- **The page title** is `(n) Nodots Agent Fleet` while Now is shown and n > 0, and the plain title otherwise and on every other view: other views make no inbox read.
- **With one fleet picked,** Now shows that fleet alone. `#view=now` with no fleet, or with a fleet the list does not show, is All fleets.
- **The shell still reads the packages** on Now, for the header (the drop badge, the wizard's lock). The view does not use them. The server caches a fleet's tracker read for 30 s (`src/ui/model.js:46`), so the two reads are one tracker read.
- **`<n> for you`** in the Status block scrolls to, and focuses, that fleet's first item.
- **390 px:** the app bar's entries wrap (`App.jsx`, the `Toolbar`). On a page wide enough for them it is one row, as before. Without it the page scrolls 10 px sideways at 390 px: `e2e/now.spec.js`'s scroll test was run with the wrap taken out and failed on `390 px, light`, `Received: 10`.

## Evidence

- `npm --prefix plugins/fleet/ui test`: 43 files, 451 tests, all pass.
- `npm --prefix plugins/fleet/ui run lint`: no finding.
- `npm --prefix plugins/fleet/ui run e2e`, attempt 1: 125 pass, 1 fails — `e2e/board.spec.js:537`, the blocker.
- Attempt 2: `npm --prefix plugins/fleet/ui run e2e -- board.spec.js`: with the two-line edit alone, 14 pass, 1 fails (`:537`, `Dry run` not found); with the step back to the Board, 15 pass.
- `bash scripts/test.sh --changed`, attempt 2, on 553d793 plus the `board.spec.js` edit: exit 0, `ALL PASS`, 425 `PASS` lines, no `FAIL` line; eval tests `SKIP  no changed file maps to the eval tests`.

## Check (attempt 1, superseded by the attempt 2 run above)

`bash scripts/test.sh --changed`, once, at ac46530, in the worktree: exit 1, `FAILED`.

- The static stages pass (hook copies, installed copies, syntax, credentials).
- `=== fixture tests ===`: every fleet test passes (the fixture under `plugins/fleet/tests/` selects them all); 424 `PASS` lines in the run, no `FAIL` among them.
- `=== ui ===`: npm ci, lint, unit tests and build pass. `FAIL  ui: e2e (npm --prefix plugins/fleet/ui run e2e, exit 1)`: `1 failed`, `[chromium] › e2e/board.spec.js:537:1 › the nav lists six views, and each renders without error`; `125 passed (24.4s)`.
- `=== eval tests ===`: `SKIP  no changed file maps to the eval tests`.

The red is deterministic and its cause is outside the lane (worker contract §5): not re-run, not pushed as `[READY]`. After that run only whitespace in `e2e/now.spec.js` and the two files of this directory changed; `e2e/now.spec.js` and the lint were run again and pass.

## Next

1. CI green at the PR's head, then the merge decision (the coordinator's).
2. The coordinator: the two wording edits to #589 under `Plan check`.
3. A0.8 (#592) makes Now first; A1.3 puts the buttons on the `ci-red` and `merge` items (`Needs.jsx`, where they are links now).

## To resume cold

- `npm --prefix plugins/fleet/ui ci`, then `npm --prefix plugins/fleet/ui test -- test/now.test.jsx` and `npm --prefix plugins/fleet/ui run e2e -- now.spec.js`.
- This session was refused commands joined with `cd`, and pipes into `grep -v` or `node -e`; `npm --prefix plugins/fleet/ui ...` and `bash scripts/test.sh --changed` from the worktree root ran.

## Plan check

Package issue still matches: no

#589 is not updated by the worker: `gh issue edit 589 --body-file` was refused by `.claude/hooks/require-coordinator.cjs` (a worker does not edit an issue body). The edits are the coordinator's. The divergences:

- #589's acceptance criterion says every existing spec passes "with no edit outside the three view counts". The edits are five view lists (`App.test.jsx`, `test/nav-rail.test.jsx`, `e2e/trust.spec.js`, `e2e/nav-rail.spec.js:16`, `e2e/board.spec.js:51` and `:537`), and one added step in `e2e/board.spec.js:549`: a click on Board before the two cycle-button assertions, because the tour ends on Now on All fleets. No assertion changed, as the scope line says.
- #589's scope line does not name `e2e/nav-rail.spec.js:16`.
- `App.jsx`'s app bar wraps on a narrow page. #589 does not name it; its criterion of no horizontal scroll at 390 px needs it.
