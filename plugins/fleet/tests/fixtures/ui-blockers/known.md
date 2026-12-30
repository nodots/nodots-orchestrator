# BLOCKER: P2.1 — the gate is red and this session cannot read why

**Bucket:** on a missing capability
**Kind:** human-decision
**Class:** allow-rule
**Reference:** PR acme/api#41
**Owner:** coordinator
**Un-blocks when:** the failing test is recorded on the PR

## What was needed, and why
The failed job's log.

## Alternatives searched
- `gh run view --log-failed` — denied in this session

## The ask
P2.1-a: who reads the log? Options: (a) the coordinator, (b) allow the worker : recommend (b) : decide-by next cycle : cost-of-waiting the PR stays open
