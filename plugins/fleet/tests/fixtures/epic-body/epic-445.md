# Epic: program N — fleet notices to desk and phone, and workers in tmux windows

> This epic is the **agentic execution plan** for #435 (notices to desk and phone) and #436 (workers in tmux windows: attach, read, reply). Model: `agentic-work-packages` skill.

## Context

**What already works and must not be rebuilt.**

- The cycle report: `runCycle` (`plugins/fleet/src/cycle.js:120-583`) builds `r` (`:125`) with `alarms` (`alarm()`, `:126`), `parked` (`:267`) and `latched` (`:561-564`, `:569`). State is loaded at `:132`. Every return after the lock (`:128`) runs inside `try … finally { store.unlock() }` (`:580-582`). The early returns (`:147, :152, :162, :172, :178, :184, :193, :244`) come before reap and most alarms. The full cycle saves state (`:567`), then writes the cycle file and posts the report (`:572-576`).
- State and cycle files: `Store` (`plugins/fleet/src/store.js`), `atomicWrite` (`:40`), `writeCycle` (`:131`), `logPath`/`exitPath` (`:127-128`).
- The latch: set in `cycle.js:561-564`, reported by `report.js:24,113`, and watched by the daemon (`daemon.js:157-162`).
- Alarm codes in the UI: every code raised in `src/` needs an entry in `ui/src/alarm-codes.js`, checked by `ui/test/alarms-codes.test.js:25-28`.
- Parked packages: `reap.classify` returns `parked` for a BLOCKER.md with a Kind (`reap.js:99`), and the session keeps `status: 'parked'` (`reap.js:225`) until the BLOCKER is removed (`reap.js:160-173`).
- Worker launch: `launch()` (`plugins/fleet/src/launch.js:458-516`) builds argv with `buildArgs` (`:324-332`: `-p <prompt> --output-format json`, the permission flags, `--max-budget-usd`, `--session-id`), and starts the worker with `spawnDetached` (`exec.js:51-63`). That is an `sh` wrapper that appends stdout and stderr to `logPath` and writes the exit code to `exitPath` (write a sibling file, then rename).
- Liveness, stop and reap use `pid` and `procStart` (`exec.js:67-111`); `stop` signals the process group (`stop.js:44,114-127`); reap reads `exitPath` and the log size (`reap.js:30,193-201`). Nothing parses the worker log's JSON (`grep total_cost\|is_error src` finds only the transcript reader `ui/routes/worker-detail.js:151`).
- The read model passes every session field to the UI (`ui/model.js:334`: `{ ...s, alive }`).
- The UI keeps its token in sessionStorage, not in a link (`ui/src/api.js:3-41`), and its state in the URL fragment (`ui/src/urlState.js`: `#view=…&fleet=…`). `fleet-ui --port 0` (the default) picks a random port (`bin/fleet-ui.js:11`).
- Config: `{ ...DEFAULTS, ...raw }` (`config.js:217`), validation `:217-290`, `bins` (`:286-290`). `workerEnv` copies all of `process.env` into the worker (`launch.js:334-341`).
- `scripts/test.sh:132` picks up every new `plugins/fleet/tests/*.test.sh`. CI runs it on `ubuntu-latest` with `CI` set (`.github/workflows/standards-checks.yml`).
- Test stubs: `tests/stubs/claude.sh`, `tests/stubs/gh.js`.

The gaps this epic closes:

1. **No notice leaves the machine.** An alarm, a parked package or a latch is seen only by someone reading the cycle report, the epic comment or the UI. Nothing calls a desktop notifier or a phone channel; `grep -rn 'notify\|ntfy' plugins/fleet/src plugins/fleet/bin` is empty. → N0.1
2. **A worker's terminal can't be read while it runs, and it can't take a reply.** `-p … --output-format json` (`launch.js:325`) prints one JSON object when the run ends. The process has no stdin (`exec.js:58`: `stdio: ['ignore', out, out]`). → N0.2 (the relay), N0.3 (launch under tmux)
3. **No way to reach a running worker.** There is no tmux target, no `fleet attach`, and the Workers view shows no way in (`ui/src/views/Workers.jsx`). → N0.4 (CLI and docs), N0.5 (UI)

