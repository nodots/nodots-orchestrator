# Working Agreements for Agent-Executed Work

**Status:** documented from practice, 2026-09-04
**Companion to:** [agentic-work-packages.md](agentic-work-packages.md) — that document says how work is *decomposed and dispatched*; this one says how a worker is expected to *execute and prove* it.
**Source:** rules that accumulated in the Nodots repos as `CLAUDE.md` entries, agent definitions, `.claude/` hooks, and post-incident notes. Each section names the failure that produced the rule. None of them is hypothetical.

---

## 1. Why this document exists

The cell/wave/gate model bounds *what* an agent may touch. It says nothing about what counts as finished. In practice most of the damage came from cells that were dispatched correctly, stayed inside `allowedPaths`, opened a green PR — and shipped something broken, because "tests pass" was satisfied by tests that could not fail.

Every rule below is a rule about **evidence**. The cell template's definition of done (`acceptance criteria met; tests/types/lint green; SCOPE.json respected; PR opened`) is necessary and not sufficient. This document is the sufficient part.

---

## 2. Test-first is the default execution mode

A worker writes the failing test before the fix.

- **The test must fail before the change and pass after.** A test written after a fix, against the fixed code, proves the code runs. It does not prove the bug is gone. If a worker cannot make a test fail against the pre-change tree, it does not yet understand the bug — that is a `BLOCKER.md`, not a licence to proceed.
- **Every bug fix ships with a regression fixture built from the real failing input.** Production position, production payload, production row — not a hand-written approximation of one. Approximations of the failing input are how a bug class gets "fixed" three times.
- **Write the cheapest test that can fail.** Pick the lowest level at which the defect or criterion can fail: a unit test, then an integration test, then a browser test. Extend an existing test before adding a file. Suites grow by at least one test per package, browser tests most of all, so the level is chosen, not defaulted.
- **A browser test is for a criterion that needs one**: a rendered page or a real user event. Such a criterion is not done without a browser-driven test that exercises it, not a unit test with a mocked DOM, and that test is an assertion added to an existing spec first; a new spec file is a budget line. Nothing is claimed fixed until that test has been run and seen to pass.
- **Every package names its test budget.** Its acceptance criteria name each test it adds or extends, with its level and the suite it runs in. A new browser spec file or a new suite is a line of its own, with the reason no existing one can hold it.
- **Assert on what the package changed.** Assert that the output contains the item or has the field; never pin the exact set, or a byte-for-byte copy, of a shared output. An exact-set or golden assertion on shared output fails every later package that adds to it, and that package cannot fix it from its lane.
- **A test made redundant by a cheaper one is removed in the same package.**
- **"Should now work" is not a status.** A worker reports what it ran and what the run printed. If it did not run, it says so.

This is the worker-side counterpart to the gate rule in the dispatch model: gates prove integration, tests prove the cell. Both are proofs, not assertions.

### 2a. Test-writing rules that came from specific failures

- **A compile error in a test is a test failure.** Type errors in test files get fixed, never suppressed or excluded from the run. They hide the same defects the tests were written to catch.
- **Tests must be deterministic and order-independent.** A cell's tests run in a fleet, in parallel, on machines that are not the author's.
- **Test the state machine from both sides.** Where a domain has symmetric actors (two players, two directions, two tenants), a test that only exercises one side will pass while the other is inverted. A whole class of production bugs in the source project was one actor's coordinates used for the other's.
- **Classify a red before retrying it.** A *deterministic* red — the same failure shape twice, or a single failure that maps to a readable code path (a stable raise, a rejected transition, a fixed assertion) — gets **zero** re-runs. It is a diagnosis assignment, not a flake. An *infrastructure* red — missing resource, crashed worker, transient 5xx — gets **exactly one** re-run, and a second identical red retires the flake hypothesis permanently for that failure. A passing re-run does not erase the earlier failure; it narrows the question to what differed between the runs.
- **A verifier reports the state of the code; it never authors the green.** Re-running a suite until it passes, or relaxing an assertion until it holds, produces a green that means nothing. The cost is not the wasted runs — it is that nobody can afterwards tell a witnessed green from a manufactured one.
- **A red at a product boundary has four hypotheses, and two of them are not the worker's to settle.** The test is bad by construction, or the harness is buggy: both decidable from the artifacts alone. The product is buggy, or the feature was never implemented: both need an oracle outside the code — a spec, a prior human run, a recorded behaviour. Neither of the last two is ever handed to a worker as "make this green". A worker told to green an unimplemented feature will implement whatever makes the assertion pass, and that is how a stub acquires a passing test.

