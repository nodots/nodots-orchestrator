# Release notes

## fleet 0.16.0 (2027-01-01)

Program A (#584): one view of what needs you across every fleet, with the button that clears it. agentic-work-packages is unchanged at 1.13.1.

### What is in this release

- **The Now view** (#589, #607; #592, #609) is first and the default: each fleet's status in plain lines (#590, #603), what needs you (#586, #600), what runs and what changed since you last looked (#588, #605), over all fleets.
- **PR checks on package rows** (#585, #602), **an activity read** (#587, #601: `GET /api/activity`) and **unread `BLOCKER.md` files** (#591, #604; #621, #622).
- **Merge, Rerun failed checks and Send back to worker** as buttons (#594, #611; #595, #615; #596, #623). Each acts on the head you saw and refuses when it moved. Merge and Rerun refuse a fork's PR (#612, #617).
- **The unblock wizard** (#606, #608; #613, #620): Apply runs in the background and waits for the lock by itself, the list follows the fleet, and an answer can carry the permission it grants (`fleet unblock apply --allow <rule>`).
- **The wizard on a finished fleet** (#625, #626): it says the fleet is finished and offers Close fleet. A merged package raises no question. Run cycle sends no second cycle when a running one has your decisions.
- **Cycles** shows the charts and nothing else (#616, #618), and All fleets is one set of charts over all fleets (#614, #619).
- **Gates AV0 and AV1** (#593, #610; #597, #624).

### Upgrade notes

- **A UI link with no `view` opens Now**, where it opened the Board. `#view=board` opens the Board.
- **The UI can merge.** Anyone with the page's token can press Merge on a green package PR.
- **A refused file tool gives a rule for its path**, `Edit(//path)` or `Read(//path)`, in place of the bare tool name.
- **A parked session whose PR is merged is closed** by the next cycle, outcome `pr`, whether or not `BLOCKER.md` is there.

### Known issues

- **Send back has no fork check.** It comments on the PR and runs nothing from it.
- **A wizard hold waits for the cycle lock**, though it writes one comment.
- **Run cycle compares the browser's clock with the lock's start time.** A cycle that starts before the apply's answer arrives is waited for.
- **A launch fails with `cannot lock ref`** when another worker of the same clone pushes during its fetch (#574). The next cycle tries again.
- **CI skips the browser tests** when a server module the UI loads changes (#580).

## agentic-work-packages 1.13.1, fleet 0.15.0 (2026-12-30)

Program J (#545): every exception is a decision with options, and a journal records what happened to it. The repository is now under the MIT license. agentic-work-packages bumps for its `license` field alone.

### What is in this release

- **The journal** (#546, #569; #552, #573; #553, #578). `<stateDir>/events.jsonl`, append-only: `raised` and `cleared` from each cycle, `answered` or `acknowledged`, then `applied` or `failed`, from each decision, with who, which option and the note.
- **Alarm catalog on the server** (#547, #568). `src/alarm-catalog.js` gives each alarm code its kind, meaning, action, and recommended option.
- **Every queued alarm is an item** (#551, #575). `fleet unblock list` holds each open alarm the catalog queues, with hold, acknowledge and keep, one of them recommended.
- **The decision reaches the worker** (#554, #582). A re-dispatch names what was decided since the last attempt.
- **One inbox read and one journal read** (#555, #583). `GET /api/inbox`, `GET /api/fleets/:id/journal`, and `fleet journal`. No UI view uses them yet.
- **Unpark works on an untracked `BLOCKER.md`** (#548, #567; closes #526).
- **`fleet launch` names its reason** (#549, #570; fixes #540). Fleet-wide alarms such as `latched` and `locked` are kept, and the UI's launch route answers `reason`.
- **A second `REWORK` at an unchanged head is acted on** (#550, #571; closes #501). A skipped marker is a `rework-skipped` row with its reason.
- **Fleet UI** (#579, #581): a package with a `launch-trust` alarm keeps its link to the trust page, and a snapshot fleet has no Unblock button in the header.
- **Gate JV0** (#556, #598): 114 checks on one fixture fleet.
- **MIT license** (#577).

### Upgrade notes

- **`fleet unblock list` is longer.** Alarms that were in the report alone are now items. `decisionPolicy: "recommended"` applies none of the new ones.
- **`fleet launch` on a latched or locked fleet** exits with the cycle's own code (78, 79).
- **`state.json`**: `rework.<repo>.<pr>` becomes `{ sha, n }`; the old form is read. `openExceptions` is new.

### Known issues

- **The Board does not mark items that wait on the operator** (#559). Program A (#584) answers this.
- **A launch fails with `cannot lock ref`** when another worker of the same clone pushes during its fetch (#574). The next cycle tries again.
- **CI skips the browser tests** when a server module the UI loads changes (#580).

## agentic-work-packages 1.13.0, fleet 0.14.0 (2026-12-27)

Program Q (#527): tests that cost what they prove. Workers run a repo's checks in the worktree once and push once; CI confirms that run; a green CI run at the head counts as verified without a stamp comment; checks can be split into pre-merge and post-merge; the working agreements and gate rules ask for the cheapest test that can fail. Also in this release: program G (#509, board glance), G0.1–G0.11; its gate GV0 (#565) merged after the release and adds tests only. agentic-work-packages bumps because the worker contract, the working agreements, `references/gate.md`, `references/scope-design.md`, `references/coordinator-checklists.md` and the standards schema change.

### What is in this release

- **Working agreements: the cheapest test that can fail** (#528, #535). Test level order unit, integration, browser; a browser test only for a criterion that needs a browser, added to an existing spec first; a test budget per package; assert on what the package changed, with no exact-set or golden pins on shared output; remove a test a cheaper one makes redundant.
- **Gates extend suites; lanes carry their pinning tests** (#529, #534). `references/gate.md` §What a gate adds to the suite: extend before adding, assert the phase's behaviors, a golden only for output no later package changes. `references/scope-design.md`: a lane includes the tests that pin the output it changes.
- **`checks[].when`** (#530, #537). `.claude/standards.json` checks take `"when": "pr"` (default) or `"merge"`. `run-checks.js --when pr|merge` runs that set; no flag runs all. Any other value is refused.
- **Run once, push once** (#532, #541). Worker contract §4 and §6: every check runs in the worktree, in order, once, before the first push, whatever its `when`. Where CI runs the checks on PRs, CI confirms that run. A push is a change, never a way to run tests. The launch prompt no longer tells workers to leave the checks to CI.
- **A green CI run at the head is the evidence** (#538, #557). `stamp.js verifiedAtHead`: a current `VERIFIED` stamp, or every check at the head other than the stamp check completed and passed, and at least one ran. `scripts/check-stamp.js`, `stamp-check.yml`, fleet `ready.js` and `merge.js` use it. A stamp is needed only when checks ran outside CI. `stamp-check.yml` re-runs on `workflow_run`, so a PR goes green without a comment.
- **Test-cost audit** (#531, #536). `references/coordinator-checklists.md`: at each program's close and weekly, CI runs and job-minutes per package branch, slowest test files, browser share, exact-set and golden assertions, duplicated tests.
- **Gate QV0** (#533, #560): `qv0-test-cost-gate.test.sh`, 47 assertions over the above.
- **The worker contract is inlined in the prompt** when the worktree has none (#508).
- **Fleet UI, program G** (#510–#520): each package row carries `lastActivity`, `alarms` and its tracker `url`; trust routes and a trust fix page; a `color` per fleet in config, the UI, tmux windows and ntfy notices; a Blocked column between Backlog and Queued, with each card naming the decision it waits on and linking to the fix; Merged collapsed; cards title first, empty lines hidden, relative and local times; columns scroll on their own, oldest activity first.

### Upgrade notes

- **A PR with green CI and no stamp now counts as verified** in `check-stamp.js`, `ready.js` and `merge.js`. A repo that relied on the stamp as the only proof must run its checks in CI or keep stamping.
- **Workers now run every check before pushing**, where before they pushed and let CI run them. Expect longer worker sessions and fewer CI runs.
- **Targets with a committed contract copy** (`fleet install --copy`): run `fleet install --copy --apply` to pick up the contract change.
- **`checks[].when` is optional.** A manifest without it behaves as before.

### Known issues

- **The Board does not mark items that wait on the operator**: a latch, a held package, a green or red `[READY]` PR, an escalation cap, an untracked or classless `BLOCKER.md` (#559).
- **Unpark fails on an untracked `BLOCKER.md`** (#526).
- **`fleet launch` drops fleet-wide alarms** (#540).
- **An escalation-cap alarm is listed by `fleet unblock` for one cycle only**; after that the package is held with no item to act on.

## agentic-work-packages 1.12.0, fleet 0.13.0 (2026-12-25)

Program F (#492): workers that stop less. Worker permissions and environment come from fleet config, config is layered (shipped, user, fleet file), idle and parked workers are reaped, and an opt-in decision policy applies the recommended option of eligible blocked items. agentic-work-packages bumps because the worker contract and `references/coordination.md` gain the `Class:` field (F0.6) and `references/scope-contract.md` gains `execution.env` (F0.4).

### What is in this release

- **Worker permissions from config** (#485, #496). `targets[i].permissions { allow, deny, defaults }` reaches each worker as `--allowedTools` and `--disallowedTools`, one rule per argument, for detached and tmux workers and for `fleet claim`. Fleet ships `DEFAULT_WORKER_ALLOW` and `DEFAULT_WORKER_DENY`; `defaults: false` drops the shipped allow list. See `plugins/fleet/CONFIG.md`.
- **Unknown config keys are refused** (#496). A top-level, `targets[i]` or `workers.<id>` key fleet does not read fails validation, naming the key.
- **Worker environment** (#491, #500). `targets[i].env` (config) and `execution.env` (`SCOPE.json`) set variables in the worker's environment, package over target. `FLEET_*`, `CLAUDECODE` and credential-like names are refused. Fleet ships `NODE_OPTIONS=--max-old-space-size=6144` when neither the inherited environment nor config sets it; `""` removes a variable.
- **Layered config** (#487, #502). A user file, `FLEET_USER_CONFIG` or else `~/.config/fleet/defaults.json`, sits between the shipped defaults and the fleet file. `fleet doctor` prints each effective setting and its layer; `--json` prints `{ checks, effectiveConfig }`.
- **A worker that parks after opening its PR is reaped as parked** (#488, #497). An open PR with a `BLOCKER.md` of a known `Kind` is `parked`, and its ask is listed by `fleet unblock`.
- **The relay ends an idle tmux worker** (#489, #498). After the last result, a worker that writes nothing for `FLEET_RELAY_IDLE_EXIT_MS` (default 60000) gets SIGTERM, then SIGKILL. `fleet status` shows `last result <time>`.
- **Refused commands** (#494, #490, #499, #505). Reap records the commands the worker's permission rules refused. A refusal that matches an effective allow rule, and no deny rule, re-dispatches the package once per rule; otherwise `fleet unblock` asks for the exact rule, for the package (`package-allow`) or the target (`config-allow`). The report gains a **Refused commands** section.
- **Decision classes and the decision policy** (#493, #486, #503, #504). `BLOCKER.md` takes a `Class:` field; each `fleet unblock list` item has a class and a policy verdict. With `decisionPolicy: "recommended"`, the cycle applies the recommended option of items whose class is in `decisionPolicyAllow`, at most `decisionPolicyMaxPerPackage` times per package, and records each decision on the epic. Allow-rule steps are never applied by the policy.
- **Gate FV0** (#495, #506): whole-cycle tests for layers, refusals, the post-PR blocker, the idle exit and the policy.
- **CI selects fewer tests** (#483, #484). A `plugin.json` change runs the install and config tests; a script change runs its own test and the scripts tests that name it.

### Upgrade notes

- **`targets[i].workerAllow` now fails.** It was never read. Move its rules to `targets[i].permissions.allow`.
- **A misspelled or unknown key now fails** where it was ignored. Run `fleet doctor` before upgrading a daemon.
- **Workers now get the shipped allow and deny lists** on their command line. Set `permissions.defaults: false` to drop the shipped allow list.
- **The decision policy is opt-in.** Without `decisionPolicy`, every item stays for a person, as in 0.12.

### Known issues

- **A second `REWORK` at an unchanged head is ignored** (#501), including one that the escalation cap held.
- **Workers cannot write under `.claude/`**, so a package whose lane includes `.claude/worker-contract.md` needs the coordinator to make that change.
- **`fleet install` does not write `extraKnownMarketplaces`.** A machine without the plugin installed is untested.

## fleet 0.12.1 (2026-12-22)

A fix to `fleet doctor`. agentic-work-packages is unchanged at 1.11.0.

### What is in this release

- **`fleet doctor` checks tmux with `-V`** (#476, #479). Doctor ran `<bin> --version` for every binary; tmux has no `--version`, so a config with `"workerTerminal": "tmux"` failed doctor with a working tmux. `fleet cycle` was not affected: `loadConfig` already checked tmux with `-V`.

## agentic-work-packages 1.11.0, fleet 0.12.0 (2026-12-21)

Program N (#445): notices to the desktop and the phone, and workers in tmux windows that can be read and answered. Program L: a read-only drop fleet served from a snapshot. The fleet UI unblock wizard. Program T (#460): relays that end with their pane, test runs that leave nothing behind, and an epic body the cycle keeps current. Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **Notices** (#453). With `notify` in `fleet.config.json`, an `--apply` cycle sends one desktop notice and/or one ntfy message per new event: an alarm, a parked package, the latch. An event that persists does not notify again. Each notice links to `notify.uiUrl` with the fleet and view in the fragment. The ntfy token, when used, is read from the variable `notify.ntfy.tokenEnv` names and never appears on a command line, in a log or in state. A failed send raises `notice-failed`.
- **tmux workers** (#452, #454). `"workerTerminal": "tmux"` launches each local worker in a window named for its package on fleet's own tmux server (`tmux -f /dev/null -L fleet`). The relay `fleet-worker-tty` runs `claude -p` with stream-json in and out, prints the worker's messages, and sends each line typed in the window as a user message. Budget cap, permission flags, session timeout, `fleet stop` and reap are unchanged. `"detached"`, the default, behaves as before.
- **`fleet attach <package>`** (#455) attaches to a live tmux worker; `--print` prints the target. The fleet UI Workers view shows the command for a running tmux worker (#456).
- **The relay exits when its pane, its signal or its child ends** (#461, #470). A killed tmux window or server left the relay blocked in a lazy `open()` of the hung-up pty (macOS), its child defunct and no exit file. stdout and stderr are now built at startup; a TTY hangup is handled as SIGHUP; after SIGTERM or SIGHUP the child is killed if still alive after `FLEET_RELAY_KILL_GRACE_MS` (default 5000). Exit code after a hangup: 129. Ctrl-D does not end the worker.
- **Drop fleets** (program L: #425, #424, #427, #428, #429, #430). `fleet export` writes a snapshot of one fleet with local paths removed; `fleet-ship-snapshot` and the sshd, `authorized_keys` and timer templates in `DROP.md` ship it to a host; `fleet ui --drop <dir>` serves it read-only, with its host, age and staleness shown.
- **Unblock wizard** (#432, #434, #440). The fleet UI lists each blocked item with options and a recommendation, then applies the choice. A locked apply is explained; a hold option does not unpark.
- **`sync-cells`: an open PR without a current `VERIFIED` stamp derives `cell:active`** (#463, #468), after BLOCKER and before "branch exists, no PR". Before, such a package kept its old label, often `cell:queued`.
- **Worker hooks judge the worktree being edited** (#361, #362). `enforce-scope` takes its root from the edited file's nearest existing directory, then the event `cwd`; `require-handoff` from the event `cwd`.
- **The cycle keeps the epic body current** (#464, #465, #469, #471). On a full `--apply` cycle, fleet edits the epic body only in fleet-owned places: it checks `- [ ] #<n> ·` for each merged package (never unchecks), appends progress lines between `<!-- fleet:progress -->` and `<!-- /fleet:progress -->`, and renders the config between `<!-- fleet:settings -->` and `<!-- /fleet:settings -->`. It re-reads the body before writing and skips on a concurrent change (`epic-body-raced`); a failed read or edit raises `epic-edit-failed`. A dry run lists the would-be changes. Package issue bodies are never edited.
- **Docs state the epic-body rule** (#466, #473): the fleet skill, the README section "The epic body", and the epic template's markers in `references/epic.md`; the coordinator references say what fleet now keeps and what remains the coordinator's.
- **Test runs reap what they start** (#462, #472). `scripts/test.sh` gives each run its own root, `TMUX_TMPDIR` and pid registry, and fails naming any registered process or tmux socket a test leaves behind, then removes it. Processes outside the run are never touched.

### Upgrade notes

- **Notices and tmux workers are opt-in.** Without `notify` and with `workerTerminal` absent or `"detached"`, a fleet behaves as in 0.11.0. `"tmux"` needs `tmux` on the worker machine.
- **A package with an open, unstamped PR now reads `cell:active`.** It holds a WIP slot in `assign-cells.sh`, and `fleet close` refuses it as `cell:active`.
- **Fleet now writes to the epic body.** It only checks package lines and fills the two marker regions; an epic without the markers gets the note `epic-region-missing:<name>` and only its checklist is kept. Add the markers from `references/epic.md` to an existing epic to get the progress log and settings.
- **Targets with a committed hook or contract copy** (`fleet install --copy`): run `fleet install --copy --apply` to pick up the hook change.

### Known issues

- **A mid-turn reply joins the running turn**: with `claude` 2.1.353, a line typed while the worker is in a turn gets no separate `result`.
- **`fleet install` does not write `extraKnownMarketplaces`.** A machine without the plugin installed is untested.
- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.
- **A daemon latches while a PR waits on CI**: `noMovementLimit` 10-minute cycles without movement latch the fleet even when the only open PR is green-pending.

## agentic-work-packages 1.10.0, fleet 0.11.0 (2026-12-16)

Program B (#399): fleet UI polish and live worker activity. Worker contract changes that cut test time per package. Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **The Board's first column is Backlog** (#391). Every unpromoted package is there; a fault carries a badge naming the reason. "No column" is gone.
- **Compact Board cards** (#394): four lines, long "waits on" text behind a toggle.
- **Cycles charts fill the content width** above the list and detail (#396), with a **Blocked chart** (#397).
- **The UI is titled "Nodots Agent Fleet"** (#395); **header buttons meet 4.5:1 contrast** in light and dark mode (#393).
- **The nav collapses to an icon rail** (#392).
- **UI state lives in the URL fragment** (#398, #400): view, fleet, nav, closed fleets, selected cycle, outcome filter and the Not a package toggle. A reload or a copied link restores them; Back and Forward move between views.
- **Worker activity** (#408): the Worker detail panel shows the session transcript's last 30 events, the running child commands and `git diff --stat`, refreshed every 15 s while the session is alive. `GET /api/fleets/:id/workers/:worker` returns `activity`, `processes` and `worktree.diffStat`.
- **The worker prompt for a `github-actions` target** says to stamp VERIFIED against the PR's CI run when a workflow runs the manifest's checks, not to run them all in the worktree (#413). An `external` gate is unchanged.
- **Worker contract** (agentic-work-packages):
  - wait on a command's exit, never on `sleep <seconds>` (#410);
  - run the tests the change touches while working, the full checks once (#410);
  - when CI runs the manifest's checks on the PR, the CI run at the head is the VERIFIED evidence (#413);
  - commit `HANDOFF.md` before the push that opens the PR (#416).

### Upgrade notes

- **Targets with a committed contract copy** (`fleet install --copy`): run `fleet install --copy --apply` to pick up the new `worker-contract.md`.
- **This repo's CI runs `bash scripts/test.sh` once per PR**, in Standards checks; the CI job is renamed `Commit checks` (#413).

### Known issues

- **`fleet install` does not write `extraKnownMarketplaces`.** A machine without the plugin installed is untested.
- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.
- **A daemon latches while a PR waits on CI**: three 10-minute cycles without movement latch the fleet even when the only open PR is green-pending.

## fleet 0.10.1 (2026-12-15)

Fixes to the fleet UI Board and to worker liveness on WSL2. agentic-work-packages is unchanged at 1.9.0. Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **The Board hides closed issues** (#386). A closed issue is not shown unless it merged; a closed merged package counts in Merged, whatever its `cell:` label. The summary tiles count the same rows.
- **No column means a package with a missing or unknown `cell:` label** (#386). An open issue with no `cell:` label and no SCOPE.json block (a gate, a decision, a bug) is listed under Not a package, collapsed by default. The packages API marks each row with `package`.
- **The Board refreshes every 30 seconds** (#387) while the page is visible, and once when it becomes visible again. A refresh does not remount the view, and a failed refresh keeps the last data shown.
- **Worker liveness is judged by `/proc/<pid>/stat` starttime** (#389), not `ps` lstart. On WSL2, lstart moves as the VM clock is corrected, so reap relaunched a live worker beside the running one and `fleet stop` called it not running. Where `/proc` is absent, and for a session recorded by an earlier release, lstart is accepted within 10 minutes.

### Upgrade notes

- **None.** A session recorded by 0.10.0 is matched by its lstart, within 10 minutes.

### Known issues

- **`fleet install` does not write `extraKnownMarketplaces`.** A machine without the plugin installed is untested.
- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.

## fleet 0.10.0 (2026-12-11)

Targets enable the plugin in place of committed worker-file copies. agentic-work-packages is unchanged at 1.9.0. Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **`fleet install` enables the plugin** (#382). By default it writes `enabledPlugins["agentic-work-packages@<marketplace>"]: true` in the target's `.claude/settings.json` and copies no files. An isolated worker loads a plugin the project enables, and launch falls back to the plugin's worker contract.
- **`fleet install --copy`** commits the hook copies, the worker contract and their registrations, as earlier releases did, for a worker that runs without the plugin installed.
- **`fleet doctor` checks worker files only with `isolateWorkers: true`** (#382). It accepts `agentic-work-packages` enabled from any marketplace in place of the copies, as launch does. With `isolateWorkers: false` it prints one `ok` line saying they are not checked.

### Upgrade notes

- **Run `fleet install --target <owner/repo> --apply`** on each isolated target to enable the plugin. The plugin must be installed on the machine that runs the workers.
- **Copies already committed in a target are left in place.** With the plugin enabled, a registered copy and the plugin both run that hook. Remove the copies and their registrations by hand, or keep them up to date with `fleet install --copy`.

### Known issues

- **`fleet install` does not write `extraKnownMarketplaces`.** A machine without the plugin installed is untested.
- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.

## agentic-work-packages 1.9.0, fleet 0.9.0 (2026-12-09)

Hooks that load in a `"type": "module"` repo, `fleet close` and `fleet reopen`, and a faster fleet UI. Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **Every hook ships as `.cjs`** (#380). In a repo whose `package.json` sets `"type": "module"`, Node loaded a `.js` hook as an ES module, where `require` does not exist, and the hook exited 1 on every fire. Node loads a `.cjs` file as CommonJS in any repo. Each hook checks for `require` first: a copy renamed `.js` writes one stderr line and exits 0.
- **`require-handoff` (Stop) holds a fleet worker or a scoped branch** (#380). It holds a session when `FLEET_WORKER_ID` is set or a `SCOPE.json` governs the branch. A session another tool runs in the same repo can stop.
- **`fleet install` replaces `.js` hooks** (#380). It removes a `.js` hook copy an earlier release installed and rewrites its registration in `.claude/settings.json` to the `.cjs` path. `fleet doctor` fails a legacy copy. Launch accepts a `.js` or a `.cjs` registration.
- **`fleet close` and `fleet reopen`** (#357). `fleet close [--apply] [--force --reason <text>]` runs a final sync, comments on the epic, closes it and records the close. `fleet reopen --reason <text>` reverses it. The cycle and `fleet launch` refuse a closed fleet (`fleet-closed`, exit 80).
- **`fleet review` diffs against the PR's base** (#355). A PR into a base other than the target's raises `review-base-mismatch` and is held.
- **`sync-cells.sh` links a PR to a package by its head branch** (#353). A title or body that names the package's issue no longer claims it.
- **fleet UI**: one Board for every fleet under "All fleets" (#356); each fleet's reads run in a worker thread, and PR comments are read in batches (#358); skeletons replace spinners (#359).

### Upgrade notes

- **Run `fleet install --target <owner/repo>`** on each target. The dry run lists each legacy `.js` hook as `remove`; `--apply` pushes the branch that replaces them.
- **A manual install**: copy the hooks from `assets/hooks/` as `.cjs`, and register the `.cjs` paths in `.claude/settings.json`.
- **A session that relied on `require-handoff` outside fleet** needs a `SCOPE.json` for its branch, or `FLEET_WORKER_ID` set.

### Known issues

- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.

## fleet 0.8.1 (2026-12-05)

A fix for a queued Gitea Actions run (#350, #351). agentic-work-packages is unchanged at 1.8.2. Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **A queued Gitea Actions run no longer reads as 1970-01-01** (#350). Gitea gives a run no `created_at`, and a queued run a zero `started_at`, so launch refused with `launch-ci-stale`. fleet treats a zero time as absent and dates a run with no start time by the committer date of its head commit. A head commit fleet cannot read is an error.

### Known issues

- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.

## agentic-work-packages 1.8.2, fleet 0.8.0 (2026-12-04)

Gitea as tracker and code host (#345, #348). Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **Gitea support in fleet** (#345).
  - New optional config key `forge`, on the host repo and on each target (`targets[].forge`): `{ "type": "github" }` or `{ "type": "gitea", "url": "https://git.example.com" }`.
  - Absent, fleet discovers the forge: a `.gitea/` directory in the clone means Gitea at the host of the clone's `http(s)` origin; otherwise GitHub. The host repo takes the forge of the target with its name, else the one Gitea URL all targets share.
  - fleet reads and writes Gitea through its REST API with the token in `FLEET_GITEA_TOKEN`.
  - On a fleet with a Gitea repo, `gh` resolves to `bin/gitea-shim/gh` for the fleet, the scripts and the workers. It answers their commands for Gitea repos and hands every other call to the real `gh`.
  - `fleet doctor` prints a `forge` line per repo: the forge, its source and the token's login. It warns when the config names `github` for a clone with a `.gitea/` directory.
  - `ci.gate: github-actions` reads Gitea Actions on a Gitea target.
- **agentic-work-packages**: `references/adapter-github.md` §Gitea covers filing a program on Gitea.

### Upgrade notes

- **Set `FLEET_GITEA_TOKEN`** for a fleet with a Gitea repo. Without it, every call on that repo fails, and `fleet doctor` reports it.
- **Create the labels first on Gitea**: an unknown label in a Gitea issue filter matches every issue, and Gitea adds no label that does not exist. Run `bootstrap-github-labels.sh` through the shim.
- **An ssh origin on a `.gitea/` clone** needs `forge.url` in the config.
- **A `gh` command the shim does not emulate** fails on a Gitea repo and names the command.

### Known issues

- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **`fleet ui` peers on Gitea**: a peer is read from GitHub.

## agentic-work-packages 1.8.1, fleet 0.7.1 (2026-12-04)

Fixes for a large host repo and for an installed fleet UI (#346). Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

- **Tracker reads follow the program's size, not the host repo's** (#343).
  - fleet reads PRs by head branch through GraphQL, 50 branches per query, and never lists a repo's PRs. This covers the cycle, `fleet claim --resume`, `fleet reap`, the UI and peers. A repo with 15k PRs no longer hits `FLEET_PAGE_LIMIT` or the 120 s `gh` timeout.
  - New optional config key `programLabel`, such as `program:payments`. With it, the issue lists of the cycle, its sync, `fleet doctor` and the UI ask GitHub for that label only.
  - `sync-cells.sh --label` and `assign-cells.sh --label` limit their issue lists to the label. With `--label`, `sync-cells.sh` reads PRs by each package's SCOPE.json branch, or a branch carrying its package id.
  - `fleet doctor` checks label provenance on the epic's open issues. It no longer reads every open issue in the host repo.
- **`fleet ui` builds its UI on first run** (#344). With no `FLEET_UI_DIST` and no `<plugin root>/ui/dist`, it runs `npm ci` and the build in `<plugin root>/ui` before it serves. A failed build exits 70 with the command to run. The command in every message names the plugin's own `ui` folder.
- **`ui/package.json` `engines.node` is `^20.19.0 || >=22.12.0`**, the range vite needs.

### Upgrade notes

- **Set `programLabel`** in a host repo with more than `FLEET_PAGE_LIMIT` (1000) issues. Every package of the program must carry the label. Without it, the issue lists read the whole host repo as before.
- **A PR on a branch that is not a package branch is not seen.** fleet looks a package's PR up by its SCOPE.json branch, a session's branch and the branch the sync matched.
- **A peer's issue list** in `fleet ui` still reads the peer's whole repo: a peer has no config for a label.
- **The first `fleet ui`** after an install or update needs npm and network access for `npm ci`.

### Known issues

- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).
- **Gitea** is not supported yet (#345).

## fleet 0.7.0 (2026-12-03)

agentic-work-packages is unchanged at 1.8.0. Program U (#270), closed by its gates UV1 (#281), UV2 (#286) and UV3 (#291). Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

Since fleet 0.6.0:

- **The fleet UI (program U).** `fleet ui` serves a local web UI for one or more fleets (#335). It is `bin/fleet-ui.js` with its arguments passed through.
  - It binds `127.0.0.1` only and prints one URL with a session token. An `/api/` request without the token gets a 401. `--host` is refused with exit 64.
  - Views: Board (#307), Dependencies (#314), Workers (#319), Alarms (#317), Cycles (#315) and Config with the doctor panel (#316). Each view has its own file in the registry (#309).
  - Actions: Dry run, Run cycle and Resume (#325, #329), Stop for one issue with a `stopped` reap outcome and `fleet stop` (#328), Dispatch of a launchable package from Board and Dependencies (#326), and Config edit that validates, backs up the file, saves and runs doctor (#327). One action runs per fleet at a time; a second one gets a 409. Each finished action is appended to `<stateDir>/ui-actions.jsonl`.
  - Peers: `--peer <owner/repo>#<epic>[@<account>]` adds another machine's fleet, read-only, from GitHub (#333). Every view covers all fleets, with a program graph across them (#334). An action on a peer gets a 403.
  - A Dark mode switch in the app bar. The choice is kept in `localStorage`; with none kept, `prefers-color-scheme` picks (#338).
  - The README, skill and developer guide cover `fleet ui` (#335).
- **Each cycle's epic comment carries a summary** (#332): one `<!-- fleet-cycle-summary: {json} -->` line with `cycleId`, `at`, `outcome`, `counts`, `streak`, `latched`, `alarms` and `launched`. Past 8192 bytes, `launched` is dropped and `truncated: true` is set.
- **A held retry whose PR merged is closed** (#322). `reap` closes it with outcome `pr` and removes the retry record.
- **A stamp comment re-runs the PR's stamp check** (#310, closes #232).
- **`check-secrets` pins gitleaks per platform** (#313, closes #226).
- **`TEST_SH_STOP_AFTER=static`** stops `scripts/test.sh` after the static stages; the v0 gate's seeded runs use it (#312).
- **The worker preamble and `CLAUDE.md`** say to run checks as `bash scripts/test.sh` from the worktree root (#318).

### Upgrade notes

- **Build the UI before `fleet ui`.** The build is not in the tree. Run `npm --prefix "$PLUGIN/ui" ci` and `npm --prefix "$PLUGIN/ui" run build`; the build needs Node `>=22.12.0`. Without a build, every page answers 503 with that command. `FLEET_UI_DIST` points the server at another build.
- **The fleet UI is the one part of fleet with npm dependencies.** The `fleet` runtime stays dependency-free.
- **A peer** needs a `gh` account that can read the peer's repo.
- **Config edit** writes `<file>.bak-<timestamp>` beside the config on each save.

### Known issues

- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **A worker's allow rules refuse some command forms**, and a denial parks the package (#330).
- **`plugins/fleet/tests/stop.test.sh` fails on macOS**: `setsid` is absent, so `bash scripts/test.sh` ends `FAILED` there.
- **Windows hosts** for `fleet` (#148).

## agentic-work-packages 1.8.0, fleet 0.6.0 (2026-11-29)

Program X, closed by its gate XV1 (#303), and program E Phase 0, closed by EV0 (#235). Platform support is unchanged: `fleet` runs on macOS and Linux only.

### What is in this release

Since agentic-work-packages 1.7.1 and fleet 0.5.2:

- **Only a coordinator labels packages (program X, Phase 0).**
  - `require-coordinator.js` (`PreToolUse`, `Bash`) is a new default hook. In a session with `FLEET_WORKER_ID` set, it refuses a command that files an issue, writes `agent-ready`, `cell:*` or `worker:*`, or edits an issue body or title (#256, #261).
  - `coordinators` in the fleet config lists the GitHub logins trusted to apply those labels. Each cycle reads the timeline of every labeled package; a label from any other account raises `label-foreign-actor` and holds the package. A timeline that cannot be read raises `label-actors-failed` and holds it too (#255, #262, #269). Fleet's own `gh` login must be in the list.
  - `fleet doctor` lists the packages a non-coordinator account labeled (#263).
  - A verdict with prose around its JSON is parsed, and a finding at line 0 is accepted (#257).
- **External-worker tooling (program X, Phase 1).**
  - `fleet claim <issue> <worker>` starts an external worker on the package assigned to it, on its own machine and `gh` login (#298). `fleet claim --resume` restarts its rework on a PR that failed review (#299).
  - The progress hold: before a review-failed package is re-dispatched, the cycle judges whether its reworks still converge. A package that stops converging loses `agent-ready`, gets a hold comment and raises `no-progress` (#296).
  - `readyForReview: true` labels the open PRs a person is the next step on `ready-for-review`, and takes the label off the others (#300).
  - `require-fleet-worker.js` (`PreToolUse`, `Edit|Write`) is an opt-in hook. In a session without `FLEET_WORKER_ID`, it refuses a write of a `SCOPE.json` lane file and any write on a branch that has a lane (#295).
  - The fleet README, skill and developer guide cover coordinators, claim, resume, the progress hold and ready-for-review (#302).
- **Worker files (program H).** `fleet install --target <owner/repo>` writes a target's hook copies, worker contract and hook registrations on a branch, and `fleet doctor` reports drift (#230). It copies every hook the settings snippet registers (#267).
- **Standards enforced in CI (program E, Phase 0).**
  - A plugin declared in `.claude/standards.json` must be enabled in the tracked `.claude/settings.json` (#231).
  - `run-checks.js` runs the base branch's manifest checks against the head (#227).
  - `standards-checks.yml`, `run-checks.js` and `check-standards.js` are committed into each repo and run on every PR. On a PR, the base branch's runner and validator judge it (#233). The workflow does not leak `BASE_REF` into the checks (#237).

### Upgrade notes

- **Installed hook copies** in a target repository need `require-coordinator.js` and its `PreToolUse` `Bash` registration. Run `fleet install --target <owner/repo> --apply`, or copy it from the plugin's `hooks/` and merge `assets/settings-snippet.json`.
- **`coordinators` and `readyForReview` are opt-in.** A config without them behaves as in 0.5.2, and `fleet doctor` prints a `WARN` that labels are trusted from any account.
- **With `coordinators` set**, include fleet's own `gh` login, or the cycle stops with `config-invalid` (exit 64).
- **With `readyForReview` on**, create the `ready-for-review` label in the host repo; `fleet doctor` checks it.
- **External workers** run `fleet claim` with a config naming the same host `repo` and the worker as `"mode": "external"`.
- **The standards workflow** is opt-in per repo: commit the three files from `assets/` byte-identical.

### Known issues

- **The stamp check does not re-run when the stamp comment is posted** (#232). Re-run it with `gh run rerun`.
- **Fleet does not re-dispatch a PR whose CI is red after a passing review**, and a closed PR or session blocks a relaunch (#265).
- **`bash scripts/test.sh` ends `FAILED` on macOS** (`check-secrets`, `gate-h-hardening`, `v0-gate`): the gitleaks pin is `linux_x64` (#226).
- **`fleet-ui` is in progress** (program U, #270). `bin/fleet-ui.js` and its read API are in the tree; the views are not, so it is not for use yet.
- **Windows hosts** for `fleet` (#148).

## fleet 0.5.2 (2026-11-19)

agentic-work-packages is unchanged at 1.7.1.

- **A person's review can send the worker back** (#238). After reading the reviews on a package PR, comment `REWORK: <who> @ <full head sha>` on it. The next cycle re-dispatches the worker that opened the PR at the same tier, through the path a failed machine review takes: it is recorded in the dispatch history, counts toward `maxEscalations`, and is held while `agent-ready` is off. A marker is acted on once per head, and a push voids it. Before this, only the configured reviewer and the verifier could re-dispatch, and a package with a PR was never relaunched.

### Upgrade notes

- No config change. The rework stage reads every open package PR of the epic and needs no `reviewers`.
- A `CHANGES_REQUESTED` review is not read; post the marker.

## agentic-work-packages 1.7.1, fleet 0.5.1 (2026-11-17)

Fixes since 1.7.0 / 0.5.0:

- **A worker cut from an integration branch is no longer blocked at Stop** (#215, #217). The scope hooks took the merge base from `origin/HEAD` and `development`, `develop`, `main`, `master` only, so every package already merged into the integration branch counted as the worker's change. `SCOPE.json` takes an optional `baseBranch`; the hooks measure the lane from it (Stop, `TaskCompleted` and the Bash check), and fall back to the old rule without it. Fleet writes `baseBranch: <integrationBranch>` into the committed `SCOPE.json` and refuses an issue block that names a different one (`scope-base-mismatch`). `require-handoff` does not require a HANDOFF on a branch a `SCOPE.json` names as its `baseBranch`.
- **Fleet holds every re-dispatch of a package without `agent-ready`** (#218). Unpark, verify or review failure, escalation and relaunch now wait until the label is back, and the report lists them under **Held**. To finish a package by hand, remove `agent-ready` first.

### Upgrade notes

- **A package run by hand against an integration branch** sets `"baseBranch": "<integration branch>"` in its `SCOPE.json`. Fleet sets it for you.
- **Installed hook copies** (`.claude/hooks/enforce-scope.js`, `require-handoff.js`) in a target repository need the 1.7.1 versions. Copy them from the plugin's `hooks/`.

## agentic-work-packages 1.7.0, fleet 0.5.0 (2026-11-17)

Programs R, C, H and I, each closed by its gate: RV (#210), CV (#212), HV (#211), IV (#209). Platform support is unchanged from 1.6.0: `fleet` runs on macOS and Linux only.

### What is in this release

Since agentic-work-packages 1.6.0 and fleet 0.4.0:

- **Independent review (program R).** `review: { passes: N }` in `.claude/standards.json` asks for N `REVIEWED` stamps from distinct reviewers at a PR's head. A verified PR short of the policy is `cell:awaiting-reviewer` (#194). The fleet review stage launches a read-only reviewer from `reviewers` in the fleet config, stamps the PR or re-dispatches the package. Fleet names no vendor (#202). The CI stamp check reads the policy from the base branch and requires the stamps (#199).
- **Two-level merge (program C).** `targets[].integrationBranch`: workers branch from it and open PRs against it (#195). With `targets[].autoMerge: true`, fleet merges a PR into the integration branch when it is stamped, reviewed, green and mergeable, with a merge commit at the checked head. Fleet never merges into `main`, `master`, `develop`, `development`, the target's `defaultBranch` or a name in `protectedBranches`, and config validation refuses an `integrationBranch` on that list (#207). A PR merged into an integration branch is `cell:merged` and its dependents promote (#200). A person merges the integration branch into `develop`/`development` and `main`.
- **Hardening (program H).**
  - CI runs a pinned gitleaks over every commit a PR adds (`scripts/check-secrets.sh`, #205).
  - The scope hook enforces the lane for writes made through Bash (#197).
  - No interpreter wildcards in the allow rules; `fleet doctor` reports broad allow rules (#206).
  - The fleet fixture suites wait for the stub's files instead of reading them right after launch (#196, #201).
  - `scripts/test.sh` checks the installed hooks and the contract, as CI does (#208).
- **Human commit identity (program I).** Fleet commits under the target clone's human identity, not `fleet` (#188). Commits carry `Agent-Assisted: yes` in place of an AI co-author trailer, and CI refuses a commit with an AI author, committer or co-author trailer (`scripts/check-commit-identity.sh`, #204).

### Upgrade notes

- **A fleet target clone needs a git identity.** Launch refuses with `launch-identity-missing` when the clone has no `user.name` and `user.email`.
- **Projects that use the CI checks** need `.claude/settings.json` with `"attribution": {"commit": "Agent-Assisted: yes"}`, or Claude Code adds a `Co-Authored-By` trailer that `check-commit-identity.sh` refuses.
- **All keys are opt-in.** A target without `integrationBranch`, `autoMerge` or `reviewers`, and a manifest without `review`, behave as in 0.4.0.

### Known issues

- **The stamp check does not re-run when the stamp comment is posted.** A `[READY]` PR whose check ran before its stamp stays red until the check is re-run (`gh run rerun`).
- **Fleet does not re-dispatch a PR whose CI is red.** The coordinator handles it.
- **A coordinator who finishes a package by hand** must remove `agent-ready` first, or the daemon relaunches a worker into the same worktree.
- **#205, #206 and #207 carry `Co-Authored-By` trailers** in `development` history. Their branches were cut before #204 landed. The check runs over a PR's own commits, so it does not flag them.
- **One worker was denied `git add` and `git commit`** while both were on its allow list (HV, #187). The cause is not known.
- **Windows hosts** for `fleet` (#148).
- **The secret scan runs in CI on Linux. Run locally, it works only on Linux x64.** `scripts/check-secrets.sh` pins the `linux_x64` gitleaks archive. On macOS and Windows it refuses, or the binary does not execute, so `bash scripts/test.sh` ends `FAILED` there (`check-secrets`, `gate-h-hardening`, `v0-gate`). Neither plugin ships or calls the scanner; this affects contributors to this repository, not plugin users.

## agentic-work-packages 1.6.0, fleet 0.4.0 — preview (2026-11-16)

This is a preview. The code is new, and parts of it have not been verified on a real machine. Report problems as issues on `nodots/nodots-orchestrator` with the label `feedback:edi`.

### Supported platforms

| Component | macOS | Linux | Windows |
|---|---|---|---|
| `agentic-work-packages` skill (epics, packages, `SCOPE.json`) | yes | yes | yes, not tested |
| Hooks: `enforce-scope.js`, `require-handoff.js`, `standards-preamble.js` | yes | yes | yes, not tested |
| Scripts: `check-standards.js`, `stamp.js` | yes | yes | yes, not tested |
| `fleet` runtime (`fleet cycle`, `fleet daemon`) | yes | yes | **no** |

`fleet` runs only on macOS and Linux. It calls `bash` for `sync-cells.sh` and `assign-cells.sh`, reads process start times with `ps -o lstart=` (`src/exec.js`), and signals process groups with `process.kill(-pid)`. None of these work on Windows. On Windows, work packages by hand in Claude Code; a coordinator on macOS or Linux runs the fleet.

### What is in this release

Since agentic-work-packages 1.5.0 and fleet 0.3.0:

- **Standards manifest (program S).** A repository declares its check commands and rules in `.claude/standards.json` (#132). A SessionStart hook prints the repository's preamble (#131). The worker contract and the cell-worker agent read the manifest (#133). `fleet standards init` drafts a manifest (#144). Launch requires a valid manifest and gives the worker its checks and lane rules (#149). The eval runner's `lint` check runs the manifest (#136). Gates: SV0 (#135), SV1 (#150).
- **Operator isolation (program S, S2.1).** Workers run with `--setting-sources project,local` (`isolateWorkers`, default on). Launch refuses with `hooks-missing` or `plugin-missing` when the target's `.claude/settings.json` does not provide the worker hooks or a plugin the manifest declares (#168).
- **Instruction-file guard (program S, S2.2).** With `isolateWorkers` on, launch refuses with `instructions-leak` when an ancestor of the worktree holds `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md`. Claude Code loads those files from each ancestor of the working directory, so a worktree under the home directory would read the operator's `~/.claude/CLAUDE.md` as a project file (SV2 run 1, #129). The dry run and `fleet doctor` report the same check on `worktreesDir` (#170).
- **Verify queue (program K).** `targets[].verify` and `[VERIFY]` PRs (#106), `cell:awaiting-lab` (#104), the verify stage: one run in flight, stamp or re-dispatch (#112), `verify.kind: manual` (#115).
- **fleet daemon.** Cycles on an interval and on worker exit, for several programs (#111).
- **Fleet fixes.** A cycle acts only on its epic's packages (#110, #95). Adoption commits and pushes the lane (#109). A worker that dies without an exit file is an alarm (#114). `sync-cells` matches a PR title by the bounded package ID (#142).
- **Hooks.** `require-handoff` exempts `develop` (#151).
- **Docs.** Developer guide (#167) and coordinator cheat sheet (#152).

### Known issues

- **`worktreesDir` must be outside the home directory** when `isolateWorkers` is on. A fleet config with `worktreesDir` under the home directory is now refused with `instructions-leak` (S2.2, #170). Move it, for example to `/srv/fleet-worktrees` on Linux or `/Users/Shared/fleet-worktrees` on macOS.
- **SV2 (#129) has not passed.** The scope hook under `--setting-sources project,local` has not been verified on a real machine.
- **A target needs its own `.claude/settings.json`.** Under isolation, allow rules and plugins from user settings do not apply. Without project allow rules for `gh` and `git`, a worker cannot read its issue, commit or open a PR, and parks with a `BLOCKER.md`.
- **Four fleet fixture suites fail on macOS** (`adoption`, `standards-isolation`, `standards-launch`, `sv1-standards-gate`). Each failing assertion reads the claude stub's argv file right after the detached launch. CI on Linux passes.

### Install (Windows)

1. Install Git for Windows, Node.js 22, the GitHub CLI and Claude Code.
2. `gh auth login`, then `claude auth login`.
3. In Claude Code:
   ```
   /plugin marketplace add nodots/nodots-orchestrator
   /plugin install agentic-work-packages@nodots-plugins
   ```
4. Read `docs/developer-guide.md` and the cheat sheet at `plugins/agentic-work-packages/skills/agentic-work-packages/references/cheat-sheet.md`.

Updates arrive only when the plugin version changes. Merges to `development` without a version bump do not reach installed copies.