## Execution model

- **Package = one subissue** = one bounded change, one branch, one `SCOPE.json`, one worker, one `[READY]` PR into `development`.
- **WIP cap 4** (raised from 2 on 2026-12-20, owner; workers d, e, f, g, all local). **noMovementLimit 6** (raised from 3 on 2026-12-21, owner).
- **Repo:** `nodots/nodots-orchestrator`, default branch `development`.
- **Waves.** Wave 1: N0.1 and N0.2 (no dependency). Before wave 2, the coordinator confirms tmux on the CI runner, or merges a `chore/ci-tmux` PR (N-D6). Wave 2: N0.3 (after N0.1 for the `config.js` lane, and after N0.2 for the relay and stub). Wave 3: N0.4 and N0.5 (after N0.3). Then NV0.
- **Frozen boundaries.**
  - `plugins/fleet/src/notify.js`, `plugins/fleet/src/cycle.js`, `plugins/fleet/ui/src/alarm-codes.js`: N0.1 only.
  - `plugins/fleet/bin/fleet-worker-tty.js`, `plugins/fleet/tests/stubs/claude-stream.js`: N0.2 only. The relay's argv, stdin and stdout protocol (N-D3) and the stub's modes are frozen once N0.2 merges.
  - `plugins/fleet/src/exec.js`, `plugins/fleet/src/launch.js`, `plugins/fleet/src/snapshot.js`: N0.3 only.
  - `plugins/fleet/src/config.js`, `plugins/fleet/fleet.config.example.json`: N0.1, then N0.3 (serial by dependency).
  - `plugins/fleet/bin/fleet.js`: N0.4 only. `plugins/fleet/README.md`, `plugins/fleet/skills/fleet/SKILL.md`: N0.1, then N0.4 (serial).
  - `plugins/fleet/ui/src/views/Workers.jsx`, `plugins/fleet/ui/e2e/server.js`: N0.5 only. The rest of `plugins/fleet/ui/src/**`: no package.
  - `plugins/fleet/src/stop.js`, `src/reap.js`, `src/claim.js`, `src/review.js`, `src/ui/**`, `bin/fleet-ui.js`: no package. Stop and reap must work unchanged on a tmux worker (N-D5). A package that needs one of them stops with `BLOCKER.md`.
  - `plugins/fleet/ui/package.json`, `package-lock.json`, `ui/dist/**`, `.github/**`, `scripts/**`, `plugins/agentic-work-packages/**`, `**/plugin.json`: no package.
- **Coordinator <-> worker via files.** `BLOCKER.md` to escalate, `HANDOFF.md` to hand off. The coordinator does not write feature code.
- **Status lifecycle:** queued -> active -> awaiting-review -> merged, derived by `sync-cells.sh`.
- **Cycle contract and stopping condition.** Every cycle ends with movement, an exhaustion statement with live counts, or an alarm. Three cycles without movement: stop and report.

## Definition of done (every package)

- [ ] Acceptance criteria met, the failing test written before the change
- [ ] `bash scripts/test.sh` ends `ALL PASS`
- [ ] `SCOPE.json` respected
- [ ] `[READY]:` PR opened, linked to the package issue, with a current `VERIFIED` stamp

## Success criteria (epic)

- [ ] With `notify` configured, an `--apply` cycle that raises an alarm, parks a package, or latches the fleet sends one ntfy message and one desktop notice for each new event. A later cycle where the same event still holds sends nothing more.
- [ ] Each notice links to `notify.uiUrl` with the fleet and view in the fragment and no token.
- [ ] The ntfy token never appears on a command line, in a log, in a cycle file or in state.
- [ ] With `workerTerminal: "tmux"`, a launched worker runs in a window named for its package on the `fleet` tmux socket. `fleet attach <package>` attaches to it, the window shows the worker's messages as they arrive, and a line typed there reaches the worker as a user message.
- [ ] A tmux worker keeps the budget cap, the permission flags, the session timeout, `fleet stop` and reap: its exit file, log and outcome are recorded as for a detached worker.
- [ ] `workerTerminal` absent or `"detached"`, and `notify` absent, behave as before; existing suites pass.

