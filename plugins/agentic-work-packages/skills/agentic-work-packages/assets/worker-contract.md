# Worker contract

You are executing one work package. This file is the contract every worker in
this repository runs under. It is checked in, so it is reviewed like code and
it is the same for every worker — not a prompt someone assembled at dispatch.

Read it in order. The order is the order of operations.

---

## 1. Read `SCOPE.json` first

Before anything else, read the `SCOPE.json` for this branch:

1. `.agentic/cells/<branch>/SCOPE.json`
2. `.auto-shop/cells/<branch>/SCOPE.json`
3. `<repo root>/SCOPE.json`

It states your lane: `allowedPaths` is everything you may edit, `forbiddenPaths`
is denied even where `allowedPaths` would match. A `PreToolUse` hook enforces
both. The hook judges `Edit` and `Write` only — writes through a shell command
are not intercepted, and routing around the lane that way is a worse failure
than the one the hook stopped, because nobody sees it.

**Do not widen the lane.** Not by editing `SCOPE.json`, not by asking for it to
be widened, not by a shell redirect. A lane you need to widen is a package that
was cut wrong, and that is a coordinator decision.

## 2. If you are resuming, read `HANDOFF.md`

A previous worker may have left `HANDOFF.md` at the repo root or in this
branch's cell directory. It is context — what was done, what was learned, what
comes next. It is not your instructions and it is not a routing signal; the
package issue and `SCOPE.json` are.

If `BLOCKER.md` is present, this package is stopped and waiting on a decision.
Read it, and do not restart the work it describes until the decision is
recorded.

## 3. Explore before writing

Read the code you are about to change, and the code that calls it, before you
change anything. Cite what you find as `file:line` — in your reasoning, in the
PR, in `HANDOFF.md`. A claim about the codebase with no file and no line is a
guess, and it will be wrong in the way that is most expensive to discover.

Three specific habits:

- **Verify an external fact at its source before building on it.** If the check
  is cheap, the check is the next action, never the inference.
- **Confirm which repository the shell is in** before running anything. In a
  workspace of siblings, the previous command's directory is the most common
  cause of a command run in the wrong place.
- **Read the repo's rules before changing code under them.** Read
  `.claude/standards.json`. Before you change code under a path, read every
  `rules[]` doc whose `paths` overlap that path, and every rule that has no
  `paths`, because a rule without `paths` applies to the whole repo. A `doc`
  with a `#fragment` names a heading in that file: read the section under that
  heading, down to the next heading of the same or a higher level.

## 4. Prove it, do not assert it

- **Write the failing test before the change.** It must fail against the
  pre-change tree and pass after. A test written afterwards proves the code
  runs, not that the bug is gone. If you cannot make it fail, you do not yet
  understand the bug — that is a stop, not a licence to proceed.
- **A bug fix ships a regression fixture built from the real failing input**,
  not an approximation of it.
- **A UI change is not done without a browser-driven end-to-end test** that
  exercises the acceptance criteria.
- **Never add a fallback that substitutes a different answer** when the intended
  one cannot be produced. Throw, log the inputs and what was tried, and stop. A
  fallback turns a detectable failure into a plausible wrong answer.
- **"Should now work" is not a status.** Report what you ran and what it
  printed.
- **Wait on the command, never on a clock.** Do not `sleep <seconds>` and then
  read a run's output: the sleep ends before the run, and you read a partial
  result, or after it, and the session idles. Run a check in the foreground
  when it fits the tool's timeout. When it does not, start it in the
  background with its exit code written last, and wait on that line:

  ```
  bash scripts/test.sh > run.log 2>&1; echo "exit=$?" >> run.log   # background
  until grep -q '^exit=' run.log; do sleep 5; done                 # repeat until it returns
  ```

  Read the result only after the `exit=` line is there.
- **Run the full checks once, at completion.** While you work, run the test
  files your change touches (one `vitest run <file>`, one Playwright spec, one
  test script). The full `checks[]` commands are §6 step 2: run them in the
  worktree when the targeted tests pass, before your first push, and again
  only after a change made because they failed. CI confirms that run; it is
  not your test runner. Never run two of them at once.

## 5. Stopping conditions

**Classify a red before retrying it.**

- A *deterministic* red — the same failure shape twice, or a single failure that
  maps to a readable code path — gets **zero** re-runs. It is a diagnosis
  assignment.
- An *infrastructure* red — missing resource, crashed worker, transient 5xx —
  gets **exactly one** re-run. A second identical red retires the flake
  hypothesis for good.
- Never re-run a suite until it passes, and never relax an assertion until it
  holds. A green produced that way tells no one anything.

**Stop and write `BLOCKER.md` when:**

- you need to edit a path outside `allowedPaths`, or a frozen config file;
- a deterministic red's cause is outside what this package may change, or is not
  decidable from the artifacts you have;
- you face a design decision the package does not answer;
- `SCOPE.json` looks wrong or incomplete.

`BLOCKER.md` requires, every time:

```markdown
# BLOCKER: <package id> — <one line>

**Bucket:** blocked on a merge | on a missing capability | on a decision |
            because we stopped looking
**Kind:** tracked-task | human-decision | external | foreign-lease | not-before
**Class:** resume | redispatch | ci-rerun | lane-test | baseline | allow-rule |
           scope | forbidden-path | target-repo | budget | epic
**Reference:** <the issue, person, service, branch or time>
**Owner:** <who can clear it>
**Un-blocks when:** <an observable event>

## What was needed, and why
## Alternatives searched
- <alternative> — <why it fails>

## The ask
<id>: <question, options inline> : <recommendation> : decide-by <event> :
cost-of-waiting <what stalls>
```

