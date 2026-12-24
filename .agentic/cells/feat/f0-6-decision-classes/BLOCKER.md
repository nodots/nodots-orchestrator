# BLOCKER: F0.6 — the installed contract copy .claude/worker-contract.md cannot be written from this session

**Bucket:** on a missing capability
**Kind:** human-decision
**Class:** allow-rule
**Reference:** nodots/nodots-orchestrator#493; branch feat/f0-6-decision-classes at 5703c58
**Owner:** coordinator (nodots)
**Un-blocks when:** `.claude/worker-contract.md` on this branch is byte-identical to `plugins/agentic-work-packages/skills/agentic-work-packages/assets/worker-contract.md`

## What was needed, and why

The package adds `**Class:**` to the BLOCKER header in the worker contract and
its installed copy, which `scripts/test.sh:107-113` requires byte-identical.
The asset copy is done (commit 5703c58). `.claude/worker-contract.md` is in
`allowedPaths`, but the session's permission layer treats `.claude/` as a
sensitive path and refuses every write to it without an approval prompt, and
this session has no one to answer one: the Edit tool and `cp` were both
denied ("requested permissions to edit .claude/worker-contract.md which is a
sensitive file").

Until the copy is made the branch fails the byte-identity check, so no
`[READY]` PR is opened. Everything else in the package is done and tested:
`tests/decision-classes.test.sh` 37/37 (written first, committed at cc033f7,
35 of 37 failing before the change); `unblock` 127, `unblock-parse` 37,
`config` 39, `config-layers` 59, `worker-permissions` 39, `cycle` 126,
`parked-after-pr` 30, the doctor and UI config suites, all 0 failed.

## Alternatives searched

- Edit tool on `.claude/worker-contract.md` — denied: sensitive file, no approval surface.
- `cp` of the asset over it — denied the same way.
- Writing it through another shell route (node, git plumbing) — that routes around a permission control the contract forbids routing around (§1).
- Leaving the asset copy unchanged and documenting `Class:` only in `references/coordination.md` — the package issue requires the contract field, and the worker contract is what workers read.

## The ask

F0.6-a: How does the installed contract copy get made? (options: the coordinator runs `cp plugins/agentic-work-packages/skills/agentic-work-packages/assets/worker-contract.md .claude/worker-contract.md` on this branch, commits it, and relaunches F0.6 to open the PR and stamp it | relaunch F0.6 in a session that allows writes under `.claude/` | split the contract copy out to a follow-up package and drop it from F0.6's acceptance) : (a), a one-line copy; the rest of the package is done : decide-by the next F0.6 dispatch : cost-of-waiting F0.7 (#486), which depends on this branch, cannot start.