## Out of scope

- A web push, Telegram or other phone channel besides ntfy (N-D1) — not planned.
- Notices sent from worker hooks. The cycle is the only source in this epic (N-D2), and `plugins/agentic-work-packages/**` is frozen — not planned.
- `fleet claim` workers (`claim.js:127`) and reviewers (`review.js:362`) in tmux — not planned. Only cycle-launched local workers.
- A UI that types into a worker (a reply from the browser) — inherits to #438 (phone view).
- Paste of files or screenshots — #437. Reaching the UI from a phone — #438.
- Installing tmux in CI, if the runner lacks it — the coordinator, as a separate `chore/ci-*` PR (N-D6).
- Building `ui/dist/**` and the fleet version bump — the coordinator, after NV0 merges, as a `chore/release-*` PR.

## Workstreams & packages

**Phase 0 · notices and tmux workers (`nodots/nodots-orchestrator`, `plugins/fleet`)**
- [x] #446 · N0.1 Notices: alarm, parked package and latch to the desktop and ntfy, once per event
- [x] #447 · N0.2 `fleet-worker-tty`: a stream-json relay that prints a worker's messages and sends typed replies
- [x] #448 · N0.3 `workerTerminal: "tmux"`: launch local workers in tmux windows through the relay
- [ ] #449 · N0.4 `fleet attach <package>` and the docs for notices and tmux workers
- [ ] #450 · N0.5 UI: a tmux worker's attach command on the Workers view
- [ ] #451 · **NV0 gate** — a notice per new event, once; a tmux worker that is read, replied to, stopped and reaped

## References

- Ideas: #435, #436 (from muxflow). Pattern epic: #418 (program L).
- Key paths: `plugins/fleet/src/{cycle,launch,exec,config,store,reap,stop}.js`, `plugins/fleet/bin/fleet.js`, `plugins/fleet/ui/src/views/Workers.jsx`, `plugins/fleet/tests/stubs/`.

---

## Decisions log

- **2026-12-20 — N-D1: the phone channel is ntfy (owner).** An HTTP POST to `<server>/<topic>`, sent with `curl` (argv only, no shell): `curl -sS --fail --max-time 10 --config - -H 'Title: …' [-H 'Click: …'] --data-raw <body> -- <server>/<topic>`.
  - The token comes from the environment variable named by `notify.ntfy.tokenEnv`. It must match `^[A-Za-z0-9_.-]+$`, or the send is refused. It goes to curl on stdin as a `--config -` header line, never on argv.
  - CR and LF are removed from every header value.
  - The variable named by `tokenEnv` is removed from every worker's environment (N0.3, `workerEnv`).
- **2026-12-20 — N-D2: the source of notices is the cycle (coordinator).** Under `--apply`, `runCycle` computes the current event keys at every return after the lock is taken, and sends the ones not yet sent on each channel. On the full cycle this happens after `store.save` (`:567`) and before `writeCycle` (`:573`), so `r.notices` and `notice-failed` reach the cycle file and the epic comment. A `report-post-failed` alarm is therefore noticed on the next cycle.
  - Keys:
    - `alarm:<code>:<issue or ->` for each alarm in the report, except `notice-failed`, `locked`, `latched`, `wip-cap` (`:504`, not a fault, `:537`) and `no-movement` (`:553`);
    - `parked:<issue>` for each session with `status: 'parked'`;
    - `latched` while `state.latched` is set.
  - Record: `<stateDir>/notified.json` (`atomicWrite`, 0600) holds `{ "<key>": { "ntfy": true|false, "desktop": true|false } }`, one flag per configured channel. Only a channel whose flag is false is sent again, so a failing desktop send does not repeat the phone notice.
  - Pruning: only a full cycle, one that reaches the final return, removes keys that are no longer current, so the event notifies again if it recurs. Early returns only add keys.
  - A dry run sends nothing and writes nothing.
  - A failed send is kept in `r.notices` as `{ key, channel, ok:false, error }` and raises the alarm `notice-failed`, which is never itself a notice.