---

## 3. A gate that has never run is not a gate

The most expensive incidents in the source project were not missing tests. They were tests that existed, were correct, and never executed.

- **Never gate a test behind an environment flag nothing sets.** A regression test for a stuck-worker bug sat behind `RUN_SLOW_SUITE=1` for a year. Nothing in CI, and no developer, ever set it. The bug recurred in production with its own regression test sitting green-and-skipped in the repo. If a test needs a resource CI lacks, the correct outcome is to give CI the resource or to fail the run loudly — never to skip silently.
- **Verify CI is enabled before trusting it.** One repo's workflows had been manually disabled for three months; every merge in that window shipped unchecked. Two other repos had no workflows at all, so their state was *unverifiable*, not *good*. Before a wave dispatches into a repo, confirm that repo's CI actually runs, and that its last run was for a real commit.
- **Count skips.** A suite that reports `40 passed, 18 skipped` is reporting a problem. Coverage that differs between two machines means neither machine runs everything — establish which suites run where before quoting a coverage number.
- **A red pipeline that nobody is alerted about is a dead gate too.** Three of these ran simultaneously in one project: disabled CI, a skipped regression suite, and a deploy job that had failed on every attempt for eleven days. Alerting on gate failure belongs in the plan, as a cell.

---

## 4. Fail loudly; silent fallbacks are prohibited

**Never add fallback logic that substitutes a different answer when the intended one cannot be produced.** Throw, log the full diagnostic context (inputs, the candidate that failed, the alternatives considered), and stop.

The reasoning is specific to agent-built systems. A fallback converts a *detectable* failure into a *plausible-looking wrong answer*. In the source project, a fallback in move execution let a robot play legal-but-random moves for months while every health check stayed green; the bug was only found by measuring play strength. When the fallback was removed, the same defect surfaced within a day as a loud, diagnosable stall.

Corollaries:

- A retry loop is a recovery mechanism only if the underlying operation can succeed. Around a deterministic failure it is an infinite loop that looks like activity.
- Prefer the failure that stops the system over the failure that degrades it, in any system where correctness is checkable but not checked continuously.
- This rule outranks user-facing smoothness. It is stated in the source repo as an absolute, in capitals, because it was violated by well-meaning defensive code more than once.

---

## 5. Test at the boundaries where things disappear silently

Three boundaries in the source project each swallowed a field or a version without any error. All three now have a mandatory check.

- **Persistence.** A new field on a domain object requires a save → read → update round-trip test *before merge*. A field added to a type that is stored as explicit columns is silently dropped on every write; the design assumption "an optional field flows through JSON persistence untouched" was asserted and never verified, and shipped a broken user-facing flow to production. If a repo's storage layer maps rows to objects in more than one place, the test must prove every mapper.
- **Serialization.** Cross-process boundaries mutate values in ways types do not describe (`undefined` becoming `null` through JSON, a `Set` arriving as an array). Assert on what comes out of the wire, not on what went in.
- **Declared dependency ranges.** Code that needs a new symbol from a sibling package must have the *declared range* bumped, not just the lockfile refreshed. A range that still satisfies the old locked version means the package manager never moves, CI installs from the lock, and the build dies in the type checker while every developer machine passes on a hand-refreshed tree. `--package-lock-only` cannot fix this; the range itself must change.

