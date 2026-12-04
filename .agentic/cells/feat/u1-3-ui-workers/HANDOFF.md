# HANDOFF: U1.3 — Workers view (#277)

## Done

- `plugins/fleet/src/ui/routes/worker-detail.js`: `GET /api/fleets/:id/workers/:worker` returns
  `{ fleet, worker, mode, sessionTimeoutMinutes, maxBudgetUsd, session, log, worktree }`.
  - The worker id must be a key of the config's `workers` (`hasOwnProperty`), else 404. It is the
    only request input. The log and worktree paths come from the session record in `state.json`.
  - The session is the worker's live or parked one, else the newest by `startedAt`.
  - The log is the last 200 lines, read from the end in 64 KB chunks, at most 1 MB.
    `truncated` marks a cut. An absent file is `exists: false, lines: null`.
  - The worktree carries the branch, `git status --porcelain` lines and the last commit. git runs
    with `core.fsmonitor=false`. An absent worktree is `exists: false`, and a git failure goes
    into `errors[]`.
  - An external worker has `session`, `log` and `worktree` null.
- `plugins/fleet/ui/src/views/Workers.jsx`: one card per configured worker. Each card has a state
  of running, parked, assigned or idle (`workerState`). It shows the package, the attempt and tier,
  the wall clock against `sessionTimeoutMinutes` (marked `(over)` past it), and the dispatch history
  from `/sessions`. Spend shows only if the session record carries `costUsd`. An external card shows
  its open packages' branch and PR, and says fleet cannot see its session. "Show log and worktree"
  opens the detail panel.
- Tests:
  - `plugins/fleet/tests/ui-worker-detail.test.sh`: the route, including the 404s, the query paths
    it ignores, the tail over several chunks and past the cap, and that it is read-only.
  - `plugins/fleet/ui/test/workers.test.jsx`: Vitest.
  - `plugins/fleet/ui/e2e/workers.spec.js`: Playwright on the U0.3 fixture.
- Test-first: commit 21b9250 adds the tests and 0632504 the code. Before the code, the route test
  failed 19 of its 30 checks. That pre-change suite run was stopped at the tool's time limit before
  the UI steps printed, so there is no recorded pre-change red for Vitest or E2E. Before the code,
  `Workers.jsx` was a placeholder that exported no `workerState` or `elapsedText`.

## Open points for the coordinator

- **External worker PR in the E2E.** The fixture gives jack's package P1.6 (`feat/p1-6`) no PR, so
  the E2E observes only `branch feat/p1-6` and `no PR`. A rendered PR link on an external card is
  proved by Vitest (`workers.test.jsx`, P1.6 with acme/api#160). The fixture
  (`plugins/fleet/tests/fixtures/ui/`) is outside this lane. If the criterion needs a linked PR in
  the E2E, a fixture PR for `feat/p1-6` is a change to U0.3's fixture.
- **Budget field name.** No session record carries spend today (`launch.js` passes only
  `--max-budget-usd`). The view reads `session.costUsd` (USD, a number). Whoever starts recording
  spend should use that name, or change the view to match.

## Review (implement+review)

A review agent ran the three REVIEW.md passes. Its findings:

- Important, fixed in 0e5832e: the tail was quadratic and had no size cap.
- Important, open: the external worker's PR in the E2E (see above).
- Nits, fixed: the short read is now refused, git runs with fsmonitor off, the multi-chunk and cap
  paths are covered, and the E2E checks the raw line breaks.
- Nits, not fixed:
  - EACCES on a log is a 500.
  - `new Store()` may create the state directories.
  - The details are fetched once at mount and not refreshed.
  - The detail panel has no close button.

## Next

Merge, after the coordinator reads the stamp and the open points.

## Plan check

Package issue still matches: yes