- **2026-12-20 — N-D3: a tmux worker runs `-p` with stream-json in and out, through a relay (owner).** `claude -p --input-format stream-json --output-format stream-json --verbose`, plus the same permission, budget, session and model flags as `buildArgs`. The relay is `bin/fleet-worker-tty.js --log <file> --exit <file> --prompt-file <file> --env-file <file> --cwd <dir> -- <claude argv>`. It:
  - reads `--env-file` (JSON, 0600, written by launch), deletes it, and starts claude with exactly that environment in `--cwd`. tmux's own `-c` and `-e` are not used (N-D5);
  - spawns claude with piped stdin, stdout and stderr, and sends the prompt as the first user message: `{"type":"user","message":{"role":"user","content":[{"type":"text","text":<prompt>}]}}`;
  - appends claude's stdout and stderr bytes unchanged to `--log` (0600), along with the relay's own errors. It prints one readable line per assistant text, tool use and tool result to its own stdout;
  - sends each non-empty line typed on its own stdin as a user message of the same shape. When stdin is a TTY, it reads with Node `readline` in terminal mode, so Ctrl-C and Ctrl-Z reach the relay as keys and not as signals to claude. It ignores them, prints `use fleet stop to end a worker`, and edits lines itself;
  - closes claude's stdin on the first `result` event received after the last message it wrote, so the worker exits when its last turn ends;
  - writes claude's exit code (or `128+signal`) to `--exit` (a sibling file, then rename) and exits with the same code. It passes SIGTERM and SIGHUP on to claude.
- **2026-12-20 — N-D4: notice links (owner).** `notify.uiUrl` (for example `http://127.0.0.1:4310/`) plus a fragment: `view=alarms` for alarms and the latch, `view=board` for a parked package, and `fleet=<notify.fleetId>` when `fleetId` is set. The config does not know its own file name, and the UI's fleet id is that file name (`ui/model.js:57`), so the id is configured, not derived. No token. Opening the link in a new tab asks for the token again (`api.js:41`). With no `uiUrl`, a notice has no link.
- **2026-12-20 — N-D5: tmux layout (coordinator).** fleet runs its own tmux server, `tmux -f /dev/null -L <socket>`. The socket is `fleet` by default, or `FLEET_TMUX_SOCKET` for tests, and the socket actually used is recorded. The `-f /dev/null` means no user `~/.tmux.conf` (`remain-on-exit`, hooks, `default-command`) applies.
  - Session: one per config, named `fleet-<first 10 hex of sha256(stateDir)>`, because the default `stateDir` basename is `.fleet` for every config (`config.js:280`). The first worker's window creates the session, so no idle shell window exists.
  - Window: one per launch, named `<package id>` with every character outside `[A-Za-z0-9._-]` replaced by `-`.
  - Command: `<node> <plugin>/bin/fleet-worker-tty.js …` as argv. No path, name or tracker text goes into `-c`, `-e` or a shell string. tmux expands formats in `-c`: a path containing `#(…)` became `$HOME` in a test on 2026-12-20.
  - Record: the record's `pid` is the pane pid (`#{pane_pid}`), which leads its own process group, so `stop` (`stop.js:44`), `sameProcess` and reap need no change. The record adds `terminal: { kind: 'tmux', socket, target: '<session>:<window index>' }`.
  - The window closes when the relay exits. `snapshot.js` removes `terminal` from an export.
