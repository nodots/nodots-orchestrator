---
name: fleet
description: Drive a fleet of autonomous worker agents against an agentic-work-packages program with the `fleet` runtime: run one coordination cycle (sync labels, promote, assign, launch local workers in worktrees, reap, report), read the Movement/Exhaustion/Alarm report, and act on alarms, parked blockers and the stop latch. Use when asked to run, babysit, resume or diagnose a fleet, or to dispatch a work package to a worker session.
---

# fleet

`fleet` is the coordinator's runtime for the `agentic-work-packages` model. One
`fleet cycle` is one pass of the coordinator cycle in `coordination.md`:

```
sync → promote → assign → reap → verify → review → rework → red CI → merge → ready → launch → report
```

It writes to the tracker `cell:queued` on promotion, the `worker:<id>` labels
through `assign-cells.sh`, and one report comment on the epic per cycle; with
the matching config, also the stamps, comments and labels of the verify,
review, progress-hold and ready stages (`README.md`). Everything else it reads fresh each pass. Locally it keeps one
state file: which process runs which package, dispatch history, the
no-movement streak.

## Running it

```bash
FLEET=$(ls -d ~/.claude/plugins/cache/*/fleet/*/bin/fleet.js | sort -V | tail -1)   # the installed copy
node "$FLEET" cycle --config fleet.config.json          # dry run: nothing written
node "$FLEET" cycle --config fleet.config.json --apply  # one real pass
```

`$CLAUDE_PLUGIN_ROOT` is set only inside the plugin's own hooks, not in a
coordinator session, so resolve the path as above or from a checkout of
`nodots-orchestrator` (`plugins/fleet/bin/fleet.js`).

`fleet.config.json` lives with the program (see `fleet.config.example.json` in
this plugin). `fleet doctor` checks binaries, the plugin scripts, labels and
the epic. With `isolateWorkers` on, it also checks that each target repo's
`.claude/settings.json` on its base ref enables `agentic-work-packages`, or
else that its committed worker files (the hooks, the worker contract, and the
hook registrations in `.claude/settings.json`) match the plugin's. A stale or
missing one is a `FAIL` naming the file or the event; fix it with
`node "$FLEET" install --target <owner/repo> --config fleet.config.json`, a dry
run that lists `.claude/settings.json` as `add`, `update` or `same` for the
`enabledPlugins` entry, then the same command with `--apply`, which pushes a
`chore/install-agentic-work-packages-<version>` branch and prints the
`gh pr create` command for a person to run. `--copy` commits the copies
instead, listing each file as `add`, `update`, `remove` (a `.js` hook an
earlier release installed) or `same`. It prints, per target, the identity fleet commits under:
the `user.name` and `user.email` configured in that target's clone, which the
scope commit and its re-cut carry as author and committer. With `isolateWorkers` on, it also checks that no
`CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` sits in `worktreesDir` or
an ancestor of it: `worktreesDir` must be outside `$HOME`, or any other
directory with such an ancestor. For each target it prints the base ref and
whether the clone has it.

The base-ref rule: a target's base ref is `origin/<integrationBranch>` when
`targets[].integrationBranch` is set, else `origin/<defaultBranch>`. Launch
reads the standards manifest and `.claude/settings.json` from it, cuts each
worker branch from it, and tells the worker to open its PR against that
branch, so expect those PRs to target the integration branch, not the default
one. `integrationBranch` may not be protected: `main`, `master`, `develop`,
`development`, the target's `defaultBranch`, or a name in the top-level
`protectedBranches` array. `targets[].autoMerge` (default `false`) requires
`integrationBranch`. Either violation is a config error naming the key.

With `autoMerge: true`, the cycle merges each open package PR whose base is
the integration branch and that meets the merge condition, checked in order:
a current `VERIFIED` stamp at the head; the review policy met
(`reviewMet`, skipped with a `review not checked` note when `stamp.js` does
not export it); `gh pr checks` all green (none reported is not green); and
`mergeable` `MERGEABLE`. It merges with
`gh pr merge --merge --match-head-commit <head>`, so a push after the checks
is not merged. A PR whose base is protected (the list above) is never merged,
whatever else holds. Fleet cannot see GitHub branch-protection rules on the
integration branch; one that blocks a merge shows as `merge-failed`.

