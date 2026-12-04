# HANDOFF: U2.2 `fleet stop`, the `stopped` reap outcome, the Stop action (#283)

## Done
- `plugins/fleet/tests/stop.test.sh`: committed alone first (5505be5). Against the pre-change tree it failed 37 of 63 checks: reap said `vanished`/`timeout`, `fleet stop` was a usage error (64), and the route was a 404.
- `plugins/fleet/src/stop.js`, plus `stop <issue> [--apply] [--reason <text>]` in `bin/fleet.js`. It takes the cycle lock (`store.lock`); if a cycle holds it, it exits 79 and signals nothing. A session that is not live (the same test reap uses) is "not running", exit 0. With `--apply` it:
  1. removes `agent-ready` (a failure here exits 1 and signals nothing);
  2. records `stopRequested: { at, reason }` and saves, still under the lock;
  3. unlocks, comments `Stopped by the coordinator: <reason>`, sends SIGTERM to the process group, and sends SIGKILL after `killGraceSeconds` if any process in the group is still alive.

  Signals go to `-pgid` only. The pid on its own is never signalled.
- `plugins/fleet/src/reap.js`: a session with `stopRequested` is classified `stopped`, with `next: 'relaunch'` and reason `stopped`. That check comes after the PR and BLOCKER.md rows and before the vanished, timeout and exit rows.
  - The cycle's relaunch path adds no dispatch, so a stop does not count toward `maxEscalations`.
  - The existing `agent-ready` hold (`cycle.js:429`) keeps the package until the label is back.
  - A stopped session stays live while any process of its group lives, so a cycle during the grace period does not reap it or free its slot.
- `plugins/fleet/src/ui/routes/stop.js`: `POST /api/fleets/:id/actions/stop` with body `{ issue, reason }`. It goes through `actions.js` `runExclusive`/`runFleet`. A bad body is a 400 and runs nothing.
- `plugins/fleet/ui/src/views/Workers.jsx`:
  - A live session has a Stop button. It opens a dialog that asks for a reason, posts the stop, shows the result on the card and reloads.
  - The card shows the `stopped` state once the process is gone. A stop that failed leaves the session `running` with its Stop button.
- Tests: `stop.test.sh` (65 checks: reap cases, lock 79, dry run, SIGTERM then SIGKILL on a stub that ignores SIGTERM, the reap, the hold, release on re-label, and the route), `ui/test/stop.test.jsx` (7 tests) and `ui/e2e/stop.spec.js`. The E2E sets up its own copy of the U0.3 fixture with a detached `sleep` as worker a, because `e2e/server.js` is worker a's own process and stopping it would kill the server.
- Review pass (implement+review), fixed in the last commit:
  - Important: the pid-only fallback could signal a reused pid.
  - A cycle during the grace period reaped a worker that was still running.
  - A failed save after the label removal went unreported.
  - The card showed `stopped` after a failed stop.

## Not done, and why
- The UI unit tests and the E2E were written in the same commit as the view, not ahead of it. I could not show them failing against the old view: `git checkout` of the old file was denied in this session. The old view has no Stop button, so every Stop test should fail there, but no run shows it.
- Review nit, not fixed: `fleet reap --apply` and `fleet resume` (`bin/fleet.js`) save `state.json` without the cycle lock, so one of them running beside a stop could drop `stopRequested`. This predates this package. The fix is to lock those two commands. It is a follow-up candidate.

## Next
- U2.3/U2.4 add further actions as `routes/*.js` through `require('../actions')`, the same way `routes/stop.js` does.

## Plan check

Package issue still matches: yes
