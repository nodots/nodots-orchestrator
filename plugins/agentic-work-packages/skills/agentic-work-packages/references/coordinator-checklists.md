# Coordinator checklists

Use this when running the coordinator role as a recurring routine: opening a
wave, reviewing blocked work and finished PRs, merging in order, and preparing
the next wave. `coordination.md` defines the role, the WIP cap, derived labels
and the cycle contract, and `multi-account.md` adds assignment across accounts.
This file is the checklist form of that work, plus the cadence and the
troubleshooting cases.

The coordinator manages boundaries between packages: unblocking workers,
reviewing finished work and sequencing merges. It does not direct
implementation.

## Cadence

A human coordinator who batches review can run the work as two sessions a day,
each 20 to 30 minutes:

- **Opening session:** unblock, review, start new packages.
- **Closing session:** merge in order, prepare the next wave.

Each session is a pass over the queue, so it ends with one of the three answers
in `coordination.md` §The cycle contract, and its entry goes in the epic's
progress log.

If a session routinely runs past 40 minutes, treat that as a signal about the
plan:

- Packages too large: split them (`cell.md` §Sizing).
- Blockers too frequent: improve how `SCOPE.json` is designed
  (`scope-design.md`).
- Merges slow: improve CI or the merge tooling.

## Opening a wave

```
[ ] Run assets/scripts/sync-cells.sh, then read the queue
[ ] Review cell:blocked packages
[ ] Review PRs marked [READY]
[ ] Count cell:active against the WIP cap
[ ] Dispatch the next wave if there is capacity
[ ] Log the wave and the session in the progress log
```

Under the `fleet` runtime, `fleet cycle --apply` appends one line per cycle
with movement (a dispatch is movement) between the `<!-- fleet:progress -->`
markers. The session entry stays yours, written outside the markers
(`epic.md` item 11).

### 1. Review blocked packages

For each package carrying `cell:blocked`, read the issue and the `BLOCKER.md`
on its branch, then decide by the blocker's `Kind` (`coordination.md`
§`BLOCKER.md`):

- **`tracked-task`:** check whether the referenced work has merged. If it has,
  tell the worker to resume. If it has not, record when it is expected.
- **`human-decision`:** decide, or route to the person named in `Owner`, and
  record the decision on the issue and in the decisions log. Then the worker
  resumes.
- **`external`:** note what is awaited and from whom; the package stays blocked.
- **`foreign-lease`:** find the other holder before doing anything else; see
  `coordination.md` §Isolation.
- **A blocker that asks for a wider lane or a missing contract:** the answer is
  a new package, usually a contract change, and the dependent package gets a
  `dependsOn` entry. See `coordination.md` §When a package uncovers unplanned
  work and `scope-contract.md` §Worker protocol.
- **Cannot resolve it:** escalate (below).

Do not set `cell:*` labels by hand to record the outcome. The next
`sync-cells.sh` run derives them from the branch, the PR and `BLOCKER.md`.

### 2. Review finished PRs

For each PR marked `[READY]` (`cell:awaiting-review` once it carries a current
stamp):

- [ ] A `VERIFIED` stamp names the PR's present head sha
      (`working-agreements.md` §Evidence is stamped to a sha).
- [ ] CI is green.
- [ ] `HANDOFF.md` has no open concerns.
- [ ] The diff stays inside `allowedPaths`; read it with the two-dot diff
      (`coordination.md` §Before merging).

If any item fails, comment on the PR and leave it unmerged. If all pass,
approve it and add it to the merge order for the closing session.

### 3. Check capacity

Count packages that are `cell:active` against the WIP cap, which defaults to
four (`coordination.md` §Waves and the WIP cap).

- Under the cap: dispatch from the queue.
- At the cap: wait for a merge.
- Over the cap: the dispatch was wrong. Find out how before dispatching again.

### 4. Dispatch

For each package taken from `cell:queued`, highest priority first:

- [ ] Every `dependsOn` branch has merged and been released where release is
      its own step (`working-agreements.md` §Multi-repo sequencing).
- [ ] The `SCOPE.json` block from the package issue is current against what has
      merged since it was written, and is installed for the branch
      (`scope-contract.md` §Resolution order for `SCOPE.json`).