- **2026-12-20 — N-D6: tests that need tmux (coordinator).** A test that needs tmux prints `SKIP <name>: tmux not found` when tmux is missing, and counts as a failure when `CI` is set. Before N0.3 dispatches, the coordinator confirms tmux on the `ubuntu-latest` runner, or merges a `chore/ci-tmux` PR that installs it.
- **2026-12-20 — N-D7: stream-json behavior is verified against the real CLI, not assumed (coordinator).** N0.2 records the real CLI's output to a fixture and states, in its PR, the CLI version and the answers to these questions:
  - (a) Does `--input-format stream-json` need `--output-format stream-json --verbose`?
  - (b) Does claude exit after a `result` once stdin is at EOF, and does it still answer a message already queued before EOF?
  - (c) Does a message sent mid-turn get its own `result`?
  - (d) Does `--max-budget-usd` add up across turns?
  - (e) Does `-p` with `--permission-prompts none` ever send a request that expects an answer on stdin?
  - (f) Do tool results arrive as `type:"user"` messages?

  The stub follows the fixture. If (b) fails, or (e) is true, N0.2 stops with `BLOCKER.md`.

  **Answers (2026-12-20, CLI 2.1.353, fixtures `plugins/fleet/tests/fixtures/worker-tty/real-2.1.353*`):**
  - (a) Yes: stream-json input requires stream-json output, which requires `--verbose` under `-p`.
  - (b) Yes: after stdin EOF, claude answers a message already queued and exits 0.
  - (c) **No, differs from the plan:** a message sent mid-turn is folded into the running turn; one `result` answers both. The relay rule (close stdin on the first `result` after the last message written) still holds.
  - (d) Not observable: one `result` was produced, so cross-turn budget summing could not be measured.
  - (e) No: no `control_request` was seen. Also seen: `rate_limit_event`, `system` `hook_started`, `hook_response`, `task_started`, `task_notification`, `thinking_tokens`.
  - (f) Yes: tool results arrive as `type:"user"`.
- **2026-12-20 — Plan review (coordinator).** A second agent reviewed the draft and found 20 defects. Applied:
  - `alarm-codes.js` added to N0.1;
  - per-channel dedup; pruning only on full cycles; no `latched`, `wip-cap` or `no-movement` alarm keys; notice timing before `writeCycle`;
  - stub modes and argv and env recording in N0.2;
  - an env file instead of the tmux server environment; the ntfy token removed from `workerEnv`;
  - `--cwd` instead of tmux `-c`; `-f /dev/null`; a hashed session name; the actual socket recorded;
  - readline terminal mode against Ctrl-C;
  - N-D7 probes; a CI tmux check before wave 2;
  - curl and header hardening;
  - citations corrected; NV0 cut to six criteria; `snapshot.js` drops `terminal`;
  - N0.5's E2E through an `e2e/server.js` setup override.

---

## Progress log (live)

- 2026-12-20 — Wave 1 dispatched: N0.1 (#446), N0.2 (#447).
- 2026-12-20 — N0.2 parked: the worker could not run the real `claude` CLI for the N-D7 probes. The coordinator ran them (CLI 2.1.353), committed the redacted fixtures (`4807289`) and removed the BLOCKER (`bf70ae0`); N0.2 relaunched.
- 2026-12-21 — #453 (N0.1) and #452 (N0.2) merged by the owner. Latch cleared.
- 2026-12-21 — CI tmux check (N-D6): `launch-tmux.test.sh` ran and passed on the ubuntu CI runner in #454 (55 checks, 0 failed), so tmux is present there; no `chore/ci-tmux` PR needed.
- 2026-12-21 — #454 (N0.3) merged by the owner (`8901780`).
- 2026-12-21 — Wave 3 dispatched: N0.4 (#449, PR #455), N0.5 (#450, PR #456). NV0 (#451) marked agent-ready; promotion holds it until its dependsOn branches merge.
- 2026-12-21 — Found: test runs leak `fleet-worker-tty.js` relays (and a stub child) after their tmux server or test exits → #457, outside this program.
- 2026-12-21 — Loop policy (owner): the coordinator loop merges an epic 445 `[READY]:` PR with mergeStateStatus CLEAN and every check pass or skipping, and resumes a latch only after such a merge. Any alarm stops the loop.



