# HANDOFF: G0.9 — Card readability (#518)

## Done

- `plugins/fleet/ui/src/time.js` (new): `relativeTime(at, now)` ("just now" under a minute, then `N min ago`, `N h ago`, `N d ago`, rounded down; a time ahead of the clock is "just now") and `localTime(at, { locale, timeZone })` (`Intl.DateTimeFormat`, `dateStyle: 'medium'`, `timeStyle: 'short'`; the runtime's locale and zone by default). Both return `null` for a time that does not parse.
- `plugins/fleet/ui/src/views/Board.jsx`, `PackageCard`:
  - Line 1 is the title (`data-line="title"`, `subtitle2`, clamped to two lines). Line 2 (`data-line="head"`) is the id and `#issue` in `caption` size, then the chips.
  - The worker line (`data-line="run"`) is there only with a worker or a dispatch record (`runText`). A package with no worker and a dispatch shows the attempt alone, without "no worker". With no worker, a sessions read that is loading, failed or on a peer's machine shows no line.
  - The PR line (`data-line="pr"`) is there only with a PR; the stamp goes with it. A PR with no stamp still says `no stamp`.
  - Last activity (`data-line="activity"`, `LastActivity`): `<text> · <relative time>`, the relative time in a `<time dateTime={at}>` whose `title` is the local date and time; the line's `title` is `<text> · <local time>`. The text is ellipsized first. `null` or absent shows nothing. A time that does not parse shows the text alone.
  - `useClock`: one `setInterval` for the Board, each minute, passed down as `now`.
- Tests:
  - `plugins/fleet/ui/test/time.test.js` (new, written first, 7 tests): 30 s, 5 min, 3 h, 2 d, boundaries, a skewed clock, unparseable input, local text in fixed locales and zones.
  - `plugins/fleet/ui/src/views/Board.test.jsx`: card-layout assertions updated (title first, no "no worker" / "no PR" / "no stamp" lines), plus seven G0.9 tests (line order, hidden lines, last activity, null, unparseable time, the minute update and its one interval).
  - `plugins/fleet/ui/e2e/board.spec.js`: card-layout assertions updated; new `G0.9: last activity` test with the page clock at 2026-11-28T08:59:30Z, locale `en-GB`, zone `Asia/Tokyo`: P1.2 shows `labeled cell:active · 59 min ago`, `title` `28 Nov 2026, 17:00`, then `1 h ago` after a minute.

The Board tests failed against the pre-change `Board.jsx` (8 red: line order, the three empty-fact lines, no activity line) and pass after.

## Decisions a reviewer may want to see

- "No dispatch" is read as "no dispatch record known here". A card with no worker shows no worker line while the sessions read is loading, failed, or on a peer's machine.
- `no stamp` stays on a card that has a PR: a PR with no stamp is a fact, not an empty line.
- The local time is the `title` of the `<time>` element; the line's own `title` also carries the activity text, because the text can be ellipsized.

## Next

Nothing in this package. No file outside the lane was needed.

## To resume cold

- `npm --prefix plugins/fleet/ui ci`, then `npm --prefix plugins/fleet/ui test -- src/views/Board.test.jsx test/time.test.js` and `npm --prefix plugins/fleet/ui run e2e -- e2e/board.spec.js`.
- The full check is `bash scripts/test.sh --changed` from the worktree root.

## Plan check

Package issue still matches: yes
