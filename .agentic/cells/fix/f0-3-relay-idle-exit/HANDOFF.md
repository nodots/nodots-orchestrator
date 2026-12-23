# HANDOFF: F0.3 — the relay ends a tmux worker idle after its last turn

## Done

- `plugins/fleet/bin/fleet-worker-tty.js`: after claude's stdin closes on a result, a
  `FLEET_RELAY_IDLE_EXIT_MS` (default 60000; not a number exits 64) wait, restarted by each
  stdout chunk (`armIdle` in the `data` handler). On expiry: logs
  `claude idle <n> ms after its last event; ending it`, SIGTERM, SIGKILL after
  `FLEET_RELAY_KILL_GRACE_MS`. Exit file 0 when the last event was a result with
  `subtype: "success"` and `is_error: false`, else 1 (`idleExitCode`). A signal to the relay
  cancels an idle end in progress and keeps the 128 + signal rule. Each result's time goes
  to `<exit>.result` (tmp + rename). Header comment updated.
- `plugins/fleet/bin/fleet.js` `status`: `last result <time>`; `--json` carries
  `lastResultAt` only on sessions that have a `<exit>.result`.
- `plugins/fleet/README.md`: the tmux worker exit paragraph.
- Tests: `tests/relay-idle-exit.test.sh` (cases A, B, G, X, T, M, U relay-level; C through
  `fleet cycle --apply` with tmux), fixture child `tests/fixtures/relay-idle-exit/child.js`,
  stub mode `linger-blocker:<kind>` in `tests/stubs/claude-stream.js`.

## Evidence

- Red, pre-change tree (`bash scripts/test.sh --changed`, run with the test written and the relay unchanged):
  `FAIL plugins/fleet/tests/relay-idle-exit.test.sh --- 46 checks, 28 failed` (A, B, G, T, M, U
  failed; X passed, as it should). C failed then on a test bug (notify config), since fixed.
- Green, with the fix: `PASS plugins/fleet/tests/relay-idle-exit.test.sh --- 44 checks, 0 failed`;
  relay-hangup, launch-tmux, attach, stop, worker-tty pass. `ui-read-api` failed once because
  `lastResultAt: null` was added to every session; fixed by carrying it only when present.

## Notes for the next session

- The regression fixture uses the recorded CLI event shapes, not the 2026-12-23 worker log:
  that log lives outside the worktree and reading it was denied in this session.
- The UI sessions route (`src/ui`, outside this lane) mirrors `fleet status --json`
  separately; it does not show `lastResultAt`. A follow-up package could add it there.

## Plan check

Package issue still matches: yes