A coordinator session runs cycles on an interval, for example with `/loop`,
and reads each report. The runtime does the mechanical part; the coordinator
decides what the report asks it to decide.

## Closing a fleet

A fleet whose packages are all merged is closed with `fleet close`. The closed
mark is the epic issue's state, so a peer reads it from GitHub too.

```bash
node "$FLEET" close --config fleet.config.json           # dry run: nothing written
node "$FLEET" close --config fleet.config.json --apply   # sync, comment on the epic, close it
```

It runs under the cycle lock. A dry sync judges the epic's packages first. It
refuses, naming each, and writes nothing, while a worker session or a reviewer
is live, a package is not `cell:merged`, or a package PR is open. With
`--force --reason <text>` the unmerged packages and open PRs are overridden and
listed in the record; a live session or reviewer still refuses (`fleet stop`
it). With `--apply` it runs the final sync with `--apply`, comments on the
epic, closes the epic, and records `closed: { at, by, reason, forced,
overridden }` in `state.json`. Worktrees and the state directory are kept.

On a closed fleet `fleet cycle` and `fleet launch` refuse with `fleet-closed`
and exit 80, and a daemon stops cycling that config.
`fleet reopen --reason <text>` reopens and comments on the epic, clears
`closed` and records the reopen; restart the daemon after it. `fleet ui` leaves
a closed fleet out of the picker and of All fleets; the "Show closed fleets"
switch shows them. Its Close fleet button runs a dry close first and lists
what stands in the way: a live worker or reviewer blocks it; an unmerged
package or open PR needs Force and a reason. Reopen fleet asks for a reason.

## The fleet UI

`fleet ui` serves the fleet UI on `127.0.0.1` for the person at this machine.
It passes its arguments to `bin/fleet-ui.js` unchanged; `fleet ui --help` lists
them: `--config <file>` (repeatable), `--peer <owner/repo>#<epic>[@<account>[:<login>,...]]`
(repeatable, read-only), `--drop <dir>[#<label>]` (repeatable, read-only from
`<dir>/snapshot.json`, no network call), and `--port <n>` (default `0`, a free port).

```bash
node "$FLEET" ui --config fleet.config.json --port 8080
```

It prints one URL, `http://127.0.0.1:<port>/#token=<token>`, and the token is
new on every start. Open that URL; the page uses the token for every request.

The UI offers `dry-run`, `cycle`, `resume` (with a reason), `stop` (one
issue, with a reason), and Close fleet and Reopen fleet (`fleet close`,
`fleet reopen`). On the Now view it also offers Merge, Rerun failed checks and
Send back to worker for a package's PR, each behind a confirm dialog and at the
head the person saw. Each runs the same command as the CLI, one at a time per
fleet, and is logged to `<stateDir>/ui-actions.jsonl`. A coordinator does not
need the UI to run any of these; it is the same runtime seen in a browser.

It never hosts (`--host` is refused), never acts on a peer (a peer's actions
answer 403), and never merges or unparks unless the person asks. Its `cycle` action is the
ordinary cycle, so a merge or an unpark that the cycle would do from the CLI is
done from the UI too.

## Notices

With a `notify` block in the config (README §Notices), each applied cycle sends
one desktop notice and one ntfy message for each new event:

- `alarm:<code>:<issue or ->` for an alarm, except `locked`, `latched`,
  `wip-cap`, `no-movement` and `notice-failed`;
- `parked:<issue>` for a package parked on a `BLOCKER.md`;
- `latched` while the fleet is latched.

An event is sent once per channel. `<stateDir>/notified.json` records which
channel has sent it, so a failed channel is retried alone on the next cycle.
A full cycle forgets the events that no longer hold, so an event that comes
back is noticed again. A dry run sends nothing. A failed send is in the
report's `notices` with `ok: false` and raises `notice-failed`.