- [ ] The execution profile is resolved and any change from the planned one is
      logged (`coordination.md` §Execution profiles).
- [ ] Any scope-down is logged. It may not widen the lane.
- [ ] The worker starts under the checked-in worker contract
      (`coordination.md` §The worker contract) and in its own worktree.
- [ ] The issue records the branch and the wave.

Log the wave as `coordination.md` §Waves and the WIP cap describes: which
packages went out and which dependency clearing let them go.

### Session log entry

One progress-log entry per session, with names and numbers:

```markdown
## Session — <date> <time> UTC

**Blocked:** <n> handled (<package>: <outcome>, <package>: <outcome>)
**Ready PRs:** <n> approved (<package>)
**Active:** <n> (<package>, <package>)
**Dispatched:** <package>

**Summary:** <movement, exhaustion with counts, or alarm>
```

## Merging in order

Run this in the closing session, over the approved PRs, in dependency order.
The pre-merge checks, the merge steps, merge failures and rollback are in
`merge-procedure.md`; this is only the session-level list.

```
[ ] Re-check CI on every approved PR
[ ] Merge in dependency order, following merge-procedure.md
[ ] Record each merge in the progress log
[ ] Re-run sync-cells.sh so labels follow the merges
```

Under the `fleet` runtime, the next `fleet cycle --apply` checks each merged
package's `- [ ] #N · <ID> <title>` line on the epic and logs the merge between
the `<!-- fleet:progress -->` markers. Ticking any other line, and the merge
entry with its checks (`merge-procedure.md` §Record keeping), stay yours.

- A package whose dependency has not merged waits.
- If a rebase changed the head, the evidence stamp is void; the worker re-runs
  and re-stamps (`working-agreements.md` §Evidence is stamped to a sha).
- Time-box each merge to three to five minutes. A merge that passes ten minutes
  means something is wrong: stop and investigate rather than push through.
- After each merge, record the package and merge commit. Any package that was
  waiting only on this one is now a candidate for promotion to `cell:queued`.
- Where packages target several repos, release order is its own concern:
  `working-agreements.md` §Multi-repo sequencing.

## Preparing the next wave

```
[ ] Check the SCOPE.json block of each package likely to start next
[ ] Reorder the queue
[ ] Write the progress-log entry for the day
```

- **Check scope blocks.** For each package likely to start next, confirm its
  `SCOPE.json` still matches the tree after today's merges (paths moved,
  files added) and that `dependsOn` still names the right branches. This saves
  the same checking from the next opening session.
- **Reorder the queue.** Did a new dependency appear, or a priority change?
  Put the highest-priority packages first and make each `dependsOn` visible.
- **Log.** Merged packages, active count, queue counts, and what is prepared.

```markdown
## Session — <date> <time> UTC

**Merged:** <n> (<package>)
**Active:** <n> (<package>, <package>)
**Queue:** <n> cell:queued, <n> cell:blocked
**Prepared for next wave:** <package>
```

## Weekly review

Once a week, spend about ten minutes on the packages that merged:

1. Read their retrospectives (`assets/retrospective-template.md`).
2. Look for repeats: the same kind of blocker, the same scope violation.
3. Update the templates and the `SCOPE.json` defaults those repeats point to.
4. Adjust the process if needed: a longer scope design pass, more CI checks.
5. Run the test-cost audit (below) over the week's merged packages.
6. Tell the team what is working and what is not.

## Test-cost audit

Run this at each program's close, over every package in the program, and in
the weekly review, over the packages merged that week. A suite that grows by
one browser test per package is otherwise seen only when the bill arrives.

```
[ ] Thresholds for the program are on the epic
[ ] CI runs and job-minutes per package branch
[ ] Slowest test files from the last full run, and the browser/e2e share
[ ] Assertions on exact sets or goldens of shared output
[ ] Tests that duplicate a cheaper one
[ ] Each finding filed as a package; the numbers go in the retrospective
```

**Thresholds.** The coordinator sets them per program and writes them on the
epic before the first wave, so a package is measured against a number fixed in
advance, not one chosen after the bill:

- **Job-minutes per package:** the CI job-minutes one package branch may spend,
  every run on the branch counted.
