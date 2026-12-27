# BLOCKER: Q0.4 — the worker session may not edit `.claude/worker-contract.md`

**Bucket:** on a missing capability
**Kind:** human-decision
**Class:** allow-rule
**Reference:** #532; `.claude/worker-contract.md` (in `allowedPaths`)
**Owner:** the coordinator (Ken Riley)
**Un-blocks when:** the worker session can `Edit` `.claude/worker-contract.md`, or a person copies the asset over it on this branch

## What was needed, and why

#532 needs `.claude/worker-contract.md` to stay byte-identical to
`plugins/agentic-work-packages/skills/agentic-work-packages/assets/worker-contract.md`.
`scripts/test.sh:107-113` checks this. The asset is edited on this branch. The
`Edit` on the installed copy was denied automatically: "Claude requested
permissions to edit .../.claude/worker-contract.md which is a sensitive file".
The session has no approval surface. The path is in `allowedPaths`, so the
lane allows the edit. The block comes from the harness's sensitive-file
guard on `.claude/`, not from the lane hook.

Done on this branch, committed:
- `plugins/fleet/tests/standards-launch.test.sh` (G, H): the test came first.
  It failed 5 of 81 before the change and passed 81 of 81 after.
- `plugins/fleet/src/launch.js` `standardsLines`: both branches tell the
  worker to run every check in the worktree once, before its first push,
  whatever its `when`. "Do not run them all here" is removed.
- The asset contract: the §4 bullet "Run the full checks once" and §6 step 2,
  now one rule for every repo. The bullet "Write the failing test before the
  change." is unchanged.

Not done: `.claude/worker-contract.md`, so it is not identical to the asset
and `bash scripts/test.sh` fails its identity check. No PR is open.

## Alternatives searched

- `cp` the asset over the copy in Bash — this gets around a permission the
  harness refused. The contract (§1) calls routing around a guard through the
  shell a worse failure than the guard.
- Revert the asset so the two stay identical — then the contract keeps the
  old rule, and the package's acceptance criteria ("§6 has one completion
  rule", "byte-identical") are not met.
- Open the PR as it is — CI fails the identity check. That is a deterministic
  red with a known cause, so the PR would be red by design.

## The ask

Q0.4-a: How does `.claude/worker-contract.md` get updated? (a) Grant the
worker an allow rule such as `Edit(.claude/worker-contract.md)` and
redispatch. (b) A person runs
`cp plugins/agentic-work-packages/skills/agentic-work-packages/assets/worker-contract.md .claude/worker-contract.md`
on this branch, then the worker resumes for checks, PR and stamp.
Recommendation: (b) now, and (a) for later packages that touch the installed
copy. Decide by: the next dispatch cycle. Cost of waiting: Q0.4 is stalled.
The prompt change is ready but cannot merge apart from the contract.
