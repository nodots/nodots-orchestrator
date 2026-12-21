# HANDOFF: T0.1 — relay hangup (#461)

## Done

- `plugins/fleet/tests/relay-hangup.test.sh` (new): cases K (kill-server), W (kill-window), I (kill-server, child ignores SIGHUP and SIGTERM), S (SIGTERM, child ignores SIGTERM), D (Ctrl-D in a pty). On `development`, 12 of 33 checks failed (K, W, I, S, and D's "line typed after Ctrl-D is sent").
- `plugins/fleet/bin/fleet-worker-tty.js`:
  - builds `process.stderr` at startup (the cause of shape (1); see below);
  - `error` handlers on stdout and stderr; `print` and `logError` never throw; EIO under a TTY is a hangup;
  - TTY stdin `end` or `error` is a hangup, handled as SIGHUP;
  - SIGTERM or SIGHUP: forwarded, then after `FLEET_RELAY_KILL_GRACE_MS` (default 5000) SIGKILL to claude and `finish(128 + signal)`;
  - Ctrl-D under a TTY reopens readline, so later typed lines are still sent;
  - an `error` listener on the readline interface. CI on Linux (Node 20) showed K, W and I with no exit file and, in I, the child left alive: the relay died. Likely cause, not yet confirmed by a stack: readline re-emits its input's EIO on the interface, and the interface had no listener. The tmux cases now run the relay with `--report-uncaught-exception`, and a missing exit code prints the relay log and any uncaught stack.

## Cause of shape (1)

After a pane is killed, the relay's TTY stdin reads EOF and Node destroys it. `net.Socket._destroy` (node:net:820) reads `process.stderr`, which the relay had never touched, so Node constructs it: `tty.WriteStream(2)` → `TTYWrap::New` → `uv_tty_init` → `open("/dev/ttysNNN")`. On macOS, that open of a pty with no master blocks. The main thread sat in `__open` (from `sample`), with the child `<defunct>` and no exit file, until another signal interrupted the open.

## Next

Nothing in this package beyond review. #462 and #467 depend on it.

## Plan check

Package issue still matches: yes
