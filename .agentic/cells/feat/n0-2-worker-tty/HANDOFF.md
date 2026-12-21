# HANDOFF: N0.2 — `fleet-worker-tty` relay and the stream-json stub (nodots/nodots-orchestrator#447)

Branch `feat/n0-2-worker-tty`. Attempt 2: attempt 1 stopped with BLOCKER.md
(the session cannot run `claude`). The coordinator recorded the real CLI's
output in 4807289 and removed the blocker in bf70ae0.

## Done

- Real-CLI fixture: `plugins/fleet/tests/fixtures/worker-tty/real-2.1.353*.ndjson`
  (4807289, recorded by the coordinator). N-D7: (b) holds and (e) is false, so
  no stop. The answers are in the PR body.
- `plugins/fleet/bin/fleet-worker-tty.js`: the relay as N-D3 describes it.
  - Bad argv: exit 64 and a usage line. Nothing is read, deleted or started.
  - A missing env file, prompt file or `--cwd`: the error goes to the log and
    the exit file holds 66.
  - A spawn failure: the exit file holds 127.
  - Readable lines: assistant text as is, `[tool] <name> <input>`,
    `[tool result] …`, `[turn ended] <subtype>, $<cost>`, `[session] …`.
    Other event types go only to the log.
  - stdin is closed on the first `result` after the last write. A typed line
    after that prints `[closed] …` and is not sent.
- `plugins/fleet/tests/stubs/claude-stream.js`: the stub.
  - It writes init, assistant, user and result events, using only the keys in
    the fixture.
  - A mid-turn message joins the running turn (N-D7 c). At EOF it answers a
    queued message, then exits (b).
  - Recording: `<dir>/<key>.json` holds `{argv, env, cwd, pid, mode,
    messages}`. `<key>.stdout` is a copy of its stdout. `<key>.signal` is
    written for sigterm-record.
- `plugins/fleet/tests/worker-tty.test.sh`: 55 checks, failing first (af6623c:
  48 of 54 failed). It covers the fixture shapes (S) and every acceptance
  criterion (A to F), plus blocker (G), raw lines (H) and a pty run (T).

## Notes for N0.3

- Neither new file has the executable bit: this session refused both
  `chmod` and `git update-index --chmod`. N-D5 runs the relay as
  `<node> <plugin>/bin/fleet-worker-tty.js`, so the bit is not needed.
- On macOS, libc sets `__CF_USER_TEXT_ENCODING` on every process that does not
  have it. A claude started from an env file without it gets one extra
  variable. The test sets it in the env file.
- Section T needs python3 (`pty`). With `CI` set and no python3, it fails, the
  same way N-D6 treats tmux.
- `HANDOFF.md` at the repo root belongs to UW.2 (#439), not to this package. It
  was left untouched.

## Next

- Wait for the Standards checks on the PR head, then stamp VERIFIED against
  that run.

## Plan check

Package issue still matches: yes