A notice links to `notify.uiUrl` with `#view=alarms` (an alarm, the latch) or
`#view=board` (a parked package) and `&fleet=<notify.fleetId>`. The link holds
no UI token: a new tab asks for the token `fleet ui` printed. The ntfy token is
read from the variable `notify.ntfy.tokenEnv` names and reaches curl on stdin
only; it is never on a command line or in a file.

## Workers in tmux

With `"workerTerminal": "tmux"` in the config (README §Workers in tmux), each
local worker a cycle launches runs in a window of fleet's own tmux server,
`tmux -L fleet`, with no `~/.tmux.conf`. The window is named for the package
id. The default, `"detached"`, has no terminal to open. `fleet claim` always
starts a detached worker.

To reach a worker, send the person this command:

```bash
node "$PLUGIN/bin/fleet.js" attach <package-id | #issue | issue> [--print]
```

It takes the package's latest record and runs
`tmux -L <socket> attach -t <target>`; `--print` prints that command instead.
Exit 64 is no such session, 65 is a detached worker
(`<id> was launched detached; set workerTerminal: "tmux" for new launches`),
and 66 is a worker that is not alive. A refusal runs no tmux.

In the window, a line typed and sent with Enter goes to the worker as a user
message, and one sent mid-turn joins that turn. Ctrl-C does not end the
worker; `fleet stop` does. The worker exits when its last turn ends: after the
result that answers the last message, its input is closed, it exits, and the
window closes. `C-b d` detaches and leaves the worker running.

## Reading the report

Every cycle ends in exactly one outcome (the cycle contract):

- **Movement**: named packages with the artifact that proves it (a `dispatch`
  with its branch, a `pr`, a `merged` label, a `verified` stamp from the
  verify stage, a `reviewed` stamp from the review stage, a `merged` merge
  commit sha from the merge stage). Nothing to do.
- **Exhaustion**: nothing was dispatchable; the counts say why (queued, active,
  in review, blocked, live sessions, free WIP slots). Nothing to do unless the
  counts look wrong.
