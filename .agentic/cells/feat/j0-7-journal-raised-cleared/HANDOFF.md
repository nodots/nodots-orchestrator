# HANDOFF: J0.7 — the cycle journals when each exception is raised and when it clears

Package issue: #552. Branch: `feat/j0-7-journal-raised-cleared`.

## What is done

- `plugins/fleet/src/cycle.js:337` `exceptionsOf(report, state, packageOf)`: the
  open set, from the report and the state alone. Keys: `alarm:<code>#<issue>` or
  `alarm:<code>` for each alarm whose catalog entry has `queue: true`, except
  `latched`; `parked:<issue>` for each parked session; `latched` when
  `state.latched` is set. Exported for the test.
- `plugins/fleet/src/cycle.js:365` `journalExceptions(...)`: the one helper both
  paths call. A key that is open and not in `state.openExceptions` gets `raised`
  (`key`, `issue`, `package`, `detail`, `cycleId`) and is added with the event's
  time. In a full cycle a key in the map that is not open gets `cleared` and is
  removed. The map changes only after the line is written. A write that throws
  is caught and sets `r.journalError`.
- Called from `early()` (`cycle.js:422`, adds only, saves the state only when
  the map changed) and before the cycle record is written (`cycle.js:904`).
- `plugins/fleet/src/store.js:33`: `openExceptions: {}` in `EMPTY`, documented.
- Tests: `plugins/fleet/tests/journal-raised.test.sh` (new, 67 checks, written
  first: 39 of them failed against the tree before the change), and two checks
  added to `plugins/fleet/tests/store.test.sh`.

## Decisions a reviewer should know

- **A cycle the verify stage latched only adds.** The issue says a full cycle is
  one with no `FLEET_ONLY_ISSUE` where "the stages ran". With `vr.latched` the
  review, rework and merge stages are skipped (`cycle.js` 4c, 4c', 4d), so that
  cycle did not evaluate their alarms and clears nothing. The next cycles are
  latched early returns, and the full cycle after `fleet resume` clears.
- **`locked` is not journaled.** It returns before the lock is held and does
  not go through `early()` (`cycle.js:406`); the state cannot be saved without
  the lock, and the code is not queued in the catalog.
- **`report-post-failed` is not journaled.** It is raised after the cycle
  record is written, so it is in neither the record nor the open set.
- **`package`** is the session's id, else the package id from the issue list
  the cycle already read. An early return has only the sessions.
- **`detail`** is clipped to 1000 characters, under the journal's line limit.
- The `cleared` event reads its `issue` back from the key.

## What ran

- `bash plugins/fleet/tests/journal-raised.test.sh`: 67 checks, 0 failed.
- `store` 15, `cycle` 126, `notify` 106, `decision-policy` 60,
  `launch-latched` 21 checks, 0 failed.
- `bash scripts/test.sh --changed` in the worktree, attempt 1, twice: `FAILED`
  on one check, `journal.test.sh` "50 concurrent appends leave 50 lines", a
  test of the base branch outside the lane. #572 fixed it on `development`,
  and `development` is merged into this branch (`5cc01b1`).
- `bash scripts/test.sh --changed` in the worktree, attempt 2, after the
  merge: its result is in the PR body. CI runs the same command on the PR.

## What is next

- J0.8 follows on `src/cycle.js`: `answered`, `applied`, `failed`,
  `acknowledged`. It can read `state.openExceptions` for the first-seen time.

## Plan check

Package issue still matches: yes