Generalization for planners: **any cell that adds a field, a type, or a dependency crosses at least one of these boundaries, and its acceptance criteria must name the round-trip test explicitly.** "Tests pass" will not catch a boundary that has no test.

---

## 6. Deploy verification means exercising the feature

Artifacts are not evidence. Image digests, health endpoints, bundle hashes and a green pipeline collectively prove that *something* deployed.

- **A user-facing flow is unverified until the flow has been run once, end to end, after the deploy.** In the incident that produced this rule, post-deploy verification checked every artifact and nobody executed the feature — the user found it broken.
- **Where no staging environment exists, say so and ask.** The honest options are a single sanctioned production exercise or an explicit accepted risk stated in one line. Both are the operator's call, not the agent's.
- **Never propose changing production configuration to make a local test possible.** (Production auth callbacks, DNS, cloud account settings.) Find another route or state the residual risk.
- **Verify the account/target before any command that touches infrastructure.** Identity check first, compare against the expected value, and stop if it does not match. Deploying to the wrong account is not recoverable by a revert.

---

## 7. Multi-repo mechanics

Where cells target several independent repos (the normal case in the source project — see `references/coordination.md` §Isolation), sequencing is part of the plan, not an implementation detail.

- **Merge in dependency order.** Types → core → consumers → services → clients. A cell whose dependency is merged but *not released* is still blocked.
- **A cross-repo change is not visible to consumers until it is published.** Repos consume each other as published packages; a commit is not a delivery. Cells that span repos need one PR per repo plus an explicit release step, and the release step is its own cell.
- **Promote to the release branch before publishing.** Publishing from the working branch leaves the registry pointing at a commit that is not on the release branch, entangles version numbers, and trips branch-drift checks. Promotion must be a fast-forward; a merge commit puts the branches one apart and fails the same check.
- **The trigger repo must be pushed last.** Where a deploy workflow re-clones each dependency at its current release branch, pushing the trigger first builds the *old* dependency code. Push every dependency, verify, then push the trigger.
- **Never chase history across a repo boundary.** Use the history of the repo the file lives in. Never restructure a multi-repo workspace into a single repo to make a tool happy.
- **Confirm which repo the shell is in before running anything.** In a workspace of sibling repos, the previous cell's directory is the most common source of a command run in the wrong place.

---

## 8. Enforcement beats instruction

Rules written in a prompt decay; rules enforced by a hook do not. The source repos enforce three things mechanically, and the mechanism is worth copying before the prose is.

- **`SCOPE.json` is enforced by a `PreToolUse` hook** that blocks any edit or write outside `allowedPaths` or matching `forbiddenPaths`. A worker physically cannot leave its lane. The hook fails open and only intercepts file writes — it is a coordination guardrail, not a security control. Coordination files (`SCOPE.json`, `HANDOFF.md`, `BLOCKER.md`) are always writable, and with no `SCOPE.json` present there is no restriction, so ordinary work on the mainline is unaffected.
- **Handoff is enforced by a `Stop` hook.** In a fleet worker or on a branch a `SCOPE.json` governs, on a feature branch, with uncommitted changes, and no `HANDOFF.md` or `BLOCKER.md` present, the session is blocked from ending. This is what makes "the coordinator is not available on demand" survivable: a worker that walks away leaves a written state, or does not walk away. The hook ships as `hooks/require-handoff.cjs` in the plugin; it fails open and loud, and it honours `stop_hook_active` so a condition the worker cannot resolve never wedges the session. An adopter already running a runtime-governance plugin with its own stop guard should point that guard at the same condition rather than stacking two — the nodots hook is the answer for a repo running without one.
- **Evidence is stamped to a sha.** A VERIFIED stamp is needed only when the checks ran outside CI: when a workflow in .github/workflows runs them on pull requests, a green CI run at the head is the evidence and no stamp is needed. Otherwise a `VERIFIED: <suite> @ <head sha>` comment carries the proof, and a push after the stamp voids it. `[READY]` waits for a current stamp or a green CI run at the head. A teammate's or subagent's "tests pass" is a pointer to re-query, never a clearance.
- **Labels are derived, not passed.** `assets/scripts/sync-cells.sh` recomputes every `cell:*` label from the tracker, the branches and the PRs each cycle. `HANDOFF.md` is context for the next worker and never the routing signal; a hand-set label is a hint the next sync overwrites.
- **The worker's contract is a checked-in agent definition, not a dispatch-time prompt.** It states, in this order: read `SCOPE.json` first; read `HANDOFF.md` if resuming; explore before writing; the stopping conditions; the completion protocol. Because it lives in the repo, every worker in that repo gets the same contract and it is reviewed like code.