- **Runs per package:** the CI runs one package branch may take.
- **Slow file:** the wall time above which one test file is listed.
- **Browser and end-to-end share:** the share of full-suite time those suites
  may take.

A program with no thresholds on its epic is audited against none, and the
audit says so; it does not invent them afterwards.

**1. CI runs and job-minutes per package branch.** For each package branch
`<b>`, list its runs, then read each run's jobs and sum their times:

```
gh run list --branch <b> --limit 1000 --json databaseId --jq '.[].databaseId'
gh run view <id> --json jobs --jq '[.jobs[] | select(.completedAt != null)
  | (.completedAt | fromdateiso8601) - (.startedAt | fromdateiso8601)]
  | add // 0'
```

The first command's line count is the branch's runs. The second prints one
run's job-seconds; sum them over the branch's runs and divide by 60 for its
job-minutes. List every package above either threshold, with its runs, its
job-minutes and the cause read from the runs: re-runs of a red, pushes after
`[READY]`, a slow suite the lane selected.

**2. Slowest test files.** From the last full run of the repo's test command
(the `checks[]` entry in `.claude/standards.json`, or the last CI run on the
base branch), list each test file's wall time, slowest first. Where the runner
prints a time per file, read it from the log (`gh run view <id> --log` for a
CI run). Where it does not, time each file alone:

```
for f in <test files>; do
  s=$(date +%s); <runner> "$f" >/dev/null 2>&1
  echo "$(( $(date +%s) - s )) $f"
done | sort -rn | head -20
```

List every file above the slow-file threshold. Then sum the times of the
browser and end-to-end files and divide by the full run's time: that share,
against its threshold, is the second number.

**3. Assertions on exact sets or goldens of shared output.** A test that pins
the whole of a shared output — every entry of a list, a full snapshot, a golden
file — breaks on every package that adds to that output, and is rewritten each
time instead of proving anything new. Find the candidates:

```
git grep -nE 'toMatchSnapshot|toMatchInlineSnapshot|deepStrictEqual|toEqual\(\[|golden|diff -u' -- <test globs>
git log --since=<program start> --name-only --format= -- <golden and fixture paths> | sort | uniq -c | sort -rn
```

The second command counts how often each golden changed in the program; one
changed by several packages is the strongest candidate. Each is a candidate to
rewrite as an assertion on the part the test is about.

**4. Tests that duplicate a cheaper one.** Read the slow files from step 2
against the cheaper tests of the same behavior. A browser or end-to-end test
whose assertions a unit or contract test already makes, with nothing a real
browser or process adds, is a candidate to remove. Name the cheaper test that
covers it; a candidate without one stays.

**Outcome.** Each finding becomes a package filed on the tracker: a rewrite,
a removal, a split suite or a lane change, with its numbers in the issue. Never
edit a test in a live lane to act on the audit; the lane belongs to its
package. Record the numbers and the packages filed in the retrospective's
test-cost section (`assets/retrospective-template.md`) and in the epic's
progress log.

## Troubleshooting

### A package has been active a long time

Check whether the branch has recent commits.

- **No recent commits:** the worker may be stuck. Look for a `BLOCKER.md`. If
  there is none, the package is producing no movement, and the cycle contract
  and stopping condition in `coordination.md` apply.
- **Slow commits:** the package may be larger than its boundary suggested.
  Consider splitting it (`cell.md` §Sizing) as a new package, not by widening
  the live lane.

### Two packages each depend on the other

Work out which dependency is real. Either cut one package differently so the
cycle breaks, or merge one first, rebase the second onto it, and merge the
second. Because dependencies are declared in three places that must agree
(`SKILL.md` §Seven invariants), fix all three.

For a merge that conflicts or a wrong merge, see `merge-procedure.md`.

## When to escalate

Escalate beyond the coordinator when:

- two packages have a genuine, unresolvable dependency conflict;
- a blocker needs an architectural decision or missing context you cannot
  supply;
- several packages fail their tests after merge;
- scope violations are systematic, which points at how lanes are designed
  rather than at one package;
- CI or deploy infrastructure breaks.

To escalate:

1. Write down the context, what you tried and why you are stuck.
2. File a tracker issue and share it with the team.
3. Pause dispatching new packages until it is resolved.
4. Resume with the adjustments the decision calls for, and log them.