- **Alarm**: something the coordinator must act on. The `code` says what:
  - `sync-failed`, `assign-failed`, `issues-failed`: the tracker read failed or
    was truncated; nothing was launched. Fix the cause (page limit, auth) and
    run again.
  - `launch-claim`: the branch already exists on origin with no local worktree.
    Another worker (or account) owns it. Do not take it over; find out who.
  - `launch-push`: the plain push was rejected. Same meaning as `launch-claim`.
  - `unlaunchable`: the issue's `### SCOPE.json` block is missing, invalid, or
    names an empty lane. Fix the issue body; the runtime never edits a
    package issue body.
    A `cheapest` package with no `execution.verifiedBy` is refused the same way.
  - `launch-ci-disabled`: the target repo has no enabled CI workflow. Enable
    one; nothing was launched for that target.
  - `launch-ci-stale`: the target's default branch has no workflow run inside
    `ciMaxAgeDays` (default 14). Get CI running again, or raise the window.
    If the target is verified outside GitHub Actions, set its
    `ci: { "gate": "external", "verifiedBy": "<what verifies it>" }` in
    `fleet.config.json` instead; that is a statement about where proof comes
    from, not a way to silence the alarm.
    If the target's verifier admits one run at a time, add
    `verify: { "kind": "lab-runner", "url": "<loopback url>", "suite": "<id>" }`
    to it (requires `ci.gate` `external`). Its workers then stop at a
    `[VERIFY]: <id>` PR carrying the selection `ci.verifiedBy` says how to list;
    they do not run the verifier, take its lock, or stamp `VERIFIED`. Expect
    `[VERIFY]` PRs from that target, not `[READY]`.
    If a person or a script outside fleet verifies the target, use
    `verify: { "kind": "manual", "suite": "<id>" }` (no `url`; `suite` optional,
    but the worker prompt names it) instead. The worker prompt is the same as
    for `lab-runner`. fleet makes no request:
    the report lists the queue as `queued`, gates first, then oldest, and the
    waiting PRs keep the streak from latching. Verify each PR, comment
    `VERIFIED: <suite> @ <full head sha>` on it, and retitle it `[READY]:`
    (the next cycle retitles it if you do not); it then leaves the queue.
  - `launch-ci-check-failed`: the CI state could not be read (auth, network,
    API error). The launch is refused, never assumed healthy.
  - `launch-identity-missing`: the target clone has no `user.name` or no
    `user.email` configured; the detail names the clone and the missing value.
    Fleet commits the scope under the clone's own identity and never makes one
    up. Run `git -C <localPath> config user.name "<name>"` and
    `git -C <localPath> config user.email "<email>"` with the person whose
    commits these are. Nothing was launched; the dry run and `fleet doctor`
    report the same check. `launch-identity-unreadable` means git could not
    read the config at all; the detail says why.
  - `launch-contract-unreadable`: the plugin's worker contract
    (`assets/worker-contract.md`) could not be read. A worktree without its own
    `.claude/worker-contract.md` gets that file inlined in its prompt, so
    nothing was launched. Reinstall or repair the plugin; the detail names the
    file.
  - `launch-integration-branch-missing`: the target names an
    `integrationBranch` its local clone has no `origin/` ref for. The detail
    names the branch and the command that creates it from the default branch,
    run in the clone: `git push origin <defaultBranch>:<integrationBranch>`.
    Create it, or remove the key; nothing was launched for that target.
  - `launch-standards-missing`: the target's base ref (as fetched into its
    local clone: `origin/<integrationBranch>`, else `origin/<defaultBranch>`)
    has no standards manifest at
    `targets[].standards.manifest` (default `.claude/standards.json`). Publish
    one on that branch; nothing was launched for that target. Setting
    `"standards": "off"` on the target launches without one, and every
    launched row for it then says `standards: off`.
  - `launch-standards-unreadable`: git could not list or read the default
    branch in the local clone; the detail says which command failed and why.
    Fix the clone or `defaultBranch`.
  - `launch-standards-invalid`: the manifest fails `check-standards.js`; the
    detail lists every defect. Also raised when the worktree's copy differs
    from the one read on the default branch (it changed between the two reads,
    or an adopted branch carries another); the branch is then pushed but no
    worker started. Fix the manifest on the default branch.
  - `launch-hooks-missing`: with `isolateWorkers` on (the default), the
    target's `.claude/settings.json` on its base ref does not
    provide `enforce-scope` or `require-handoff`; the detail names which, or
    says the file is absent, unreadable or not JSON. An isolated worker loads
    no plugin enabled only in your user settings, so those hooks would not
    run. Fix that file either way: wire each hook by path in a `hooks`
    command, or set `enabledPlugins["agentic-work-packages@<marketplace>"]`
    to `true`. Nothing was launched for that target.
  - `launch-plugin-missing`: with `isolateWorkers` on, the standards manifest
    declares a plugin in `plugins[]` that the same settings file does not
    enable as `enabledPlugins["<name>@<marketplace>"]: true`; the detail names
    it. Enable it there.
  - `launch-instructions-leak`: with `isolateWorkers` on, an ancestor of the
    worktree path holds `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md`;
    the detail names each file. Claude Code loads an instruction file from
    every ancestor of the working directory, so a worktree under `$HOME` would
    read your `~/.claude/CLAUDE.md` despite the isolation. Set `worktreesDir`
    to a directory with no such file in it or any ancestor, outside `$HOME`.
    Nothing was launched; the dry run and `fleet doctor` report the same check.
    `"isolateWorkers": false` in `fleet.config.json` turns off all three
    checks and the isolation with them.
  - `escalation-cap`: a package failed `maxEscalations` times. Read its log
    under `<stateDir>/logs/`, decide whether to split it, widen the plan, or
    re-cut it as a new package. The runtime holds it until you act.
    `fleet release <issue> --reason "<text>" --apply` takes the closed session
    record away and the next cycle launches the package again.
  - `ci-redispatch-failed`: a required check failed on a `[READY]:` PR, and
    no session record is on this machine, so no worker was sent
    back. Fix the check on the PR, or tell the worker that owns it.
  - `blocker-overdue`: a parked `BLOCKER.md` carries a date that has passed.
  - `verify-not-reverted`: a verifier run finished without reverting the lab,
    so the lab may still hold that PR's change. The fleet is **latched**:
    nothing launches or verifies. Restore the lab, then
    `fleet resume --reason "<what you restored>"`.
  - `worker-auth`: a worker's `claude` CLI could not authenticate on the host
    the detail names. The fleet is **latched**: nothing launches. The package
    is not escalated and the attempt does not count toward `maxEscalations`.
    Log the CLI back in on that host (`claude auth login`), then
    `fleet resume --reason "<what you did>"`; the package is relaunched at the
    same attempt and tier.
  - `verify-unreachable`: the verifier did not answer. The in-flight record is
    kept and read again next cycle; start the runner on its configured port.
  - `verify-refused`: the verifier answered 409 for a reason other than a run
    already going. The reason is commented on the PR, and the PR is skipped
    until its head changes.
  - `verify-bad-sha`: the run record's `verify.headSha` is not a full
    40-character lowercase sha, so it was not stamped. Fix the runner.
  - `verify-pr-missing`: a run finished for a PR that is not in the target's
    PR list (past the page limit). The record is kept; raise `FLEET_PAGE_LIMIT`.
  - `verify-post-failed`, `verify-write-failed`, `verify-redispatch-failed`:
    the POST got an unexpected answer, a PR comment or title edit failed, or a
    failed PR's worker could not be re-dispatched (no closed session on this
    machine). The detail names which.
  - `verify-stale` is reported, not an alarm: the PR head moved during the run,
    the result was discarded, and the PR is posted again.
  - `config-invalid`: a target's `.claude/standards.json` has a `review`
    policy and `fleet.config.json` has no `reviewers`, so no PR there could
    leave `cell:awaiting-reviewer`. The detail names the target. Nothing ran
    after the sync, and the cycle exits 64. Add a reviewer:
    `"reviewers": [{ "name": "<name>", "argv": ["<command>", "..."], "timeoutMinutes": 20 }]`,
    where `{prompt}`, `{worktree}` and `{out}` in `argv` become the prompt
    file, the reviewer's worktree and the verdict file. A reviewer is any
    command; the README's example is `claude -p` on a model other than the
    workers', with `--permission-mode plan`.
  - `review-wrote`: a reviewer moved its worktree's HEAD or changed a file in
    it; the detail names the reviewer and what changed. Its verdict was
    discarded and nothing was stamped. Fix the reviewer's command or
    permissions. Writes outside the worktree are not detected, so check that
    the reviewer cannot push or write to the tracker.
  - `review-invalid`: the reviewer left no verdict at `{out}`, or one that is
    not `{"verdict":"pass"|"fail","findings":[{"file","line","claim","evidence"}]}`.
    Read its log under `<stateDir>/review/`.
  - `review-timeout`: the reviewer ran past its `timeoutMinutes` and was
    killed. Nothing was stamped.
  - `review-base-mismatch`: the PR linked to the package targets a branch
    other than the target's base branch (`integrationBranch`, else
    `defaultBranch`). A package PR always targets the base branch, so the PR
    is mislinked; no reviewer is launched. The detail names the PR and both
    branches. Retarget or unlink the PR.
  - `review-launch-failed`, `review-write-failed`, `review-redispatch-failed`,
    `review-pr-missing`: the worktree, diff or manifest read failed, a PR
    comment failed (the verdict is read again next cycle), a failed PR's
    worker could not be re-dispatched, or the PR is past the page limit. The
    detail names which.
  - A reviewer that failed, wrote, timed out or gave no valid verdict at a
    head is not run again at that head; the next reviewer in config order may
    be. A push gives every reviewer a new head.
  - `review-stale` is reported, not an alarm: the PR head moved during the
    review, or the PR closed; the verdict was discarded.
  - A review that fails is not an alarm: its findings are commented on the PR,
    and the worker is re-dispatched at the same tier with reason
    `review-failed: <first claim>`, counted toward `maxEscalations`. A pass
    posts `REVIEWED: <name> @ <sha>` (movement `reviewed`).
  - A person's review is acted on only through a marker: after reading it,
    comment `REWORK: <who> @ <full head sha>` on the PR. The next cycle sends
    the worker back the same way, with reason `review-failed: REWORK by <who>
    ...`, once per marker (Review section: `rework`; `rework-held` while the
    session is not closed; `rework-skipped` for a marker already acted on or
    at an older head). With no session record on this machine it raises
    `review-redispatch-failed`, once per marker.
  - `merge-protected-refused`: an `autoMerge` target has a package PR whose
    base is a protected branch. It was not merged, and no condition was
    checked. This is an alarm even beside movement. Retarget the PR to the
    integration branch, or merge it by hand if a person means to.
  - `merge-failed`: `gh pr merge` refused a PR that met the condition; the
    detail carries gh's message. `Head branch was modified` means a push
    landed after the checks: the next cycle judges the new head. Anything
    else is often a branch-protection rule fleet cannot see. It is not
    retried this cycle.
  - `merge-view-failed`, `merge-sha-unread`: the PR could not be read before
    the merge (nothing merged), or it merged and its merge commit could not
    be read afterwards. The detail names which.
  - A PR held by the merge condition is not an alarm: the **Not merged**
    section names the first unmet condition, and the next cycle checks again.
  - `label-foreign-actor`: with `coordinators` set, a package's
    `agent-ready`, `cell:*` or `worker:*` label was applied by an account not
    in that list (or by no known account). Fleet holds the package: no
    promote, assign, launch, re-dispatch, review or merge. Read the issue
    timeline. A worker account that labeled its own package has
    self-promoted: remove the label and tell its operator. If the label is
    right, remove it and apply it again from a coordinator account; the
    latest `labeled` event is the one judged. Add a login to `coordinators`
    only if that account is meant to coordinate.
  - `label-actors-failed`: the package's timeline could not be read, so it is
    held as if flagged. Fix the cause in the detail (auth, rate limit); the
    next cycle reads it again.
  - `login-failed`: with `coordinators` set, `gh api user` failed, so fleet
    cannot tell its own label writes from another account's. Nothing ran
    after the sync. Fix `gh` auth. `config-invalid` naming `coordinators`
    means fleet's own login is not in the list: add it, or run fleet as a
    coordinator account.
  - `no-progress`: the progress check held a review-failed package whose
    reworks stopped converging (`needs-decision`, `repeat` or
    `not-converging`; the detail and the hold comment on the package issue
    say which). `agent-ready` was removed, so nothing re-dispatches it. Read
    the hold comment and the reviews, settle the cause (answer the question in
    the package issue, re-cut the lane, split the package), then **add
    `agent-ready` back**. The held package resumes on the next cycle: the hold
    comment at that head records that a person overruled the check, and the
    check runs again only when the PR has a new head.
  - `progress-check-failed`: the package issue's comments could not be read;
    the package is not re-dispatched this cycle. Fix the cause; the next cycle
    checks again.
  - `progress-write-failed`: removing `agent-ready` failed (the package is not
    re-dispatched; the next cycle tries again), or the hold comment failed
    after the label came off. In the second case read the reviews yourself;
    adding `agent-ready` back runs the check again and it comments then.
  - `ready-label-write-failed`: adding or removing `ready-for-review` on a PR
    failed, and the cycle exits 1. Check that the label exists
    (`fleet doctor`) and that fleet's account can label PRs; the next cycle
    retries. `ready-list-failed`: a target's open PRs could not be listed, and
    no label changed there this cycle.
  - `latched`: three consecutive cycles without movement (configurable). The
    runtime stops starting cycles. Read the last reports, then
    `fleet resume --reason "<what you concluded>"`.
  - `locked`: another cycle is running. Wait.
  - `fleet-closed`: the fleet is closed (`fleet close` ran, or its epic issue
    is closed). The cycle ran nothing and exits 80; a daemon stops cycling
    the config. If the fleet has more work, `fleet reopen --reason "<why>"`,
    then restart its daemon.
  - `epic-edit-failed`: the epic body could not be brought up to date. Its
    read, its re-read before the edit, its render or the edit failed, or the
    new body is over 65,536 characters; the detail names which. Nothing was
    written to the epic, the pending progress lines stay in
    `state.epicPending` for the next cycle, and the exit code is unchanged.
    Without movement the cycle is an alarm, because a person must look. Fix
    the cause (auth, a body near the size limit) and run again.

