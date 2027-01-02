# fleet

Coordinator runtime for the `agentic-work-packages` plugin. One command, one
pass:

```
fleet cycle --apply
  lock → sync-cells.sh --apply → promote → assign-cells.sh --apply → reap → verify → review → rework → red CI → merge → ready → launch → epic → report → unlock
```

- **sync** derives every `cell:*` label from branches, PRs and `BLOCKER.md`
  (the plugin's script; fleet reads its state through `--emit-state`). It runs
  with `--epic <epic>`, so only the config's epic's packages are derived. An
  open PR that is not `[VERIFY]:`, has no current `VERIFIED` stamp and no
  `BLOCKER.md` on its branch derives `cell:active`, reason
  `PR #<n> open, no current VERIFIED stamp`: the package holds a WIP slot and
  is never left at `cell:queued` while its PR is open.
- **provenance**, right after sync, only with `coordinators` set (see
  [Coordinators](#coordinators)): a package whose `agent-ready`, `cell:*` or
  `worker:*` label was applied by another account is held out of every later
  step.
- **promote** adds `cell:queued` to an `agent-ready` package once every
  `dependsOn` branch has a merged PR.
- **assign** hands the epic's queued packages to worker ids as `worker:<id>`
  labels, within the WIP cap and the contract-change holds (the plugin's
  script).
- **launch**, for each queued package owned by a local worker id: a git
  worktree on the package branch, the issue's `SCOPE.json` committed as
  `<ID>: scope`, a plain push as the claim, then a detached
  `claude -p … --permission-prompts none --max-budget-usd …` in the worktree.
  The scope commit, and the `<ID>: scope re-cut` of an adopted worktree, are
  made under the human identity configured in the target clone
  (`git -C <localPath> config user.name` and `user.email`), as author and
  committer. Fleet never makes one up: a clone with either value empty is
  refused `launch-identity-missing`, in the dry run as in the applied cycle,
  and the alarm names the clone and the two `git config` commands that fix it.
  Before any of that, launch refuses a target with no enabled CI workflow
  (`launch-ci-disabled`), no workflow run on its default branch inside
  `ciMaxAgeDays` (default 14; `launch-ci-stale`), or CI state it cannot read
  (`launch-ci-check-failed`). A package on the `cheapest` tier with no
  `execution.verifiedBy` is `unlaunchable`. Blast radius is not checked.
  A target whose changes are verified outside GitHub Actions declares
  `"ci": { "gate": "external", "verifiedBy": "..." }` in `fleet.config.json`;
  launch then skips the GitHub Actions check for it, tells the worker what
  verifies its work, and records the gate on the session and in the report.
  `verifiedBy` is required with `external`, so the exemption is never silent.
  A target whose verifier admits one run at a time also declares
  `"verify": { "kind": "lab-runner", "url": "http://127.0.0.1:<port>", "suite": "<id>" }`.
  `url` must be loopback, `suite` must match `^[A-Za-z0-9_-]+$`, and `ci.gate`
  must be `external`; anything else is a config error. A target verified by a
  person or a script outside fleet declares `"verify": { "kind": "manual" }`
  instead: it needs no `url` (one is refused, since nothing is requested), and
  `suite` is optional. The worker prompt is the same for both kinds; it names
  the suite, so set one (without it the prompt reads `suite undefined`).
  A worker on that target opens its PR titled `[VERIFY]: <id>`, never
  `[READY]`. It does not run the verifier, claim any lock it uses, or post a
  `VERIFIED` stamp, and it pastes into the PR body the selection its target's
  tooling lists, as `ci.verifiedBy` describes.
- **reap** classifies finished sessions: PR ⇒ movement; `BLOCKER.md` with a
  known Kind ⇒ parked for the coordinator; silent or failed ⇒ escalate one
  model tier up, up to `maxEscalations`. A package whose issue lacks
  `agent-ready` is not re-dispatched by any of these (unpark, verify or review
  failure, escalation, relaunch): the request is held, reported under
  **Held**, and goes ahead in the first cycle after the label is back. To
  finish a package by hand, remove `agent-ready` first. A PR belongs to a package only when
  its head branch equals the package branch (title and body are ignored). A
  parked session whose blocker is removed is relaunched only if the package
  has no PR in any state; otherwise it is closed as `pr`. A running session
  whose process is gone and which left no exit file was killed from outside
  (the launcher's wrapper writes the exit file on every exit it survives): it
  is reaped as `vanished`, relaunched at the same attempt under alarm
  `worker-vanished` (package, pid, how long it lived, log size), and is not
  movement, so the no-movement streak still rises. A session reap killed on
  timeout is not vanished; it escalates as `timeout`. A second vanishing of the
  same package within `sessionTimeoutMinutes` holds it with
  `worker-vanished-repeat` and launches nothing; like `escalation-cap`, the
  hold stays until the coordinator acts. A worker whose CLI could not
  authenticate (its result is an API error on the first turn, at no cost, about
  authentication) is reaped as `auth`: alarm `worker-auth` names the host, the
  fleet is **latched**, and after `fleet resume --reason <text>` the package is
  relaunched at the same attempt and tier, with no escalation counted.
- **verify** runs for each target with `verify`, after reap and before launch,
  and keeps one verifier run in flight per target (`src/verify.js`):
  - A run recorded in `state.json` (`verify.<repo>.inFlight`) is read with
    `GET <url>/runs/<id>`. Unfinished, it is left; it counts as live, so
    waiting on it never raises the no-movement streak.
  - With nothing in flight, the next `cell:awaiting-lab` PR is posted with
    `POST <url>/<suite>/verify {"pr": n}`: gates (`V<n>`) first, then packages
    whose `dependsOn` all merged, then the oldest. A PR is skipped at the head
    its last run failed or was refused at.
  - Pass (`exitCode` 0, `verify.reverted` true, `verify.headSha` a full
    40-character sha equal to the PR head): a `VERIFIED: lab-impacted @ <sha>`
    comment with a summary of the run, then `[VERIFY]:` is retitled
    `[READY]:`. Movement `verified`.
  - Fail (`exitCode` not 0): the summary is commented on the PR and the
    package's worker is re-dispatched at the same tier with reason
    `verify-failed: <first unexpected test>`. It counts toward
    `maxEscalations`; at the cap the package is held with `escalation-cap`.
  - A head that moved since the POST discards the result (`verify-stale`);
    the PR is posted again next cycle.
  - A 409 `a run is already going` is retried next cycle. Any other 409 is
    commented on the PR, raises `verify-refused`, and the next PR is tried.
  - `verify.reverted` not true raises `verify-not-reverted` and **latches the
    fleet**: nothing launches or verifies until `fleet resume --reason <text>`.
  - An open `[READY]:` PR on a verify target with no stamp at its head (a push
    after the stamp) is retitled `[VERIFY]:` and queued again. A `[VERIFY]:` PR
    with a stamp at its head is retitled `[READY]:`.
  - When the target's PR list fails (`pulls-failed`), the stage skips the
    target and keeps the record.
  - `verify-unreachable` and `verify-pr-missing` (the record is kept),
    `verify-refused`, `verify-not-reverted`, `verify-bad-sha`, `verify-post-failed`,
    `verify-write-failed` and `verify-redispatch-failed` make the cycle an
    alarm. `verify-stale` does not.
  - A dry run makes no POST, comment or title edit; it reports what it would
    do. `fleet launch <issue>` runs no verify stage.
  - A `manual` target makes no request and keeps no run in flight. The stage
    reports its `cell:awaiting-lab` PRs as `queued`, in the order above; only
    a failed title edit (`verify-write-failed`) can alarm. Its waiting PRs count as live for the streak, so a
    fleet waiting on a person does not latch. The outside verifier comments
    `VERIFIED: <suite> @ <full head sha>` and retitles `[READY]:`; a stamp
    without the retitle is retitled by the stage, as for `lab-runner`. Either
    way the PR leaves the queue.
- **review** runs after verify and before launch, for a config with
  `reviewers` (`src/review.js`; see [Review](#review)). Each
  `cell:awaiting-reviewer` PR gets one reviewer in flight, read-only in a fresh
  worktree at its head. A pass posts `REVIEWED: <name> @ <sha>`; a fail
  comments the findings and re-dispatches the worker.
- **progress hold**, before a review failure is re-dispatched (`src/progress.js`;
  see [The progress hold](#the-progress-hold)): a package whose reworks stop
  converging loses `agent-ready` and is held for a person instead of sent back.
- **rework** sends a worker back on a person's `REWORK:` marker; see
  [Rework requested by a person](#rework-requested-by-a-person).
- **red CI** (`src/red-ci.js`) sends a worker back, at the same tier, when a
  required check fails at the head of its `[READY]:` PR, with a `VERIFIED`
  stamp or without, and no required check is pending (on a branch with none required, every check
  counts; the stamp check never does). The reason is `ci-failed: <check> failed
  at <head> (run <id>, step <name>); fix it on PR #<n>`. Once per head, and it
  counts toward `maxEscalations`. With no session record on this machine it
  raises `ci-redispatch-failed`. The Review section notes `ci-rework`.
- **merge** runs only for a target with `autoMerge`; see
  [The merge stage](#the-merge-stage).
- **ready**, after merge and before launch, only with `readyForReview: true`
  (`src/ready.js`; see [Ready for review](#ready-for-review)): each open PR
  against a target's base ref gets the `ready-for-review` label when a person
  is its next step, and loses it otherwise.
- **epic**, on a full cycle only, brings the epic body's fleet-owned lines and
  regions up to date under `--apply`, and in a dry run prints the change it
  would make; see [The epic body](#the-epic-body).
- **report** posts one Movement / Exhaustion / Alarm comment on the epic, with
  a marker so a re-post is a no-op, and keeps the no-movement streak that
  latches the fleet after `noMovementLimit` cycles. For a config with a verify
  target the counts add `awaiting-lab` and `verifying`; for a config with
  `reviewers`, `awaiting-reviewer` and `reviewing`, and the report has a
  Review section. Every other report is unchanged.

A cycle acts on one epic: the packages whose header line says
`**Part of** #<epic>`, the same rule `sync-cells.sh --epic` applies. Other
programs in the same host repo are neither synced, promoted, assigned nor
launched: fleet passes `assign-cells.sh` the epic's open packages through
`--state`, so the WIP cap counts only the epic's in-flight packages.
`fleet doctor` prints how many open packages in the host repo belong to the
epic and how many do not. One limit follows:

- A `dependsOn` branch that belongs to another epic is never seen as merged,
  because promotion reads merged branches from the epic's sync state. Keep
  dependencies inside the epic.

No daemon. State is the tracker plus `<stateDir>/state.json` (sessions,
dispatch history, streak), written atomically. A crash mid-cycle is recovered
on the next pass from the tracker and the worktrees.

Running a cycle from a supervisor requires the workers to outlive it. Under
systemd, set `KillMode=process` on the unit: the default
`KillMode=control-group` kills every worker a `Type=oneshot` cycle launched as
soon as the cycle exits, and each later cycle reports `worker-vanished`.
`DAEMON.md` has a complete unit.

## The epic body

Fleet keeps the epic current, not only its labels (epic #460, decisions T-D1
to T-D7). `src/epic-body.js` computes the change as a pure function, and the
cycle's epic stage (`src/cycle.js`, `epicStage`) reads, guards and writes it.

**The rule (T-D1).** The runtime edits an issue body only in three fleet-owned
places of the epic body, never a package issue body, and every other byte of
the epic body stays as it was:

1. a checklist line `- [ ] #<n> · …`, which becomes `- [x] #<n> · …` when
   `<n>` is a package of this epic and is `cell:merged`;
2. the lines between a line that is exactly `<!-- fleet:progress -->` and a
   line that is exactly `<!-- /fleet:progress -->`;
3. the lines between a line that is exactly `<!-- fleet:settings -->` and a
   line that is exactly `<!-- /fleet:settings -->`.

A marker counts only when it is the whole line; trailing whitespace and a CR
are allowed. A marker inside other text is text. Fleet never inserts a
marker, and it never edits a `SCOPE.json` block.

**Checking, never unchecking (T-D2).** Only a line that starts exactly
`- [ ] #<n> ·` is touched. Fleet checks it and never unchecks a line: a person
may check one by hand for a package dropped or folded into another, and a
reverted package is re-cut as a new package with a new line.

**Concurrency (T-D3).** GitHub has no conditional update for an issue body, so
the guard is two reads:

1. The cycle reads the body and renders the new one. If they are identical, it
   makes no call.
2. Immediately before `gh issue edit <epic> --body-file -` it reads the body
   again. If the two reads differ, it writes nothing, notes `epic-body-raced`,
   and tries again next cycle.

**The window.** A person's edit that lands between the second read and the
write is lost. The window is one `gh` round trip. It is accepted: edit the
epic between cycles, or check your edit after the next cycle.

**When (T-D4).** Under `--apply`, on a full cycle only: after the state is
saved and before the notices and the report. An early return (`locked`,
`latched`, a sync or issue-read failure) skips it. A failed read, re-read,
render or edit, or a new body over 65,536 characters, raises the alarm
`epic-edit-failed`, whose detail names which. Nothing is written, and the
pending progress lines are kept. The code ends in `-failed`, so a cycle with no
movement is an alarm; the exit code is unchanged. A dry run reads the body,
edits nothing, and lists each would-be change in the text report as
`epic: …` lines.

**Progress lines (T-D5).** Each line in the progress region is

```
- <YYYY-MM-DD HH:MMZ> · <key> · <one-line text>
```

- a cycle with movement: key = the cycle id, text = the report's one-line
  summary (`report.summarize`);
- a cycle that latched: key = the cycle id, text = the latch reason;
- each `fleet resume`: key = `resume@<at>`, text = `resumed: <reason>`.

A gate package's merge is a movement line. An alarm or exhaustion cycle adds
no line. Text is one line: CR and LF become spaces, and `<!--` and `-->` are
escaped. Pending lines live in `state.epicPending` until an edit puts them in
the region, so a race, a failed edit or an overwritten region is repaired next
cycle; a key already in the region is not appended again, and a dry run never
changes the queue. Existing lines are never rewritten. Past 200 lines, the
oldest are replaced by one line,
`- … <k> earlier lines: see the fleet-cycle comments`.

**Settings region (T-D6).** Rendered from the loaded config and replaced whole
when it differs: `wipCap`, `noMovementLimit`, the workers as `<id> (<mode>)`,
each target's `integrationBranch` and `autoMerge`, and under `notify` only the
names of the configured channels, never a server, topic, URL or token.

**Markers absent or invalid (T-D7).** A region with no start or no end marker
gets the note `epic-region-missing:<name>`; one with a duplicate whole-line
marker, or its end before its start, gets `epic-region-invalid:<name>`. That
region is skipped; the checklist and the other region still apply. To have a
region kept, add the marker pair to the epic: the epic template
(`references/epic.md`) carries both pairs.

## Install

```bash
claude plugin marketplace add nodots/nodots-orchestrator
claude plugin install fleet@nodots-plugins
```

Requires `agentic-work-packages` ≥ 1.4.0 beside it (same marketplace), `git`,
`gh` authenticated to the host and target repos, and `claude` ≥ 2.1.259 (for
`--permission-prompts`).

## Use

```bash
cp "$PLUGIN/fleet.config.example.json" fleet.config.json   # edit for the program
node "$PLUGIN/bin/fleet.js" doctor
node "$PLUGIN/bin/fleet.js" cycle            # dry run
node "$PLUGIN/bin/fleet.js" cycle --apply    # one pass
node "$PLUGIN/bin/fleet.js" status
node "$PLUGIN/bin/fleet.js" resume --reason "reviewed the last three reports; queue is real"
```

`skills/fleet/SKILL.md` tells a coordinator Claude session how to drive it and
what each alarm asks for.

## The fleet UI

`fleet ui` serves the fleet UI to the person at this machine. It is
`bin/fleet-ui.js` with its arguments passed through unchanged, so
`fleet ui --help` prints the same usage as `node bin/fleet-ui.js --help`.

```bash
node "$PLUGIN/bin/fleet.js" ui                                  # ./fleet.config.json, a free port
node "$PLUGIN/bin/fleet.js" ui --config fleet.config.json --port 8080
node "$PLUGIN/bin/fleet.js" ui --peer owner/other-fleet#270@their-login
node "$PLUGIN/bin/fleet.js" ui --drop /srv/fleet-drop/lab#lab
```

- **Start.** It binds `127.0.0.1` only and prints one URL on stdout:
  `http://127.0.0.1:<port>/#token=<token>`. `--port 0`, the default, picks a
  free port. Config is each `--config`, else `FLEET_CONFIG`, else
  `./fleet.config.json`, unless a `--peer` or `--drop` is given. Stop it with Ctrl-C.
- **Token.** Each start makes a new token. The page moves it from the address
  bar to `sessionStorage` on load, and every `/api/` request sends it as a
  bearer token; a request without it gets a 401.
- **Now** is the first view and the default: each fleet's status in plain
  lines, what needs you, what runs, and what changed since you last looked,
  across all fleets.
- **Actions.** `dry-run` (`cycle --json`), `cycle` (`cycle --apply --json`),
  `resume` (`resume --reason`), `stop` for one issue (`stop <issue> --apply
  --reason`), and the unblock wizard's preview and apply
  (`unblock apply ... [--apply]`, see [Unblock](#unblock)). Each runs the fleet command as a child process, one per fleet at
  a time; a second request while one runs is a 409 naming the running one. Each
  finished action is appended to `<stateDir>/ui-actions.jsonl`. A preview is a
  dry run and takes no turn.
- **PR actions.** On a package's own PR, each behind a confirm dialog and at
  the head you saw: **Merge** (`gh pr merge --merge --match-head-commit`),
  **Rerun failed checks** (`gh run rerun --failed`) and **Send back to worker**
  (your note and a `REWORK` marker as a PR comment; the next cycle
  re-dispatches). Merge needs a ready PR against the target's base branch with
  every check passed and no live worker. Merge and Rerun refuse a fork's PR.
  All three refuse when the head has moved.
- **Peers.** `--peer <owner/repo>#<epic>[@<account>[:<login>,...]]` adds
  another machine's fleet, read-only, from GitHub under `<account>`. Its
  actions are refused with a 403 and nothing runs.
- **Drop fleets.** A fleet on a machine that takes no inbound connection
  pushes a snapshot by sftp; [DROP.md](DROP.md) sets it up. `--drop
  <dir>[#<label>]` (repeatable) adds that fleet, read-only, from
  `<dir>/snapshot.json`, with no network call. Its id is `drop-<label>`, else
  `drop-<dir basename>`. Its actions are refused with a 403 and nothing runs.
  A snapshot older than `FLEET_DROP_STALE_MINUTES` (default 30) is marked
  stale.
- **What it never does.**
  - It does not host. `--host` is refused with exit 64; the server binds
    `127.0.0.1` only.
  - It does not act on a peer. Every action route answers a peer with a 403.
  - It does not merge unless you press **Merge**. Its `cycle` action runs the same cycle as
    `fleet cycle --apply`, so a target with `autoMerge` is merged by that
    cycle, as it would be from the command line.
  - It does not unpark a parked session by itself. Its `cycle` action runs the
    same cycle, which may unpark one, as it would from the command line.

## Unblock

`fleet unblock` takes a coordinator through the fleet's blocked work, one item
at a time, and applies the chosen decision as a plan of steps.

```bash
node "$PLUGIN/bin/fleet.js" unblock list                     # the items, * marks the recommended option
node "$PLUGIN/bin/fleet.js" unblock list --json
node "$PLUGIN/bin/fleet.js" unblock apply --item ask:N3.4-a --option b --note "why"            # dry run: the plan
node "$PLUGIN/bin/fleet.js" unblock apply --item ask:N3.4-a --option b --note "why" --apply    # take it
```

**Items**: the latch first, then gates (`execution.pattern` `gate-verify`), then the oldest:

| Source | Item id | Options |
| --- | --- | --- |
| The fleet's state is latched (`state.json` `latched`, what `fleet cycle` refuses on), whether or not the newest cycle record holds a `latched` alarm | `latched` | **Resume** (`fleet resume`, the note its reason, required; recommended), **Stay latched**. When every package is merged the item says the fleet is finished, carries `complete`, and recommends **Stay latched**. |
| A parked session's `BLOCKER.md` (the worktree root, or `.agentic/cells/<branch>/`), one item per ask under `## The ask` | `ask:<ask id>` | the ask's own `(a) … (b) …` or `(options: x \| y)`, then **Keep parked**. An option whose text starts with hold, wait or defer, or with keep or leave and names the package parked, blocked or held ("hold VN3 until the five merges land", "wait for #878 and #871 to merge, then …"), is a hold. The recommendation names its option (`(b)`, or the option it starts with); it is preselected. An ask whose options cannot be parsed shows its raw text, says "options not parsed", and takes a free-text decision in the note; no option is invented. |
| A decision alarm in the newest cycle record | `alarm:<code>#<issue>` | `escalation-cap`: raise `maxEscalations` by one, re-cut as a new package (by hand; the issue is linked), hold; re-cut recommended. `no-progress`: re-add `agent-ready` (the cause in the note), hold. `label-foreign-actor`: re-apply the label from this account, or remove it; remove recommended. `blocker-overdue`: go to the package's ask. A `latched` alarm is the `latched` item's. |
| Any other open alarm in the newest cycle record that `src/alarm-catalog.js` queues (all but `locked`, `wip-cap`, `no-movement`, `notice-failed`) | `alarm:<code>#<issue>`, or `alarm:<code>` with no issue | hold (with an issue only: removes `agent-ready` and `cell:queued`), acknowledge, keep. The catalog names the recommended one, and gives the item its `kind`, `meaning` and `action`. |
| A held package: open, in the epic, without `agent-ready`, not merged, and no other item's | `held:<issue>` | add `agent-ready` now, keep held. Its dependency line and `dependsOn` branches are shown; add is recommended once every dependency has merged. |

An item is left out once the epic carries its record with an option that is
not a hold; a recorded hold leaves it listed. A parked session whose `BLOCKER.md` is gone is not an item: the
next cycle unparks it. A parked session whose package is merged is not one
either: the next cycle closes it.

**Permissions.** `unblock apply --item ask:<id> ... --allow <rule>` (repeatable)
adds a rule to the package's allow list with the answer. It takes an ask item
and a rule derived from that package's refused commands; anything else exits 64
and writes nothing.

**Steps.** `apply` prints the plan as JSON and writes nothing; `--apply` takes
the steps in order under the cycle lock (exit 79 while a cycle holds it), and
the first that fails stops the plan (exit 1). The report lists the steps that
ran, with their results, and the steps not run. No step is retried or replaced
by another method.

- **record**, always: one comment on the epic,
  `<id> decided (coordinator <login>, <date>): <option>. <note>`.
- **unpark**, on deciding a blocker's last open ask with an option that is not
  a hold: `git rm` the `BLOCKER.md`
  in the package worktree, a commit of that path alone, and a plain push of the
  branch (no `--force`, no `--no-verify`). An untracked `BLOCKER.md` is
  deleted, with no commit and no push.
- **rework**, after the push, when the package has an open PR:
  `REWORK: <login> @ <pushed head sha>` on it. Without it, the next cycle closes
  an unparked package that has a PR as `pr` and never re-dispatches it.
- **label**: add (or remove) one label on the package issue.
- **config**: set one key of the config file through the UI's config-save path
  (validated, the old file kept as `<file>.bak-<time>`).
- **resume**: `fleet resume`, the note its reason.
- **manual**, in the plan of an option whose text asks for a lane change
  (`allowedPaths`, `SCOPE.json`, re-cut or widen): "re-cut the lane in
  #<issue>'s `### SCOPE.json` before the next cycle; this wizard does not edit
  issue bodies", with the issue's URL. Nothing is run for it.

A hold (**Keep parked**, **Hold**, **Keep held**, **Stay latched**, or an ask's
own hold option) records the decision and changes nothing else: no unpark, no
manual step. Exit: 0, 1 a step failed or no such item, 64 usage
(an unknown option, a note missing where one is required), 70 a read failed,
79 a cycle holds the lock: the report's `locked` names the holder
(`cycle <pid>@<host> started <time> still holds the lock`), and nothing is
written.

**The wizard.** The fleet UI's app bar shows **Unblock**, with the count, on a
fleet with blocked items. It opens a stepper with one step per item, then
**Run cycle**. Each step shows the source, the `BLOCKER.md` header fields, the
question, the options as radio buttons (the recommendation preselected and
labelled), decide-by and cost-of-waiting and a note. **Preview** (the dry run) and
**Apply** (enabled once a preview of the same choice succeeded) sit in the
dialog footer beside Back, Next and Close. An applied step shows the comment
URL, the commit and the REWORK URL. **Next** on a step not applied asks
"<id> is not applied; continue without applying?"; continuing labels the step
*skipped*. **Run cycle** is disabled while no item is applied, and while the
fleet is latched and the latch has not been resumed ("the fleet is latched;
resume it first"). **Apply** runs in the background: the step is queued and the
wizard moves to the next open one. One apply is sent at a time, and closing the
wizard does not stop the queue. While a cycle holds the lock, the step says
"Waiting for <holder> to end" and the apply is sent again every 5 seconds for
at most 15 minutes, then shows "Not applied" with **Retry**. **Run cycle** waits
the same way, except for a cycle that began after your last apply: that one
acts on your decisions, and no second cycle is sent. After each apply the list
is read again, and a step whose item is gone says "no longer blocked". On a
finished fleet the latched step offers **Close fleet**. The lock is read, without taking it, by `GET /api/fleets/:id/unblock` and by
`GET /api/fleets/:id/packages`, which the UI polls every 30 s: `lock` is
`{ held: false }` or `{ held: true, holder, reason }` (`null` for a peer's
unblock list). The list is read in the
server (`GET /api/fleets/:id/unblock`); preview and apply are
`fleet unblock apply` run by the action runner (`POST .../unblock/preview`,
`.../unblock/apply`), logged in `ui-actions.jsonl`. For a peer the wizard is a
guide only: a drop fleet's decision alarms are shown, and Preview, Apply and
Run cycle are disabled with the reason; the POST routes answer 403.

### The journal and the inbox

`<stateDir>/events.jsonl` is an append-only record of each exception: a cycle
writes `raised` and `cleared`; a decision writes `answered` (`acknowledged` for
a hold), then `applied` or `failed`. A dry run writes nothing. A failed write
stops nothing and is in the cycle's JSON report as `journalError`. Fleet does
not prune the file.

```bash
node "$PLUGIN/bin/fleet.js" journal [--json] [--limit <n>] [--issue <n>] [--since <iso>]
```

When a package is dispatched again, the worker's prompt names each decision
answered since its last attempt: the option, the note, who decided and when.

The UI server reads them at `GET /api/inbox[?fleet=<id>]`, every fleet's items
in one list (the latch, gates, then the oldest), and
`GET /api/fleets/:id/journal?limit&since&issue`. `GET /api/activity?since=<iso>`
is what happened across fleets, from their cycle records and journals. The Now
view uses the inbox and the activity read.

## Configuration

`fleet.config.example.json` lists every key; `docs/developer-guide.md` has the
full table and `src/config.js` the validation. [`CONFIG.md`](CONFIG.md) covers
the config layers, the user file `~/.config/fleet/defaults.json` and the merge
rule per key; `fleet doctor` prints each setting and its layer. The keys below decide which
accounts fleet trusts, which PRs it hands to a person, and how much of the
host repo it reads:

| Key | Default | Meaning |
|---|---|---|
| `coordinators` | absent (`[]`) | GitHub logins trusted to apply `agent-ready`, `cell:*` and `worker:*`. A package carrying one of those labels from any other account is held (see [Coordinators](#coordinators)). Absent or `[]` turns the check off: fleet trusts those labels from any account, and `fleet doctor` warns. Logins compare case-insensitively; a login listed twice, an empty one or a non-array is a config error. Fleet's own `gh` login must be in the list. |
| `programLabel` | absent | the label every package of the program carries, such as `program:payments`. The cycle, its sync, `fleet doctor` and `fleet ui` read only the issues carrying it, so a host repo with thousands of issues costs what the program costs. Absent, they list every issue in the host repo, and a repo past `FLEET_PAGE_LIMIT` (1000) issues fails the read. PRs are read by each package's head branch either way, never by listing a repo's PRs. |
| `forge` | discovered | where the host repo and each target (`targets[].forge`) live: `{ "type": "github" }` or `{ "type": "gitea", "url": "https://git.example.com" }`. See [Gitea](#gitea). |
| `readyForReview` | `false` | each cycle labels `ready-for-review` the open PRs a person is the next step on, and takes the label off the others (see [Ready for review](#ready-for-review)). Off, the stage does not run and no label is written. |
| `notify` | absent | sends a desktop notice and an ntfy message for each new alarm, parked package and latch (see [Notices](#notices)). Absent, nothing is sent and no `notified.json` is written. |

## Notices

With a `notify` block, every `fleet cycle --apply` sends one notice per new
event on each channel: to this machine's desktop and to an
[ntfy](https://ntfy.sh) topic, which a phone can subscribe to.

```json
"notify": {
  "desktop": true,
  "uiUrl": "http://127.0.0.1:4310/",
  "fleetId": "fleet.config",
  "ntfy": { "server": "https://ntfy.sh", "topic": "acme-fleet-7f3a", "tokenEnv": "FLEET_NTFY_TOKEN" }
}
```

| Key | Meaning |
|---|---|
| `desktop` | `true` sends a desktop notice: `osascript` on macOS, `notify-send` elsewhere. Default `false`. |
| `ntfy.server`, `ntfy.topic` | an `http(s)` server and a topic (`[A-Za-z0-9_-]`, 1 to 64 characters). The message is a POST to `<server>/<topic>`. |
| `ntfy.tokenEnv` | the name of the environment variable that holds the ntfy access token (`[A-Z_][A-Z0-9_]*`). Optional; absent, the POST has no `Authorization`. |
| `uiUrl` | the fleet UI's address. A notice links to it, with the view and the fleet in the fragment. Absent, a notice has no link. |
| `fleetId` | the fleet's id in the UI: the config file's name without `.json`. The config does not know its own file name, so it is set here. |

A `notify` block must turn on at least one channel, and an unknown key fails
the config.

**Events.** The cycle is the only source. At every return after it takes the
lock, it computes the events that hold now:

- `alarm:<code>:<issue or ->` for each alarm in the report, except `locked`,
  `latched`, `wip-cap`, `no-movement` and `notice-failed`;
- `parked:<issue>` for each session parked on a `BLOCKER.md`;
- `latched` while the fleet is latched.

**Once per event and channel.** `<stateDir>/notified.json` (0600) records, for
each event, which channel has sent it. A channel is sent only while its flag is
unset, so a failed desktop notice is retried on the next cycle without a second
phone message. A full cycle removes the events that no longer hold, so an event
that comes back is noticed again; a cycle that returns early only adds events.
A dry run sends nothing and writes nothing. Every send is in the report's
`notices` as `{ key, channel, ok, error }`; a failed one raises `notice-failed`,
which is never itself noticed and does not change the cycle's exit code.

**The token.** The token is read from the variable `tokenEnv` names, and a
token outside `[A-Za-z0-9_.-]` is refused. curl reads it on stdin
(`--config -`), never from its argv, and it is never written to state, a cycle
file or the report. curl runs without a shell, the body goes as `--data-raw`
(a body starting with `@` is text, not a file), and CR and LF are removed from
every header value.

**The link.** An alarm or the latch links to `<uiUrl>#view=alarms&fleet=<fleetId>`,
a parked package to `#view=board`. The link carries no UI token, so opening it
in a new tab asks for the token again: the one `fleet ui` printed when it
started. `fleet ui --port 0` picks a new port on each start; give it a fixed
`--port` for links that keep working.

## Workers in tmux

`"workerTerminal": "tmux"` in the config starts each local worker the cycle
launches in a tmux window you can open, read and type into. The default,
`"detached"`, starts a background `claude -p` with no terminal. With `tmux`,
`loadConfig` runs `tmux -V` and fails the config when it does not run; set
`bins.tmux` or `TMUX_BIN` to name the binary. `fleet claim` always starts a
detached worker.

**The `fleet` socket.** Workers run in fleet's own tmux server, `tmux -L fleet`
(`FLEET_TMUX_SOCKET` overrides the name), started with `-f /dev/null`, so
your `~/.tmux.conf` does not apply and your own tmux sessions are not touched.
Each config gets one session, `fleet-<10 hex of sha256(stateDir)>`, and each
worker one window in it, named for its package id. The record in
`<stateDir>/state.json` keeps the socket and the window as
`terminal: { kind: "tmux", socket, target }`.

**`fleet attach`.** One command reaches a running worker:

```bash
node "$PLUGIN/bin/fleet.js" attach N0.4           # by package id
node "$PLUGIN/bin/fleet.js" attach 449            # or by issue, 449 or #449
node "$PLUGIN/bin/fleet.js" attach N0.4 --print   # print the tmux command, run nothing
```

It reads the state and picks that package's latest record (by `startedAt`),
then runs `tmux -L <socket> attach -t <target>` in your terminal. `--print`
prints that command and exits 0. It refuses, and runs no tmux, when:

| Exit | Why |
|---|---|
| 64 | no session for that id or issue, or bad arguments |
| 65 | the worker was launched detached: `<id> was launched detached; set workerTerminal: "tmux" for new launches` |
| 66 | the worker is not alive: its pid is gone, or the pid is now another process (`procStart` differs) |
| 69 | the tmux binary does not run |

From inside another tmux, tmux refuses a nested attach; run it from a plain
terminal, or run the `--print` command with `TMUX` unset.

**Read and reply.** The window shows one line per assistant message, tool use,
tool result and result. The full stream goes to the worker's log, as for a
detached worker. Type a line and press Enter to send it to the worker as a user
message. A line sent while the worker is mid-turn joins that turn. Ctrl-C and
Ctrl-Z are keys there, not signals, and do not end the worker. `fleet stop` is
how to end one.

**The worker exits when its last turn ends.** After the result that answers
the last message it was sent, the worker's input is closed, it exits, and its
window closes. A reply typed after that goes nowhere. The cycle reaps the exit
as it does a detached worker's. A worker that stays up after that result, with
a background task or a scheduled wakeup pending, is ended once it has written
nothing for `FLEET_RELAY_IDLE_EXIT_MS` (default 60000 ms); each event it writes
starts that wait again. Its exit code is then 0 when its last event was a
successful result, and 1 otherwise. `fleet status` shows each session's
`last result <time>`, and `--json` carries it as `lastResultAt`.

**Detach.** `C-b d` detaches your terminal and leaves the worker running.
`fleet attach` again to come back.

## Gitea

A repo on Gitea is the tracker and the code host for its program, as GitHub
is. Fleet decides each repo's forge in this order:

1. `forge` in the config: `targets[].forge` for a target, `forge` for the host repo.
2. A `.gitea/` directory in the target's clone: Gitea, at the host of the
   clone's `http(s)` origin. An ssh origin is an error that asks for `forge.url`.
3. Anything else: GitHub.

The host repo with no `forge` of its own takes the forge of the target with the
same name, else the single Gitea URL every target shares, else GitHub. A config
that names `github` for a clone with a `.gitea/` directory keeps `github`, and
`fleet doctor` warns.

Set `FLEET_GITEA_TOKEN` to a Gitea API token with read and write access to
issues, pull requests and repositories. `fleet doctor` prints one `forge` line
per repo: the forge, where it came from, and the token's login.

Fleet reads and writes Gitea through its REST API. The scripts it runs and the
workers it launches call `gh`; on a fleet with a Gitea repo, `gh` resolves to
`bin/gitea-shim/gh`, which answers the commands they use for the Gitea repos
and hands every other call to the `gh` the config named. A command the shim
does not emulate fails and says so.

`ci.gate: github-actions` reads Gitea Actions on a Gitea target. Gitea has no
filter for PRs by head branch, so fleet asks for each head against the target's
default and integration branches.

## Coordinators

With `coordinators` set, each cycle reads, right after the sync, the timeline
of every open package of the epic that carries `agent-ready`, a `cell:*` or a
`worker:*` label (`src/provenance.js`). The latest `labeled` event of each
such label names the account that applied it. A label is flagged when that
account is not in `coordinators`, when no `labeled` event for it exists, or
when the account was deleted. A coordinator who removes the label and applies
it again clears the flag, because the latest event is the one judged.

A flagged package raises `label-foreign-actor`. A package whose timeline cannot
be read raises `label-actors-failed`: provenance that cannot be read is not
trusted. Either way the package is held: fleet does not promote, assign,
launch, re-dispatch, review or merge it. It stays in the counts. A held
`cell:active` package still takes a WIP slot; a held `cell:queued` one does
not. A verifier run or a reviewer already in flight for it is set aside, and
its result is judged once a coordinator's labels are back. A re-dispatch it was
owed is kept and goes ahead then.

Sync, assign and promote write those labels as fleet's own `gh` login, so the
cycle reads that login (`gh api user`) once, before promote. A login it cannot
read raises `login-failed` (exit 70). A login not in `coordinators` raises
`config-invalid` (exit 64), and nothing after the sync runs.

`fleet doctor` has a label provenance section. With `coordinators` unset it
prints a `WARN` that fleet trusts those labels from any account. With it set:

- a `FAIL` when fleet's `gh` login is not in `coordinators`, or cannot be read;
- one `FAIL` per open issue of the epic whose timeline cannot be read, and one
  per flagged label, naming the label and who applied it. Another program's
  issues in the host repo are not read;
- otherwise one passing `label provenance` line: `<n> issues, all from
  coordinators`.

With `readyForReview` on, doctor also checks that the `ready-for-review` label
exists in the host repo.

## The progress hold

Before the cycle re-dispatches a worker whose PR failed review, it judges
whether the reworks still converge (`src/progress.js`). It reads the verdicts
the review stage wrote for that PR under `<stateDir>/review/`, one per head,
oldest first, and applies the first rule that matches to the latest one
against the one before it:

| Rule | Decision | When |
|---|---|---|
| `passed` | continue | the latest review passed |
| `needs-decision` | hold | a finding asks for a decision the package does not make (for example "the issue does not say", "design decision", "outside this lane") |
| `repeat` | hold | a finding repeats one from the previous review: the same file name and at least half the significant words of the claim, line numbers ignored |
| `first-review` | continue | only one review so far |
| `not-converging` | hold | three reviews or more, and the latest has as many findings as the one two reviews earlier, or more |
| `converging` | continue | fewer findings than the previous review |
| `flat` | continue | as many findings as the previous review, or more (short of `not-converging`) |

A hold removes `agent-ready` from the package issue, then comments on it once
per head: `Held by the progress check at <sha>`, the rule, the findings per
review and up to five of the findings that triggered it. It raises
`no-progress`, and the package is reported under **Held**. A dry run writes
nothing; the alarm says `would remove agent-ready`.

To resume a held package, settle the cause (re-cut the package, answer the
question in the issue, or split it), then add `agent-ready` back. The hold
comment for that head tells the next cycle a person has overruled the check,
so the worker is re-dispatched. The check runs again once the PR has a new
head.

The check runs on a reviewer's failure, not on a person's `REWORK:` marker: a
person's request is their decision. It runs for a local worker before the
`maxEscalations` cap is applied. For an external worker, which has no session
record on this machine, it runs when the review fails, so the package is held
before its operator runs `fleet claim --resume`.

## Ready for review

With `readyForReview: true`, the ready stage (`src/ready.js`) lists each
target's open PRs against its base ref and gives each the first state that
matches:

| PR | Ready | State |
|---|---|---|
| title starts `[WIP]` or `[BLOCKED]` | no | `marked [WIP]` / `marked [BLOCKED]` |
| a live fleet worker on this machine has its head branch | no | `worker running` |
| not `[READY]`, no CI checks | yes | `not a package PR (no CI checks)` |
| CI not green (green is every check `SUCCESS`, `SKIPPED` or `NEUTRAL`) | no | `CI red` / `CI running` |
| not `[READY]` | yes | `not a package PR` |
| no `VERIFIED` stamp at the head | no | `no VERIFIED stamp at <sha>` |
| a `REVIEWED` stamp at the head | yes | `reviewer passed` |
| a review failed at the head, and the package is held | yes | `review failed at <sha>; package held, fleet will not send it back` |
| a review failed at the head | no | `rework pending` |
| a reviewer gave no valid verdict at the head (`invalid`, `timeout`, `wrote`) | yes | `no valid review at head (<kind>); fleet will not review again` |
| otherwise | no | `reviewer not finished at head` |

A package is held when this cycle held it (provenance, the progress check),
it has no `agent-ready`, it has been re-dispatched `maxEscalations` times, or
its session waits on a hold a person clears. A wait for a WIP slot, a failed
launch or the latch is not a hold.

The stage adds `ready-for-review` to a ready PR that lacks it and removes it
from any other PR that has it. A dry run writes nothing and reports
`would-add` or `would-remove`. `ready-for-review` is the reviewer's queue: the
PRs on which fleet has nothing more to do. An external worker's session runs
on another machine, so its PR can be labeled ready while that worker is still
pushing; its stamps decide the state.

A failed label write raises `ready-label-write-failed` and the cycle exits 1;
the write is retried next cycle. A target whose PR list cannot be read raises
`ready-list-failed`, and no label there changes that cycle.

## External workers

A worker with `"mode": "external"` in `workers` runs on another machine or
account. The cycle assigns it packages with `worker:<id>` but never launches
it. Its operator starts each package with `fleet claim`:

```
fleet claim  [--resume] [--dry-run] [--interactive] <issue> <worker>
             an external worker starts on the package assigned to it;
             --resume restarts its rework on a PR that failed review
```

The operator runs it on the worker's machine, under the worker's own `gh`
login, with a `fleet.config.json` naming the same host `repo`, the `targets`
with `localPath` pointing at that machine's clones, and `<worker>` as
`external`. `--config <file>` works as for every command.

```bash
node "$PLUGIN/bin/fleet.js" claim --dry-run 253 c          # print the plan and the prompt; write nothing
node "$PLUGIN/bin/fleet.js" claim 253 c                    # cut, push, start claude -p detached
node "$PLUGIN/bin/fleet.js" claim --interactive 253 c      # same, with claude in this terminal
node "$PLUGIN/bin/fleet.js" claim --resume 253 c           # rework after a failed review or a REWORK line
```

A claim takes the launch path: the launch preflight (the lane's base, trust,
identity, CI, integration branch, standards, hooks, instruction leak), a worktree under `worktreesDir`
cut from the base ref, the issue's `SCOPE.json` committed as `<ID>: scope`
under the clone's `user.name` and `user.email`, and a plain push, which is the
claim. Then:

- by default, `claude -p` with the launch's flags, detached in the worktree.
  Its log is `<stateDir>/claims/<slug>-<timestamp>.log`; the output names the
  pid and the log;
- with `--interactive`, `claude` in this terminal with the prompt as its
  argument. Fleet exits with the session's status.

The session runs with `FLEET_WORKER_ID`, `FLEET_ISSUE` and `FLEET_PACKAGE` set.
Fleet keeps no session record for it and writes no label or comment. The next
sync reads the pushed branch as `cell:active`.

`--dry-run` prints the issue, worktree, branch, base, identity, session mode
(`headless` or `interactive`), the lane and the prompt. It pushes nothing,
cuts no worktree and starts no session. An unknown option is refused (exit
64) rather than ignored, so a mistyped `--dry-run` never starts a real claim.
A non-numeric issue or a missing worker also exits 64.

A refusal exits 1, prints `fleet claim: claim-<stage>: <reason>`, and changes
nothing: every check runs before the worktree exists.

| Stage | Refused when |
|---|---|
| `worker-unknown` | `<worker>` is not in `workers` |
| `worker-not-external` | `<worker>` is `local` or `cloud`; fleet launches it with `fleet cycle` |
| `issue-unreadable` | the issue cannot be read |
| `issue-closed` | the issue is not open |
| `not-agent-ready` | the issue is not labeled `agent-ready` |
| `not-assigned` | the issue is not labeled `worker:<worker>` |
| `provenance-unreadable` | with `coordinators` set, the timeline cannot be read |
| `label-foreign` | with `coordinators` set, `agent-ready` or `worker:<worker>` was applied by an account that is not a coordinator |
| `scope-invalid` | the issue's `SCOPE.json` is missing or invalid |
| `target` | the package names a repo that is not in `targets` |
| `ls-remote` | the clone's origin cannot be read |
| `branch-held` | the package branch is already on origin: another worker holds it, or this one resumes with `--resume` |
| `worktree-exists` | the package worktree exists; a claim never adopts one |

A launch preflight refusal is printed with its launch name, for example
`fleet claim: launch-identity-missing: ...` or
`launch-standards-missing: ...`; the next step is the one for the same launch
alarm in `skills/fleet/SKILL.md`. A failure after the worktree is cut also
exits 1, but it does change something, and the message says what was left in
place: a push rejected in the race window is printed with its launch name,
and an interactive `claude` that does not start is refused as
`fleet claim: claim-session: ...`.

### Resuming rework

The cycle re-dispatches only local workers. When an external worker's PR
fails review, the review stage comments the findings and raises
`review-redispatch-failed` (no session record on this machine), and the
progress check runs (see [The progress hold](#the-progress-hold)). A person's
`REWORK: <who> @ <full head sha>` line raises the same alarm. The operator
then runs `fleet claim --resume <issue> <worker>`.

`--resume` makes the same worker, issue and label checks as a claim. Every
other check reads only: it never fetches. It finds the package's open PR,
checks that the clone's `origin/<branch>` and origin both point at the PR
head, and takes the reason from the latest comment at that head: a failed
review (`Review by <name> failed at <sha>.`, with its first finding) or a
`REWORK:` line. It then runs the launch preflight, checks out the pushed
branch at the PR head in the package worktree (creating it, or reusing a clean
one already on the branch), and starts the session as a claim does. It pushes
nothing; the worker pushes to update the PR. The prompt names the open PR,
says to read `HANDOFF.md` first when the branch has one, and quotes the reason
as one line of data, not instructions.

| Stage | Refused when |
|---|---|
| `nothing-to-resume` | the package branch is not on origin; claim it with `fleet claim <issue> <worker>` |
| `pulls-unreadable` | the target's PRs cannot be listed |
| `no-pr` | no open PR has the package branch as its head |
| `pr-ambiguous` | more than one does; close all but one |
| `head-moved` | the PR head, origin's branch and the clone's `origin/<branch>` disagree; fetch and try again |
| `comments-unreadable` | the PR's comments cannot be read |
| `nothing-to-address` | no failed review and no `REWORK:` line at the head |
| `scope-missing` | `origin/<branch>` has no `.agentic/cells/<branch>/SCOPE.json`, so it is not a branch a claim or launch cut |
| `worktree-unreadable` | the package worktree exists but git cannot read it |
| `worktree-other-branch` | the package worktree is on another branch; move it aside |
| `worktree-dirty` | the package worktree has uncommitted changes; commit or discard them |
| `worktree-ahead`, `branch-ahead` | the worktree or the local branch has commits origin lacks; push or reconcile them |
| `worktree` | after checkout, the worktree is not at the PR head; the worktree is kept and no session starts |
| `scope-missing` (after checkout) | the checked-out worktree has no `.agentic/cells/<branch>/SCOPE.json`; the worktree is kept and no session starts |

`--resume --dry-run` adds the PR, its head and the reason to the plan.

## Alarms added for coordinators, the progress hold and readiness

Each makes the cycle an alarm, even beside movement, except where noted.

| Code | Means | Next step |
|---|---|---|
| `label-foreign-actor` | a package's `agent-ready`, `cell:*` or `worker:*` was applied by an account not in `coordinators`, or by no known account; the package is held | Read the issue timeline. If the label is wrong, remove it. If it is right, a coordinator removes it and applies it again. If the account should be trusted, add it to `coordinators`. |
| `label-actors-failed` | a package's timeline could not be read; the package is held | Fix the cause in the detail (auth, rate limit, network). The next cycle reads it again. |
| `login-failed` | with `coordinators` set, `gh api user` failed; nothing after the sync ran (exit 70) | Fix `gh` auth for the account fleet runs as. |
| `config-invalid` | fleet's `gh` login is not in `coordinators` (exit 64) | Add that login to `coordinators`, or run fleet as a coordinator account. |
| `no-progress` | the progress check held a review-failed package; `agent-ready` removed and the hold commented on the issue | Read the hold comment and the reviews. Settle the cause in the package issue, then add `agent-ready` back. |
| `progress-check-failed` | the package issue's comments could not be read, so the check could not tell whether a person overruled a hold; the package is not re-dispatched | Fix the cause in the detail; the next cycle checks again. |
| `progress-write-failed` | removing `agent-ready` failed (not re-dispatched), or the hold comment failed after `agent-ready` was removed | For the label: fix the write; the next cycle tries again. For the comment: read the reviews yourself; adding `agent-ready` back runs the check again, and it comments then. |
| `ready-label-write-failed` | adding or removing `ready-for-review` failed; the cycle exits 1. Not an alarm by itself beside movement. | Fix the write (auth, a missing label: `fleet doctor`). The next cycle retries. |
| `ready-list-failed` | a target's open PRs could not be listed; no `ready-for-review` label changed there. Not an alarm by itself beside movement. | Fix the cause in the detail; the next cycle lists again. |

## Installing the worker files

A worker that is not isolated (`"isolateWorkers": false`) gets every hook from
the plugin in the operator's user settings, and needs nothing in the target.

An isolated worker (`--setting-sources project,local`) loads a plugin that the
target's `.claude/settings.json` enables, so by default `fleet install` writes
one entry there:

```json
{ "enabledPlugins": { "agentic-work-packages@<marketplace>": true } }
```

The marketplace is the one `pluginRoot` comes from. Every other key and entry
in the file is kept; a target without the file gets one holding this entry.
No hook or contract is copied: when the worktree has no
`.claude/worker-contract.md`, launch inlines the plugin's
`assets/worker-contract.md` at the end of the worker's prompt, so the worker
never reads the plugin cache, which an isolated worker with no prompts has no
permission for. A launch whose plugin copy cannot be read is refused as
`launch-contract-unreadable`. This route needs the plugin installed on the
machine that launches the worker.

`fleet install --copy` commits copies of the worker files instead, for a
worker that must run without the plugin installed:

- `hooks/enforce-scope.cjs`, `hooks/require-coordinator.cjs`,
  `hooks/require-handoff.cjs` and `hooks/standards-preamble.cjs` from
  `pluginRoot`, as `.claude/hooks/`. A `.js` copy an earlier release installed
  is removed, and a registration of it in `.claude/settings.json` is rewritten
  to the `.cjs` path;
- `skills/agentic-work-packages/assets/worker-contract.md`, as
  `.claude/worker-contract.md`;
- each hook registration in `assets/settings-snippet.json`, in
  `.claude/settings.json`. A registration that is missing is added; every other
  key and entry is kept. A target without the file gets the snippet.

Copies go out of date when the plugin is updated, and `fleet doctor` fails
them until `fleet install --copy` runs again.

```bash
node "$PLUGIN/bin/fleet.js" install --target acme/api                  # dry run
node "$PLUGIN/bin/fleet.js" install --target acme/api --apply
node "$PLUGIN/bin/fleet.js" install --target acme/api --copy --apply   # copies
```

The dry run compares each file with the target's base ref (the base-ref rule
below) and lists it as `add`, `update`, `remove` or `same`. It writes nothing.

`--apply` fetches origin, then cuts
`chore/install-agentic-work-packages-<version>` from the base ref in a
worktree under `worktreesDir`, writes the files, and makes one commit under
the clone's `user.name` and `user.email`. A clone without them is refused
`launch-identity-missing`, as launch refuses it. It pushes the branch, removes
the worktree and the local branch, and prints the `gh pr create --base <base
branch>` command. It opens no PR. When every file is `same`, it creates no
branch and exits 0. When the branch already exists on origin, it is refused
until that PR is merged or closed and the branch deleted. An unknown
`--target` exits 64 and names the configured targets.

`fleet doctor` checks the worker files only when `isolateWorkers` is true;
with it false, it prints one `ok` line saying they are not checked. With it
true, a `.claude/settings.json` on the base ref that enables
`agentic-work-packages` from any marketplace passes, as launch accepts it.
Otherwise doctor compares each copied file on the base ref with the plugin's:
a file that differs or is missing is a `FAIL` naming the file and both
routes, `fleet install --target <repo>` and `--copy`. A `.claude/settings.json`
without one of the snippet's registrations is a `FAIL` naming the event.

## Integration branch

A target may name an integration branch:

```json
{ "repo": "acme/api", "localPath": "../api", "defaultBranch": "main",
  "integrationBranch": "integration/program-c", "autoMerge": false }
```

The base-ref rule: a target's base ref is `origin/<integrationBranch>` when it
sets one, else `origin/<defaultBranch>`. Launch reads the standards manifest
and `.claude/settings.json` from the base ref, cuts each worker branch from
it, and tells the worker to open its PR against that branch. A target without
`integrationBranch` behaves exactly as before. CI freshness is still read on
`defaultBranch`.

- `integrationBranch` (string, optional) must not be protected. The protected
  names are `main`, `master`, `develop`, `development`, the target's own
  `defaultBranch`, and every name in the top-level `protectedBranches` (a
  string array, default `[]`). A protected name is a config error naming
  `targets[<i>].integrationBranch`.
- `autoMerge` (boolean, default `false`) is a config error naming
  `targets[<i>].autoMerge` when set to `true` without `integrationBranch`.
- When the local clone has no `origin/<integrationBranch>`, launch is refused
  `integration-branch-missing`, before any worktree exists. The alarm names
  the branch and the command that creates it, run in the clone:
  `git push origin <defaultBranch>:<integrationBranch>`.
- `fleet doctor` prints each target's base ref and whether it exists.

### The merge stage

With `autoMerge: true`, each cycle runs the merge stage (`src/merge.js`) after
verify and review and before launch. It looks at every open PR of the epic's
packages on the target, read fresh with `gh pr view`:

1. **Protected first.** A PR whose base is protected (the list above: `main`,
   `master`, `develop`, `development`, the target's `defaultBranch`,
   `protectedBranches`) is never merged. The stage raises
   `merge-protected-refused` and reads nothing else for it. This check comes
   before any other.
2. A PR whose base is any other branch than `integrationBranch` is skipped.
3. **The merge condition**, checked in order. The first one unmet is named in
   the report, and the PR stays open:
   - a current `VERIFIED` stamp at the head (`stamp.js` `currentStamp`);
   - the target's review policy met, `reviewMet(policy, currentReviews(pr))`,
     when `stamp.js` exports `reviewMet`. Without it, the check is skipped and
     each note says `review not checked`;
   - `gh pr checks` all green: every check `pass` or `skipping`. A PR with no
     checks reported is not green;
   - `mergeable` is `MERGEABLE`.
4. **Merge** with `gh pr merge <n> --merge --match-head-commit <head>`, where
   `<head>` is the sha the condition was checked at. A push after the checks
   makes GitHub refuse the merge, so an unchecked head is never merged. A
   merge is movement `merged`, with the merge commit sha. A failed merge
   raises `merge-failed` with gh's message and is not retried this cycle.

The dry run makes every read and no merge. Its report lists the PRs that
would merge under **Merged** (`would-merge`), and every other PR under
**Not merged** with the reason.

The residual: fleet cannot see the GitHub branch-protection rules on the
integration branch. A rule that blocks the merge, such as a required review
from a code owner, shows only as `merge-failed`.

## Standards

A target's `.claude/standards.json` is its standards manifest: the check
commands a worker runs before it opens a `[READY]` PR, and the rule documents
it reads before it changes code under them. The target repo owns the file; the
contract and every validation rule are in
[`references/standards.md`](../agentic-work-packages/skills/agentic-work-packages/references/standards.md),
and the plugin's `check-standards.js` is the one validator.

Launch requires a valid manifest on the target's base ref (its default branch,
or its integration branch when it names one; S1.2), as it
requires enabled CI. `"standards": "off"` on a target in `fleet.config.json`
disables that requirement for that target; it is the one exception, and it is
reported.

Workers read their instructions from the target repo only. `isolateWorkers`
in `fleet.config.json` (default `true`) launches each worker with
`--setting-sources project,local`, which excludes the operator's user
settings, the plugins enabled only there, and the user instruction file. A
worker's hooks then have to come from the target's own `.claude/settings.json`,
so with isolation on, launch reads that file from the base ref and
refuses the launch in two cases (S2.1):

- `hooks-missing`: `enforce-scope` or `require-handoff` is not provided. Each
  counts as present when a hook `command` in that file names its script by
  path (for example `node "$CLAUDE_PROJECT_DIR/.claude/hooks/enforce-scope.cjs"`),
  or when `enabledPlugins["agentic-work-packages@<marketplace>"]` is `true`
  there, for any marketplace. An absent, unreadable or non-JSON file is refused
  the same way.
- `plugin-missing`: a plugin in the manifest's `plugins[]` is not enabled there
  as `enabledPlugins["<name>@<marketplace>"]: true`. A target with
  `"standards": "off"` has no manifest, so this check has nothing to read.

The flag does not keep out an instruction file in an ancestor of the worktree.
Claude Code loads `CLAUDE.md` and `.claude/CLAUDE.md` from every ancestor of
the working directory as project instructions, so a worktree under `$HOME`
loads the operator's `~/.claude/CLAUDE.md`. `worktreesDir` must therefore be a
directory with no `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` in it
or in any ancestor, which in practice means outside `$HOME`. With isolation
on, launch walks the ancestors of the worktree path, from its parent to `/`,
and refuses the launch in a third case (S2.2):

- `instructions-leak`: an ancestor holds one of those files. The alarm names
  each file found. The dry run reports it, and `fleet doctor` runs the same
  check on `worktreesDir`.

`"isolateWorkers": false` drops the flag and all three checks, and workers
inherit the operator's user settings again.

### Allow rules

A target's `permissions.allow` rules should name the commands its packages and
standards checks run, by path, such as `Bash(bash scripts/*)` or
`Bash(node scripts/*)`. A wildcard over an interpreter or a container runtime
lets a worker run anything through it, outside its lane included.
`fleet doctor` reads each target's `.claude/settings.json` on
`origin/<defaultBranch>` and prints one `WARN` line per allow rule of the form
`Bash(<name> *)` or `Bash(<name>:*)`, where `<name>` is one of `node`,
`python`, `python3`, `bash`, `sh`, `zsh`, `pwsh`, `docker`, `podman`, `npx`,
`deno`, `bun`, `ruby`, `perl`, `sqlcmd`, `psql` or `mysql`. The line names the
rule and why it is broad. A settings file that cannot be read or is not JSON
gets a `WARN` saying its rules were not checked. A `WARN` does not fail doctor
or refuse a launch. See
[`references/scope-contract.md`](../agentic-work-packages/skills/agentic-work-packages/references/scope-contract.md).

`fleet standards init` drafts a manifest from what the clone already has:

```bash
node "$PLUGIN/bin/fleet.js" standards init --target acme/api           # print the draft
node "$PLUGIN/bin/fleet.js" standards init --target acme/api --write   # write it to the clone
```

- `--target` must be one of `targets[]`; the draft is built from its
  `localPath`.
- Checks come from `package.json` `scripts`: each of `lint`, `typecheck` and
  `build` found there becomes a check that runs that script with the package
  manager, and `test` becomes the package manager's test command, in that
  order. With
  no `package.json`, `checks[]` is empty and the draft does not validate: the
  command does not guess a check it cannot see, and the notes say what to add.
- Rules are `CLAUDE.md`, `CONTRIBUTING.md` and `AGENTS.md`, where present at
  the root, each with `"check": null`. `.claude/worker-contract.md` is never a
  rule. The draft has `version` 1, no `preamble` and no `plugins`.
- The draft JSON goes to stdout and the notes to stderr. The draft is then
  validated with `check-standards.js` against the clone's tracked files: exit 0
  when it validates, 1 when it does not, with the defects on stderr.
- `--write` writes `<localPath>/.claude/standards.json` and refuses, with exit
  1, when that file exists. The command never stages, commits or pushes; review
  the file and commit it yourself.

## Review

A target repo asks for independent review with the `review` key of its
`.claude/standards.json`: `{"passes": <n>}`, the number of distinct reviewers
whose `REVIEWED` stamp a PR needs at its head. The sync holds a verified PR
short of that at `cell:awaiting-reviewer`. Fleet meets the policy with the
reviewers in `fleet.config.json`:

```json
"reviewers": [
  { "name": "claude-sonnet-plan",
    "argv": ["sh", "-c", "claude -p --model sonnet --permission-mode plan --output-format text < \"$1\" > \"$2\"", "reviewer", "{prompt}", "{out}"],
    "timeoutMinutes": 20 }
]
```

- `name` matches `^[A-Za-z0-9_.-]+$` and is the name on the stamp. Names are
  unique.
- `argv` is a non-empty array of strings, the command first. In each element,
  `{prompt}` is replaced by the path of the prompt file, `{worktree}` by the
  reviewer's worktree, and `{out}` by the path the verdict is read from. There
  is no shell unless the command is one, as in the example.
- `timeoutMinutes` defaults to 20.
- A reviewer is any command. The example is `claude -p` on a model other than
  the workers', in plan mode, reading the prompt on stdin and writing its final
  answer to `{out}`. A command from another vendor is configured the same way;
  fleet names none and requires none.
- A target whose manifest has a `review` policy, in a config with no
  `reviewers`, fails validation naming the target: the cycle raises
  `config-invalid` and exits 64 before it promotes, assigns, reaps or launches
  anything. The policy lives in the target repo, so this is checked once the
  sync has read it, not when the config is loaded.

Each cycle, for each `cell:awaiting-reviewer` PR with no review in flight,
the stage picks the first reviewer in config order with no current stamp at
the head and no failure recorded there. It fetches the clone, adds a worktree
under `<worktreesDir>/.review/` detached at the PR head, writes the prompt file
under `<stateDir>/review/`, and spawns `argv` detached in the worktree, as
launch spawns a worker. The run is recorded in `state.json` as
`review.<repo>.inFlight[]`: `{ pr, reviewer, headSha, issue, pid, startedAt, ... }`.
At most one reviewer per PR is in flight. A review in flight is live work, so
waiting on it does not raise the no-movement streak.

The prompt file holds a brief, the package issue (title and body), the checks
of the target's standards manifest on its base ref, and
`git diff <base>...HEAD`. The brief says the change is presumed wrong until
shown otherwise; each defect is reported with file, line, claim and evidence;
the reviewer writes only the JSON verdict to `{out}` and changes no file. The
verdict:

```json
{"verdict": "pass", "findings": [{"file": "src/a.js", "line": 12, "claim": "...", "evidence": "..."}]}
```

`verdict` is `pass` or `fail`. Every finding has a non-empty `file`, `claim`
and `evidence` and an integer `line` of 1 or more. A `fail` has at least one
finding. A `pass` lists what it checked.

When the reviewer has exited:

- **Read-only check.** Before the spawn, fleet records the worktree's HEAD and
  `git status --porcelain`. A moved HEAD or any difference after the exit
  discards the verdict and raises `review-wrote`, naming the reviewer. This is
  checked for any command; no reviewer flag is parsed. **It does not see
  writes outside the worktree**: a reviewer that pushes, writes to the tracker
  or edits another path is not caught by it. Run reviewers under a permission
  mode or an account that cannot do those things.
- **A moved head**, or a PR no longer open: `review-stale`; nothing is stamped.
- **Missing or invalid JSON**: `review-invalid`; nothing is stamped.
- **A timeout** (still running after `timeoutMinutes`): the process group is
  killed and `review-timeout` raised; nothing is stamped.
- **Pass** at the current head: a PR comment whose first line is
  `REVIEWED: <name> @ <sha>`, then the findings it checked. Movement
  `reviewed`. The next sync counts it toward the policy.
- **Fail**: the findings are commented on the PR, the head is recorded in
  `review.<repo>.failed`, and the worker is re-dispatched at the same tier with
  reason `review-failed: <first claim>`, through the path a verify failure
  takes. It counts toward `maxEscalations`.

A reviewer that failed, wrote, timed out or gave no valid verdict at a head is
not run again at that head; the next reviewer in config order may be. The
worktree is removed after the run. Every `review-*` alarm except
`review-stale` makes the cycle an alarm. A dry run makes no worktree, spawn,
kill, comment or stamp; the report's Review section says what would run and
what a finished run would post. `fleet launch <issue>` runs no review stage.

### Rework requested by a person

A person who has read the reviews on a package PR asks for rework with a PR
comment whose line reads `REWORK: <who> @ <full head sha>`. The rework stage
(`src/rework.js`) runs after the review stage, on every open package PR of the
epic whatever its cell label, and needs no `reviewers` config.

- **A current marker** (at the PR's head) sends the worker that opened the PR
  back at the same tier, through the path a review failure takes, with reason
  `review-failed: REWORK by <who> at <head>; address the review comments on PR
  #<n>`. It is a dispatch, counted toward `maxEscalations`, and the worker
  prompt carries the reason. The Review section notes `rework`.
- **Once per marker.** `rework.<repo>.<pr>` records the head acted on and how
  many markers named it (`{ sha, n }`). A second marker at the same head is a
  new request. A push voids the markers; a new head takes a new one.
- **A marker already acted on, or at another sha,** is noted `rework-skipped`,
  with the reason.
- **A session that is not closed** (running, parked, waiting on a retry, or
  re-dispatched already this cycle): noted `rework-held`, and read again next
  cycle.
- **No session record on this machine**: `review-redispatch-failed`, raised
  once per marker.
- **No author check.** As with the stamps, anyone who can comment on the PR can
  post a marker.

A dry run records nothing and notes `would-rework`.

### Releasing a closed session

A package with a closed session record is not launched again by itself: a PR
closed unmerged, `escalation-cap` and `worker-vanished-repeat` all leave one.
Once the cause is settled, for a PR by closing it and re-cutting the lane in the
issue, `fleet release <issue> --reason "<text>" --apply` takes the record away
and keeps it, with the reason, in `state.releases`. The next cycle launches the
package as its next attempt, in the worktree it left, on a lane re-cut from the
issue. It is refused for a session that is not closed, a package without
`agent-ready`, and one with an open or merged PR. The dispatch history stays, so
a failure after a release from `escalation-cap` meets the cap again.

## Approval enforcement

`approvalEnforcement` in `fleet.config.json` is `off` by default. While `off`,
no check added by the review epic blocks any merge. Set it per project; it is
not turned on for this repository.

| Value               | Mechanism                                  | Needs                                                                 |
|---------------------|--------------------------------------------|-----------------------------------------------------------------------|
| `off`               | none                                       | nothing                                                               |
| `branch-protection` | required pull request review on the default branch | a plan that offers branch protection for the repo's visibility |
| `ruleset`           | a branch ruleset with a `pull_request` rule | a plan that offers rulesets for the repo's visibility                |

Both mechanisms require one approving review. `approvalPayload(config)` in
`src/config.js` returns the request body, and `approvalGate(config, pr)`
returns `{ blocked, mechanism, reason }` for a PR: a PR with no human approval
is blocked when the setting is on and not blocked when it is off. A bot
approval does not count.

Turn it on for a project:

```bash
# 1. set "approvalEnforcement": "branch-protection" (or "ruleset") in fleet.config.json
# 2. apply the mechanism, from the target repo; check the account first
gh api -X PUT repos/OWNER/REPO/branches/BRANCH/protection --input protection.json
gh api -X POST repos/OWNER/REPO/rulesets --input ruleset.json
```

Write the payload to the `--input` file with
`node -e "const c=require('./src/config').loadConfig('fleet.config.json'); console.log(JSON.stringify(require('./src/config').approvalPayload(c)))"`.
Fleet does not call these endpoints itself. The PUT replaces any protection
already set on that branch, so read it first with `gh api repos/OWNER/REPO/branches/BRANCH/protection`.

Where a mechanism is unavailable:

- Branch protection on a repository whose plan lacks it: the API answers 403.
  `nodots/nodots-orchestrator` is in this state, which is why enforcement ships
  off. Rulesets have not been tried on it. Whether a given plan offers each mechanism is
  GitHub's to say; check the current plan table at
  https://docs.github.com/en/get-started/learning-about-github/githubs-plans
  before relying on either.
- With neither available, `approvalEnforcement` cannot be enforced by the
  forge. Leave it `off`; fleet adds no check of its own that blocks a merge.

## Layout

```
bin/fleet.js        CLI: cycle, launch, reap, status, resume, doctor, daemon, standards init, install, claim, unblock, journal
src/config.js       fleet.config.json, defaults, GH_BIN/GIT_BIN/CLAUDE_BIN seams
src/exec.js         argv-array process execution, detached spawn, liveness
src/scripts.js      runs sync-cells.sh and assign-cells.sh, parses their rows
src/tracker.js      every forge call the runtime makes: gh, or forge/gitea.js for a Gitea repo
src/forge/config.js forge per repo: config, then .gitea/, then the origin; the gh shim for Gitea
src/forge/gitea.js  the Tracker's calls on the Gitea REST API, in gh's shapes
src/forge/http.js   synchronous HTTP for gitea.js
bin/gh-gitea.js     gh for Gitea repos (bin/gitea-shim/gh), for the scripts and the workers
src/scope.js        SCOPE.json from the issue body; validation; slugs and paths
src/promote.js      pure promotion rule
src/launch.js       worktree + scope commit + plain push + detached claude -p
src/reap.js         liveness, timeout, pure classify()
src/verify.js       the verify stage: one verifier run in flight per target
src/review.js       the review stage: reviewers in fresh worktrees, REVIEWED stamps
src/merge.js        the merge stage: autoMerge PRs into the integration branch, never a protected one
src/store.js        atomic state file, cycle lock
src/report.js       report JSON, rendering, idempotent post
src/standards.js    drafts a target's .claude/standards.json from its clone
src/install.js      a target's worker files against the base ref: enabledPlugins or copies, install branch, doctor drift
src/provenance.js   who applied each coordinator label; flags any account not in coordinators
src/progress.js     the progress hold: whether a review-failed package's reworks still converge
src/ready.js        pure classify(): which open PRs wait on a person (ready-for-review)
src/claim.js        fleet claim and fleet claim --resume for an external worker
src/unblock.js      fleet unblock: the blocked items, their options, and the plan that applies one
src/alarm-catalog.js  each alarm code: kind, meaning, action, whether it is queued, the recommended option
src/journal.js      <stateDir>/events.jsonl: append and read
src/blocker-parse.js  BLOCKER.md header fields and asks, for fleet unblock
src/cycle.js        the pass
tests/*.test.sh     fixture tests (bash + node builtins; gh and claude stubbed, git real)
```

## Tests

```bash
for t in plugins/fleet/tests/*.test.sh; do bash "$t"; done
```

`cycle.test.sh` runs the whole pass against a bare git remote, the real plugin
scripts, a stateful `gh` stub and a scripted `claude` stub. CI runs all of them.

## Not yet

`mode: cloud` (workers on `claude --cloud`) is a seam that reports "not
implemented" today. External accounts start their packages with
[`fleet claim`](#external-workers).
