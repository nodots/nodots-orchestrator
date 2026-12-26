# BLOCKER: G0.4 — gate-u3-fleets counts eleven action routes; the trust action is the twelfth

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** #511; `plugins/fleet/tests/gate-u3-fleets.test.sh:124`
**Owner:** coordinator (owner of epic #509)
**Un-blocks when:** `plugins/fleet/tests/gate-u3-fleets.test.sh` is added to this package's `allowedPaths` (issue #511 and `SCOPE.json`), or the line is changed on `development` by another package, and this branch is redispatched.

## What was needed, and why

#511 requires `POST /api/fleets/:id/actions/trust`. `gate-u3-fleets.test.sh` loads every
non-GET route under `/api/fleets/:id/` (`:119-123`) and asserts there are exactly 11
(`:124`). With the new route there are 12:

```
FAIL  the server has eleven action routes: dry-run, cycle, resume, close-check, close, reopen, launch, stop, config save, unblock preview, unblock apply
      expected [11], got [12]
```

The rest of that gate passes, including the peer 403 for the new route, which
`guardRoutes` (`src/ui/peers.js:317`) gives every action. The fix is one line: `11` → `12`
and the trust action added to the message. The file is outside `allowedPaths`.

Everything else is done on this branch and passes locally:

- `src/trust.js`: `acceptTrust(key)` — re-reads the file, refuses (code `ETRUSTFILE`) a file it
  cannot read or parse, writes `<file>.bak-<timestamp>`, then a temp file in the same directory
  with the file's mode, renamed over it; writes through a symlink.
- `src/ui/routes/trust.js`: `GET /api/fleets/:id/trust` and `POST /api/fleets/:id/actions/trust`.
- `tests/ui-trust.test.sh` (41 checks, 0 failed; 30 failed before the change) and fixtures in
  `tests/fixtures/ui-trust/`.
- Also passing: `ui-actions` (46), `ui-server` (105), `doctor-allow-rules` (26), `ui-drop` (95),
  `cycle` (126), `gate-u2-actions` (68), `ui-peers` (96). Not yet run: the full
  `bash scripts/test.sh`.

## Alternatives searched

- Serve the write as a GET, so the gate does not count it — a GET with a side effect skips the
  CSRF check (`src/ui/server.js:232`); unsafe, and contrary to the issue.
- Put the action at a path outside `/api/fleets/:id/` — the issue fixes the path, and the gate
  exists to prove every per-fleet action is refused for a peer; hiding a route from it defeats it.
- Merge the trust action into an existing action route — the issue fixes the route and body; it
  would also change another route's contract outside the lane.
- Edit the gate by a shell write — forbidden by the worker contract §1.

## The ask

G0.4-1: May this package change `plugins/fleet/tests/gate-u3-fleets.test.sh:124` from 11 to 12
action routes (naming "trust")? Options: (a) add the file to #511's `allowedPaths` and redispatch;
(b) a coordinator commit on this branch or on `development` making the one-line change. :
recommend (a) : decide-by next coordinator cycle : cost-of-waiting G0.4's PR cannot pass CI, and
the UI half of trust (Trust view) waits on these routes.
