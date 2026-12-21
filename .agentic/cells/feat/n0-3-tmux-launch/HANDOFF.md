# HANDOFF: N0.3 — `workerTerminal: "tmux"` (nodots/nodots-orchestrator#448)

Branch `feat/n0-3-tmux-launch`.

## Done

- **Test first.** `plugins/fleet/tests/launch-tmux.test.sh` was committed in 094912b. Then 29 of its 50 checks failed against the tree without the change. It now has 55 checks, and all pass locally on macOS with tmux 3.x.
- **`config.js`.**
  - `workerTerminal: 'detached' | 'tmux'`, default `detached`. Any other value is refused.
  - `bins.tmux` comes from `TMUX_BIN`, then `bins.tmux`, then `tmux`. It is set only for `tmux`, so a detached config needs no tmux.
  - `loadConfig` runs `<tmux> -V` and fails, naming the binary, when it does not run.
- **`exec.js`.** `spawnTmux({ tmux, socket, session, window, argv }) -> { pid, target, socket }`, as N-D5:
  - every call is `-f /dev/null -L <socket>`;
  - `has-session -t =<session>`, then `new-window -d -t =<session>:` or `new-session -d -s`, each with `-P -F '#{pane_pid} #{session_name}:#{window_index}' -- argv…`;
  - no `-c` and no `-e`. `TMUX` and `TMUX_PANE` are dropped from tmux's own environment;
  - it throws when tmux fails, or prints something else. `tmuxName` sanitizes names to `[A-Za-z0-9._-]`.
- **`launch.js`.**
  - `buildArgs(cfg, { …, terminal })`: for `tmux`, the argv is `-p --input-format stream-json --output-format stream-json --verbose` with no prompt. `terminal` is an option and is not read from cfg, because `claim.js:126` calls `buildArgs` and then `spawnDetached`. Without the option it is the detached argv, so `fleet claim` is unchanged.
  - `workerEnv(req, cfg)` deletes the variable named by `notify.ntfy.tokenEnv`.
  - `launch()` with tmux writes `<stateDir>/logs/<issue>-<attempt>.prompt` and `.env.json`, both 0600 and created with `wx` after removing any stale file. It runs the relay argv from the issue. The socket is `FLEET_TMUX_SOCKET` or `fleet`, and the session is `tmuxSession(stateDir)`. It records `terminal: { kind: 'tmux', socket, target }`, and detached launches record `{ kind: 'detached' }`.
  - When `spawnTmux` throws, launch returns `{ ok:false, stage:'tmux' }`, so the cycle raises the alarm `launch-tmux`. The error is appended to the log. The record stays `launching` with no pid, the same state as a crash between persist and spawn.
- **`snapshot.js`.** `terminal` is added to `REMOVED`.
- **`fleet.config.example.json`.** It sets `"workerTerminal": "detached"`.
- `stop.js`, `reap.js`, `claim.js` and `review.js` are unchanged. Stop and reap work on the pane pid: the test stops a tmux worker with `fleet stop --apply` and reaps exit 143 from the exit file.

## Local runs (targeted)

launch-tmux 55/0, ui-launch 43/0, standards-launch 77/0, stop 68/0, reap 29/0, cycle 126/0, export 70/0, config 39/0, claim 112/0, claim-resume 99/0, worker-tty 55/0. The full suite runs in CI.

## Open points for later packages

- **`fleet doctor`** (`bin/fleet.js:438`, N0.4) runs every bin with `--version`. tmux takes `-V`, so with `workerTerminal: "tmux"` doctor reports tmux as failing. N0.4 owns `fleet.js`.
- **`fleet claim`** (`claim.js:112`) calls `workerEnv` without cfg. A claimed worker therefore still inherits the ntfy token variable, and it always runs detached. `claim.js` is frozen for this program.
- **CI tmux (N-D6).** The test prints `SKIP` without tmux, and fails when `CI` is set. The Standards workflow installs no tmux, so a missing tmux on `ubuntu-latest` shows up as a CI red here.

## Next

Wait for the Standards checks on the PR head, then stamp VERIFIED against that run.

## Plan check

Package issue still matches: yes
