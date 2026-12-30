# HANDOFF: A0.6 — the status of each fleet in a few plain lines

Package issue: #590. Branch `feat/a0-6-status-lines`, base `development`.

## Done

- `plugins/fleet/ui/src/status.js`: `statusOf({ fleet, packages, sessions, attention, lastCycle, now })`
  -> `{ state, headline, title, lines, forYou }`. Pure; the header comment is the rule table.
  `state`, `title` and `forYou` are more than the issue's `{ headline, lines }`: the component
  orders the fleets by them.
- `plugins/fleet/ui/src/components/now/Status.jsx`: `<Status entries={[{ fleet, status }]} onNeedsYou={fn} />`.
- `plugins/fleet/ui/test/status.test.js` (27 tests), `plugins/fleet/ui/test/now-status.test.jsx` (9 tests),
  `plugins/fleet/ui/test/fixtures/status/program-j.json`.
- The tests were committed first (945e3a5) and failed on the missing module.

## Decisions taken inside the lane

- **A decision** in `Stuck on <n> decision(s)` is an A0.2 item at level `warning`
  (`decide`, `blocker-unread`, `ci-red`, `stalled`; `ui/src/attention.js:70-78`): a package that
  cannot go on without the operator. `merge` and `checks-unknown` (level `info`) are not.
- **Idle.** A fleet with a launchable package and nothing else going on reads
  `Idle: <n> package(s) launch(es) at the next cycle`, never `Idle: nothing can launch`. See Plan check.
- **A peer** (`sessions: null`): its open `cell:active` packages are its workers; the line is `P1 runs`,
  with no attempt and no time.
- **A failed read** gives the progress (when the rows were read) and `Not known whether anything is for you`.
  No other line: each rests on the failed read.
- **The link to Needs you** is a callback, `onNeedsYou(fleetId)`, not an `href`: the shell keeps its
  state in the URL hash (`ui/src/urlState.js`), so a `#needs-you` link would overwrite it.
- **A row's alarm** that A0.2 lists no item for (an acknowledged one) is a `stuck` line,
  `<id> has an open alarm: <detail>`; with no detail, the meaning in `ui/src/alarm-codes.js`; with
  neither, `<id> has an open alarm this page has no description for (<code>)`.
- **The fixture's ask** is written from the worker's comment on PR #583 at 2026-12-30 18:54Z. The
  BLOCKER.md of that moment is not in the tracker; the fixture's `about` says so.

## Next (not this package)

- `Status.jsx` is not mounted: `ui/src/views/Now.jsx` is another package's. That view calls
  `statusOf` once per fleet with the reads it already has, plus the newest cycle record
  (`GET /api/fleets/:id/cycles?limit=1`, `cycles[0]` or null), and passes `onNeedsYou`.
- No browser-driven test here: the component is on no page until `Now.jsx` mounts it, and
  `ui/e2e/gate-av0.spec.js` is in `forbiddenPaths`. The gate covers it in the browser.

## To resume cold

- Targeted tests: `npm --prefix plugins/fleet/ui test -- test/status.test.js test/now-status.test.jsx`
  (after `npm --prefix plugins/fleet/ui ci`).
- The check: `bash scripts/test.sh --changed`, from the worktree root.

## Plan check

Package issue still matches: no

#590 is NOT updated: this session was refused both the edit of the issue body and a comment on the
issue (each needs an approval the session cannot get). The coordinator makes the edit, or rejects
the divergence. The one divergence:

- The issue's headline list ends with `Idle: nothing can launch`. Built: that, or
  `Idle: <n> package(s) launch(es) at the next cycle` when a package is launchable and nothing else
  is going on. The lines under it say `<id> launches at the next cycle`, so the written headline
  would contradict them. The edit to #590: add that variant to the last entry of the headline list.
- To reject it: one branch in `plugins/fleet/ui/src/status.js` (the `launching.length` headline) and
  one assertion in `plugins/fleet/ui/test/status.test.js` ("Idle" headline test).

The PR body carries the same note.