**Epic** lines (`epic: …`) say what the cycle did to the epic body, in its
fleet-owned places only (see "What it does not do"): `epic: check #<n>` for each
checklist line checked, `epic: progress +<k>` for progress lines appended,
`epic: progress capped, <k> earlier lines summarized` past 200 lines, and
`epic: settings changed`. A dry run reads the body, edits nothing, and lists
the same lines as the change it would make. The lines also carry notes, which
are not alarms:

- `epic-body-raced`: the body changed between the cycle's first read and the
  re-read just before the edit, so nothing was written. The next cycle tries
  again; the pending progress lines are kept.
- `epic-region-missing:<name>`: the region `progress` or `settings` has no
  whole-line start marker or no end marker. That region is skipped; the
  checklist and the other region still apply. Fleet never inserts a marker:
  add the pair to the epic (`references/epic.md`) if you want the region kept.
- `epic-region-invalid:<name>`: the region has a duplicate whole-line marker,
  or its end marker comes before its start. That region is skipped the same
  way; remove the extra marker or put the pair in order.

Each **Launched** row ends in its standards: ` · standards: <check names>
(<n> of <m> rules in lane)`, the checks the worker was told to run and how many
of the manifest's rules overlap its lane, or ` · standards: off` for a target
that launches without a manifest. An `off` row means nothing told the worker
the repo's rules.