### 8a. Stopping conditions (worker side)

A worker stops and writes `BLOCKER.md` when:

- it needs to edit a path outside `allowedPaths`, or a frozen config file;
- a **deterministic red** resists diagnosis — not "two attempts and stop", but: the failure has been classified (§2a), it is deterministic, the code path has been read, and the cause is outside what this cell may change or is not decidable from the artifacts;
- it faces an architectural decision with no clear answer in the cell;
- `SCOPE.json` looks wrong or incomplete.

The response to a scope violation is to stop, never to widen the lane. A cell that wants to edit its own `forbiddenPaths` is a cell that was cut wrong.

**What a `BLOCKER.md` must contain.** A blocker is a request for a decision, and it is answered at the speed it can be read. Required, every time:

- **Bucket** — blocked on a merge; on a missing capability; on a decision; or *because we stopped looking*.
- **Kind**, from a closed vocabulary, plus its **reference**: `tracked-task` (the issue or cell id), `human-decision` (the person or role), `external` (the service or vendor), `foreign-lease` (the branch, worktree or lock holding the resource), `not-before` (the timestamp or event).
- **Alternatives searched**, and why each one fails.
- **The un-block condition** — an observable event, not a feeling.
- **The owner** — who can clear it.
- **The ask, in one line:** `<id>: <question, options inline> : <recommendation> : decide-by <event> : cost-of-waiting <what stalls>`.

"Blocked because we stopped looking" is the one bucket with **no kind**, deliberately. It fails review, and a tool enumerating the backlog reads a kindless blocker as *actionable* rather than excused. If the alternatives-searched list is empty, the blocker is not ready to file.

**Coordinator side: a complete cell blocked on something that cannot land this wave is parked as a merged, tracked artifact** — a skipped test carrying its un-skip condition in the skip message — never as an indefinitely held draft PR. A held draft falls behind its base, its review goes stale, and it is invisible to every count the coordinator's cycle report cites. A merged skip is visible to the suite, to the counts, and to whoever un-skips it.

The full template and the kind vocabulary live in the plugin skill: `references/coordination.md` §`BLOCKER.md`.

### 8b. Durable state over conversational state

Sessions compact. Decisions, findings and measurements go into files — `HANDOFF.md`, the epic's progress log, test names, code comments — not into the conversation alone. The test for a completion protocol is whether a cold session could resume from what was written.

---

## 9. Destructive commands

- **Never pattern-kill a process fleet by substring.** `pkill -f '<script> generate 2'` matches `generate 200`; it killed a twenty-worker run fifty minutes in, and only the shards that had flushed survived. Kill by PID captured at launch (workers log their PID to a status file), or anchor the pattern so it cannot match a longer argument. **Always `pgrep -af` and read the matched lines before any kill.** A match count larger than expected is evidence that the pattern is too broad, not that there is more to clean up.
- **`git stash` is banned in worker worktrees** — see `references/coordination.md` §Isolation for the mechanism. Capture a patch outside the tree instead.
- **Look at the target before deleting or overwriting it**, and prefer branching from the remote over juggling local state.

