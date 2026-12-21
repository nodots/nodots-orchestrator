# HANDOFF: T0.1 — relay hangup (#461)

## Done

- `plugins/fleet/tests/relay-hangup.test.sh` (new): cases K (kill-server), W (kill-window), I (kill-server, child ignores SIGHUP and SIGTERM), S (SIGTERM, child ignores SIGTERM), D (Ctrl-D in a pty). On `development`, 12 of 33 checks failed (K, W, I, S, and D's "line typed after Ctrl-D is sent").
- `plugins/fleet/bin/fleet-worker-tty.js`:
  - builds `process.stderr` at startup (the cause of shape (1); see below);
  - `error` handlers on stdout and stderr; `print` and `logError` never throw; EIO under a TTY is a hangup;
  - TTY stdin `end` or `error` is a hangup, handled as SIGHUP;
  - SIGTERM or SIGHUP: forwarded, then after `FLEET_RELAY_KILL_GRACE_MS` (default 5000) SIGKILL to claude and `finish(128 + signal)`;
  - Ctrl-D under a TTY reopens readline, so later typed lines are still sent.

## Cause of shape (1)

After a pane is killed, the relay's TTY stdin reads EOF and Node destroys it. `net.Socket._destroy` (node:net:820) reads `process.stderr`, which the relay had never touched, so Node constructs it: `tty.WriteStream(2)` → `TTYWrap::New` → `uv_tty_init` → `open("/dev/ttysNNN")`. On macOS, that open of a pty with no master blocks. The main thread sat in `__open` (from `sample`), with the child `<defunct>` and no exit file, until another signal interrupted the open.

## Next

Nothing in this package beyond review. #462 and #467 depend on it.

## Plan check

Package issue still matches: yes