**Parked** packages are workers that stopped with a `BLOCKER.md` carrying a
known `Kind`. They are yours to resolve per `coordination.md` §`BLOCKER.md`;
the runtime will not relaunch them while the file exists. To resume one:

1. Record the decision on the epic (decisions log).
2. If the lane was cut wrong, re-cut it **in the package issue's `### SCOPE.json`
   block**. The issue is the source of truth; on relaunch the runtime copies that
   block over the committed `SCOPE.json` and pushes it as `<ID>: scope re-cut`.
   Check `forbiddenPaths` as well as `allowedPaths`: a path that is in both
   cannot be worked, and the runtime now refuses such a lane as `unlaunchable`
   instead of launching a worker that the hook will deny.
3. Remove the `BLOCKER.md` from the branch (it may be at the repo root or in
   `.agentic/cells/<branch>/`) with a commit and a plain push. An untracked
   one is deleted, with no commit.
4. The next `cycle --apply` reaps the session as `unparked` and relaunches it
   at the same tier, as a new dispatch with reason `unparked`. In the JSON
   report the launch carries `"adopted": true` (existing worktree) and
   `"recut": true` when the scope was rewritten. If the package already has a
   PR in any state, the session is closed with outcome `pr` instead and no
   launch is requested. A PR counts for a package only when its head branch
   equals the package branch; a package id or issue reference in a title or
   body never matches.