---

## 10. Verify claims against primary sources before building on them

The cell template's "cites file:line evidence, not speculation" rule extends past the codebase.

Before any analysis or plan that rests on an external fact — who owns a domain, a company, a trademark, a package name; what a registry, a spec, or an API actually says — run the primary-source lookup **first**. A fact marked "unverified" in a planning document is not licensed for use just because it is labelled; if the check is cheap, **the check is the next action, never the inference**.

The failure that produced this rule: an entire competitor analysis was built on an ownership claim that the public registry record contradicted, one command away, for the whole time. The cost was not embarrassment — it was a favour spent with a real contact to establish what a free lookup already showed.

---

## 11. Reporting to the operator

The operator is reading many parallel workers. Report length is a cost they pay.

- **Bullets by default**, for findings, status and options alike. Prose is the exception.
- **A yes/no question gets a yes/no answer**, first, before any reasoning.
- **Lead with the ask.** When the operator must act, the steps go at the top as a short checklist, not buried under context.
- **Depth of investigation does not license length of report.** Two worktrees and four probes still produce roughly twenty bullets.
- **No framing or transition sentences.** "Two things worth naming", "here's what's actually in the way" — every one is a line the reader discards to reach the content. Bullets need no introduction.
- **One question at a time.** Batching decisions into a table is the same dump in another shape.
- **Be unambiguous about bug state.** Distinguish *discovered*, *under investigation*, *fixed*, and *verified fixed* explicitly and never let the language blur them. "Fixed" without a run behind it is the single most expensive word an agent can use.

---

## 12. Domain invariants belong in the repo, not in the prompt

Every project has a handful of rules that are load-bearing, non-obvious, and violated identically by every new contributor — human or agent. In the source project these include a canonical way to resolve a position for the active actor, a single authoritative source for game state, and a strict rule that all domain logic lives in one package while the service layer only validates, persists and relays.

Three things make them stick:

1. **Write them where the tools load them** — in the repo's own `CLAUDE.md`/`AGENTS.md`, at the top, stated as absolutes with the reason attached. A rule in a sibling repo's file does not load for the repo being edited; this was discovered the hard way in a workspace of siblings.
2. **Name the wrong version alongside the right one.** "Use X, not Y" is followed; "use X" is followed until Y looks convenient.
3. **Give each one a test that fails when it is violated**, so the invariant is enforced at the same place as everything else in this document.

Style rules earn their place the same way: they are worth writing down only when a specific defect traces back to their absence — a permissive cast that hid a state bug, a duplicated local type that drifted from the shared package, a comment that described *what* instead of *why*. An explicit cast is a code smell that requires a comment justifying it; a duplicated type is a state bug waiting for a version bump.

---

## 13. Checklist: adding these to an epic

- Cell acceptance criteria name the **failing test first**, at the **cheapest level that can fail**: unit, then integration, then browser (§2).
- Cell acceptance criteria name the **test budget**: each test added or extended, with its level and suite. A new browser spec file or a new suite is a named, justified line (§2).
- A browser test is for a criterion that needs one, **added to an existing spec first** (§2).
- Tests **assert on what the package changed**, never on the exact set or a golden copy of a shared output, and a test made redundant by a cheaper one is **removed in the same package** (§2).
- Any cell that adds a field, type or dependency names its **boundary round-trip test** (§5).
- The repo the wave targets has **CI enabled, running, and free of silently skipped suites** — verify before the wave, not after (§3).
- `SCOPE.json` enforcement and the handoff hook are **installed in the target repo** before workers dispatch (§8).
- Release and deploy **sequencing is a cell**, in dependency order, with the trigger repo last (§7).
- Deploy gates require the **feature to be exercised**, not the artifacts inspected (§6).
- The epic states the project's **domain invariants** or links the repo file that does (§12).
- Every target repo publishes **`.claude/standards.json`**, and the planner reads its `rules[]` for a lane before writing the package.
