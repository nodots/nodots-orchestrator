# HANDOFF: J0.11 — the board keeps the trust fix, and a snapshot fleet has no Unblock button (#579)

## Done

- `plugins/fleet/ui/src/views/Board.jsx:74-102` `blockedDecision`: the order is now a parked `BLOCKER.md` ask, then an open `launch-trust` alarm (`trust`), then an alarm item of the unblock list (`ask`), then another launch alarm, a fault, none. The comment above it states the order.
- `plugins/fleet/ui/src/App.jsx:328-333`: the header's `UnblockButton` is not rendered when `fleet.drop` is set. `UnblockButton.jsx` is not edited; a drop fleet's Blocked cards still get Decide from `Board.jsx` `FixLink`, which opens the wizard as a read-only guide.
- Tests, committed first (5bde754) and failing there, 3 of them:
  - `src/views/Board.test.jsx`: a package with a `launch-trust` alarm and its `alarm:launch-trust#15` item gives `trust` (it gave `ask`); the card links to the Trust page and has no Decide; a `BLOCKER.md` ask with a `launch-trust` alarm still gives `ask`; with no trust alarm an alarm item is still `ask`.
  - `src/App.test.jsx`: a drop fleet whose list has an item has no Unblock entry in the header; a local fleet with the same list has `Unblock (1 blocked)`.
- `src/unblock.js`, the server routes and `ui/e2e/**` are not edited.

## Evidence

- Before the change: `npm --prefix plugins/fleet/ui run test -- src/views/Board.test.jsx src/App.test.jsx` gave `3 failed | 34 passed (37)`.
- After it, the same two files with `test/blocked-card.test.jsx`, `test/unblock-wizard.test.jsx`, `test/drop.test.jsx` and `test/board-columns.test.jsx`: `Test Files 6 passed (6)`, `Tests 93 passed (93)`.
- `bash scripts/test.sh --changed` in the worktree, with the change: the UI stage ran (`PASS  ui: ci`, `browsers`, `lint`, `test`, `build`, `e2e`, which holds `e2e/gate-gv0.spec.js` and `e2e/drop.spec.js`, neither edited) and the run ended `ALL PASS`, exit 0. CI runs the same on the PR; the green run at the head is the evidence.

## One behavior to know

With no unblock item, a package holding two launch alarms, another one listed before `launch-trust`, gave `alarm` (the first launch alarm) and now gives `trust`. The issue's order puts an open `launch-trust` alarm second, so this follows it.

## Next

- Nothing in this package. The issue names a separate defect: `scripts/select-tests.sh` does not select the UI stage for `plugins/fleet/src/unblock.js`. It is outside this lane.

## To resume cold

- `npm --prefix plugins/fleet/ui ci`, then `npm --prefix plugins/fleet/ui run test -- <files>`. `vitest` run from the repo root does not load the UI's config and fails with `window is not defined`.
- Run the check as `bash scripts/test.sh --changed` alone, from the worktree root: a compound command or a redirect is refused in a worker session.

## Plan check

Package issue still matches: yes