A package that stops again with a new `BLOCKER.md` is parked again and needs a
second decision; nothing escalates it for you.

`fleet unblock` does steps 1 and 3 for you, one decision at a time; a re-cut
(step 2) stays yours, and the wizard links the issue. Run `fleet unblock list`
to see every blocked item (the latch first while the fleet is latched, each
parked ask, each decision alarm of the newest cycle, each held package) with its options and the
recommended one marked `*`. Then
`fleet unblock apply --item <id> --option <key> --note "<why>"` prints the plan
as a dry run, and the same with `--apply` takes it: the record on the epic, the
`BLOCKER.md` removal with a commit and a plain push (on the blocker's last open
ask), `REWORK: <login> @ <sha>` on the package's open PR, a label, a config key
(backup kept), or `fleet resume`. An option that says to hold, wait, keep,
defer or leave the package parked is a hold: it records the decision only and
the ask stays listed. Exit 79 means a cycle held the lock and nothing was
written: apply again once it ends (the wizard waits and sends it again).
`--allow <rule>` on an ask adds one of the package's refused-command rules to
its allow list. When every package is merged the `latched` item says the fleet
is finished and recommends staying latched: `fleet close` it. An option that asks for a lane change shows a
`manual` step: re-cut the lane in the issue's `### SCOPE.json` yourself before
the next cycle. The first failed step stops the plan; read the
report's `ran`, `failed` and `notRun`, fix the cause, and decide again. An ask
whose options the parser could not read offers only a free-text decision: write
it in the note. Never pick an option the ask does not offer. The fleet UI's
**Unblock** entry runs the same commands as a wizard, ending with **Run cycle**.

