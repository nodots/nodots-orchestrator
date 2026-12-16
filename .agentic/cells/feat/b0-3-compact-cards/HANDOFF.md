# HANDOFF: B0.3 — Compact Board cards (#394)

## Done

- `plugins/fleet/ui/src/views/Board.jsx` `PackageCard`, which is now compact:
  - Line 1 (`data-line="head"`) has the id, `#issue` and every chip (blocked, label, fault, fleet). It wraps.
  - The title is clamped to two lines, with the full title in `title`.
  - `worker · attempt · tier` is one line (`data-line="run"`).
  - The PR and the stamp share one line (`data-line="pr"`). The PR is ellipsized before the stamp, so `(current)` and `(stale)` stay readable. The full text is in `title`.
  - "waits on" is one ellipsized line, with a `details` toggle (`aria-expanded`, `aria-controls`). Expanded, it lists one entry per line. `waitsOn` is unchanged.
- `CardContent` padding went from 2 to 1 and the `Column` `Stack` spacing from 1 to 0.75. `DispatchButton` is unchanged.
- Tests:
  - New unit tests in `Board.test.jsx` cover the line layout and the details toggle. Existing assertions on the worker and attempt text were updated to the joined line.
  - New E2E tests in `e2e/board.spec.js`:
    - At 1920×1080, every card is at most 200 px without its Dispatch box. Before the change the tallest was 252 px.
    - No stamp is clipped on the PR line.
    - The details toggle expands on fixture P1.5.

## Red-first evidence

- The first `bash scripts/test.sh` run on the pre-change Board failed: 5 unit tests, and 2 E2E tests (the tallest card was 252 px).
- The review fix has its own red run: with the PR line restored to its pre-fix form, the E2E test failed with "P1.8 stamp is clipped".

## Review

A reviewer subagent reviewed the change under REVIEW.md:

- **Fixed: one Important finding.** The ellipsized PR line cut off the stamp's state.
- **Also fixed: two nits.** The waits-on line now has a `title`, and the title clamp wraps long tokens (`overflowWrap`).
- **Left as is:**
  - The toggle's accessible name stays `details`, as the issue specifies.
  - The fixture has no long waits-on data, so the E2E test checks height only on short data.

## Next

The PR's `VERIFIED:` stamp must name the current head sha. Re-stamp after any push.

## Plan check

Package issue still matches: yes
