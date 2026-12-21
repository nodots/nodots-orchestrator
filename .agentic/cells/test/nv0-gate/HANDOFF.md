# HANDOFF: NV0 gate (#451)

## Done

- `plugins/fleet/tests/gate-nv0.test.sh`: the NV0 gate, end to end through
  `fleet cycle --apply` with `workerTerminal: "tmux"` on a private socket, a full
  `notify` block (desktop, uiUrl, fleetId, ntfy with tokenEnv) and two ready
  packages, T1.1 (#11) and T1.2 (#12). It covers each acceptance criterion:
  - D: a dry run sends no notice, writes no `notified.json`, and makes no tmux
    server on the test socket (no has-session, new-session or new-window call).
  - L: one applied cycle launches both in windows named for them; `fleet attach
    <id> --print` gives each target, and that pane's pid is the record's. A
    `send-keys` reply while T1.1's turn holds is echoed in the log, and the log
    has one `result` (N-D7 c). The worker exits 0, its window goes, and the next
    reap records `exit 0 with no PR and no BLOCKER.md`.
  - S: `fleet stop 12 --apply` ends relay and stub, `groupAlive` is false, the
    window is gone, and reap records `stopped 143`.
  - P: T1.1's escalated relaunch (stub `blocker:human-decision`) writes
    BLOCKER.md. The next cycle parks it: one POST with Click ending
    `#view=board&fleet=nv0`, and one notifier call. Two more parked cycles send
    nothing.
  - T: the fourth idle cycle latches (exit 78) and sends one latched notice. No
    `alarm:latched` notice is sent. After `fleet resume` and a new latch, one
    more is sent.
  - F: at that second latch, ntfy answers 500. The cycle raises `notice-failed`,
    and its exit code and outcome match the first latch's. The next cycle
    resends the ntfy notice only.
  - K: the token is absent from the recorded argv of curl, the notifier and
    tmux (which carries the relay's and claude's argv) and the stub. It is also
    absent from every worker environment and from every file under stateDir or
    the worktrees.
- `plugins/fleet/tests/fixtures/nv0/tmux-recorder.sh` records every tmux argv
  as `TMUX_BIN` and runs the real tmux.
- A local run printed `--- 103 checks, 0 failed`. The test takes about 40 s,
  most of it T1.1's 8 s hold, run twice.

## Gate pattern

This is a gate over merged packages (#446 to #450). No product code changed,
so there is no failing-before state to show. Each assertion is an exact count
or value, so a regression in any seam fails it.

## Observation (not verified, outside this lane)

`exec.spawnTmux` (`plugins/fleet/src/exec.js:79`) passes the launcher's whole
environment to the tmux client, and with it the ntfy token variable. When that
call starts the server, the variable probably lands in the server's global
environment, and from there in the relay's own environment. The worker's
environment comes from the env file and is clean (proved above). A probe with
`tmux show-environment -g` was refused in this session, so this is unverified.
It is a candidate follow-up, not a gate failure: the criterion names worker
environments.

## Next

CI runs `bash scripts/test.sh` (Standards checks workflow). Once the checks at
the head pass, stamp VERIFIED.

## Plan check

Package issue still matches: yes