**Held** packages are waiting on you too: a package without `agent-ready`
(removed by you, or by the progress check), one held for its label
provenance, or one whose re-dispatch waits. A held package resumes when a
coordinator re-adds `agent-ready`, or applies the flagged label again from a
coordinator account; the re-dispatch it was owed goes ahead on the next cycle.

## The reviewer's queue

With `readyForReview: true`, each cycle labels `ready-for-review` the open PRs
against a target's base ref on which fleet has nothing more to do, and takes
the label off the others. That label is the reviewer's queue: a person reads
`gh pr list --label ready-for-review`. A package PR is ready once it is
verified and either a reviewer passed it, no reviewer could give a valid
verdict at its head, or its review failed and the package is held. A PR that
is not a package PR is ready once its CI is green. A `[WIP]` or `[BLOCKED]` PR,
one with a live local worker, red or running CI, no `VERIFIED` stamp at its
head, or rework pending is not. The README's Ready for review table has every
rule.

## External workers

A worker with `mode: external` is assigned `worker:<id>` by the cycle and is
never launched by it. Its operator, on the worker's machine and account, runs
`fleet claim <issue> <id>` (`--dry-run` first to see the plan) to cut the
branch, push the claim and start the session there, and
`fleet claim --resume <issue> <id>` after its PR fails review or gets a
`REWORK:` line. Here that shows as `review-redispatch-failed` for the PR, and
the progress check still runs. Tell the operator to resume, or settle a
`no-progress` hold first. A claim refusal is printed on the operator's side,
not in your report.

Parked packages count as no movement. A fleet with nothing but parked work
latches after `noMovementLimit` cycles, and the latch reason names them; that
is the runtime handing the queue back to you, not a fault.

## Rules the runtime enforces, and the ones it leaves to you

Enforced: one launch path; plain push as the claim; no `--force`; no launch
onto a branch that exists; no relaunch of a package with a PR or a parked
blocker; `SCOPE.json` copied verbatim from the issue; `--permission-prompts
none` so a worker can never wait on a prompt; a budget cap per session; a
wall-clock timeout with SIGTERM then SIGKILL.

Left to you: whether a lane is cut right (the runtime refuses only empty or
malformed lanes), what to do with a parked blocker, whether to resume after a
latch, and binding a worker id to an account for `external` workers
(`multi-account.md`).

## What it does not do

It does not launch, signal or read another account's session. Workers with
`mode: external` are labeled and observed only; those accounts run
`fleet claim` and `fleet claim --resume`. `mode: cloud` is a seam that
reports "not implemented" until the cloud spike is done. It edits an issue
body only in three fleet-owned places of the epic body, never a package issue
body (epic #460, T-D1): a checklist line
`- [ ] #<n> · …` it checks when `<n>` is a package of the epic and is
`cell:merged`, the lines between the whole-line progress markers
`<!-- fleet:progress -->` and `<!-- /fleet:progress -->`, and the lines between
the whole-line settings markers `<!-- fleet:settings -->` and
`<!-- /fleet:settings -->`. Every other byte of the epic body is left as it
was; it never unchecks a line and never inserts a marker. It never edits a
`SCOPE.json`, never hand-sets a `cell:*` label, and
never reads `HANDOFF.md` to decide anything.
