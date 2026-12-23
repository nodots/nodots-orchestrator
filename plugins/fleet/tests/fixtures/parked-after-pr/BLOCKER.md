# BLOCKER: T2.1 — the PR is open, and CI fails in a file outside this lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Reference:** PR on `feat/t2-1`; package issue #10
**Owner:** coordinator
**Un-blocks when:** the coordinator decides T2.1-a and the decision is recorded on the epic

## What was needed, and why

The `[READY]` PR is open on `feat/t2-1`. Its CI run then failed in
`config/limits.json`, which `forbiddenPaths` denies in this lane, so the red
cannot be fixed from this branch.

## Alternatives searched

- Edit `config/limits.json` here — it is in `forbiddenPaths`.
- Relax the failing assertion — the worker contract forbids relaxing an assertion until it holds.

## The ask

T2.1-a: How does T2.1 reach a green CI? (options: widen the lane to config/limits.json and send the worker back | land the config change in its own package first, then send the worker back) : land the config change in its own package first, since the lane stays as cut : decide-by the next T2.1 dispatch : cost-of-waiting the PR stays red and T2.1 does not merge.