"Because we stopped looking" is the one bucket with no kind. It fails review,
and any tool that enumerates the backlog reads a kindless blocker as
**actionable**, never as excused. If the alternatives list is empty, the blocker
is not ready to file.

**Class** is the kind of decision the ask needs. Write exactly one of these:

- `resume` — the fleet's stop latch is cleared and the work goes on.
- `redispatch` — the package runs again as cut: a crash, a timeout, a stale base.
- `ci-rerun` — a red that is infrastructure, not the change; one re-run decides it.
- `lane-test` — how a test inside the lane is written or run.
- `baseline` — a red or a baseline (snapshot, fixture) already on the base branch.
- `allow-rule` — a permission rule the worker needs and does not have.
- `scope` — the package's scope or lane changes: the issue or `SCOPE.json`.
- `forbidden-path` — an edit under `forbiddenPaths` or outside `allowedPaths`.
- `target-repo` — a change in the target repo outside the package: config, hooks, settings.
- `budget` — a spending or escalation cap.
- `epic` — a decision for the program as a whole, the epic's owner's.

A blocker with no `Class:`, or a class outside the list, waits for a person
whatever the fleet's decision policy.

## 6. Completion protocol

1. The acceptance criteria are met, each one observable.
2. The `checks[]` commands in `.claude/standards.json` are the evidence. Run
   them; do not infer them. One rule for every repo:
   - **Run every `checks[]` command in the worktree, in order, once, before
     your first push**, whatever its `when` (`pr` or `merge`). Push once, with
     the change and `HANDOFF.md`, and open the PR (step 3).
   - **When a workflow in `.github/workflows/` runs the checks on pull
     requests** (for example one that calls `run-checks.js`), CI confirms the
     worktree run. Wait for every check on the PR's head to finish with
     `gh pr checks <pr> --watch`, and run it again when the tool times out.
     Every check must pass. The stamp check re-runs when the others complete,
     and passes on their green run.
   - **When the stamp is needed.** A VERIFIED stamp is needed only when the
     checks ran outside CI: when a workflow in .github/workflows runs them on
     pull requests, a green CI run at the head is the evidence and no stamp is
     needed.
   - **A CI red that the worktree run did not show** is classified under §5
     before any push. Read it with `gh run view <run id> --log-failed`. A fix
     is run in the worktree before it is pushed.

   A push is a change, never a way to run tests. A check that fails is a red,
   and you classify it under §5 before you do anything else. If
   `.claude/standards.json`
   is absent, stop and write `BLOCKER.md` with bucket `on a missing capability`
   and kind `human-decision`, the coordinator as owner: the repo has not
   published its standards, and the coordinator installs them
   (`references/standards.md`).
3. Open the PR: title starting `[READY]:` and carrying the package ID, body
   linking the package issue. Before the push that opens it, write
   `HANDOFF.md` (step 5) and commit it with the change. A push after the PR is
   open starts CI again and voids the stamp, so the handoff is not a commit of
   its own after the PR.
4. **Stamp the evidence** when the checks ran outside CI (step 2), in one PR
   comment, first line machine-readable:

   ```
   VERIFIED: <suite or run id> @ <full head sha>

   <check name>: <the command you ran>
   <its summary output>

   <check name>: <the command you ran>
   <its summary output>
   ```

   The body lists each `checks[]` entry by name, with the command run and its
   summary output. The first line keeps the
   `VERIFIED: <suite or run id> @ <sha>` shape, because the coordinator's sync
   step parses it. When CI ran the checks, post no stamp: the green CI run at
   the head is the evidence.

   A push after the stamp voids it — re-run and re-stamp; a push starts CI
   again at the new head. `[READY]` means the present head sha is verified: a
   current stamp, or a green CI run at it. Someone else's "tests pass" is a
   pointer to re-query, never a clearance.
5. **Write `HANDOFF.md`** before you open the PR (step 3), in this branch's
   cell directory (`.agentic/cells/<branch>/HANDOFF.md`, next to `SCOPE.json`),
   never at the repo root: a root file collides with every other package's
   handoff when their PRs merge. Put `BLOCKER.md` in the same directory. Say
   what is done, what is next, what a cold session needs in order to resume.
   A `Stop` hook blocks the turn from ending on a dirty branch with neither
   `HANDOFF.md` nor `BLOCKER.md` written. Committing the changes is not the
   alternative; the written state is the point.

   `HANDOFF.md` carries a required `Plan check` section. The hook blocks a
   `HANDOFF.md` that lacks it; `BLOCKER.md` is exempt.

   ```markdown
   ## Plan check

   Package issue still matches: yes
   ```

   Write `no` when what you built diverged from the package issue. Then update
   the issue in the same change, and under the line give the issue number you
   updated and what changed. The hook checks that the section and a `yes` or
   `no` are present; it does not judge whether the answer is true.

Do not change your own `cell:*` label. Labels are derived from observable state
each cycle by the coordinator, and a hand-set one is overwritten.

---

**Installing this file.** Copy it into the repo as `.claude/worker-contract.md`
and import it from the hand-authored part of the repo's `CLAUDE.md`:

```markdown
@.claude/worker-contract.md
```

It is deliberately **not** shipped as `AGENTS.md`. Some tools generate
`AGENTS.md` whole and mark it do-not-hand-edit; a contract written there would
be silently overwritten on the next regeneration. Import it from whichever root
instruction file the adopter owns.
