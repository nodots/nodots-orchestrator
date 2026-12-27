# BLOCKER: Q0.6 — a fleet test outside the lane encodes the old rule, and the worker may not edit `.claude/worker-contract.md`

**Bucket:** on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** #538; `plugins/fleet/tests/gate-x1-external.test.sh:196` (not in `allowedPaths`); `.claude/worker-contract.md` (in `allowedPaths`, refused by the harness)
**Owner:** the coordinator (Ken Riley)
**Un-blocks when:** `gate-x1-external.test.sh` is in this package's lane, or a person changes it on this branch, and `.claude/worker-contract.md` matches the asset on this branch

## What was needed, and why

The rule from #538 is done and committed on this branch. A `[READY]` PR is
verified at its head when it has a current stamp, or when every check other than
the stamp check passed and at least one ran
(`stamp.js` `verifiedAtHead`/`ciEvidence`). `check-stamp.js`, `ready.js`,
`merge.js`, `stamp-check.yml`, the asset contract, the launch prompt and both
working agreements apply it. See `HANDOFF.md`.

Two things stop the PR:

1. **`plugins/fleet/tests/gate-x1-external.test.sh:196`** asserts
   `no VERIFIED stamp at <HEAD3> removed` after the worker pushes HEAD3. The
   fixture's gh stub keeps the PR's `statusCheckRollup` from the earlier
   `green "$PR" "$HEAD2"` call (`gate-x1-external.test.sh:89-99`). At HEAD3 it
   still reports `test SUCCESS`. Under the new rule that green run verifies
   HEAD3, so `ready.js` classifies the PR `reviewer not finished at head`. The
   label still comes off (line 195 passes), but the reason differs. On GitHub,
   the checks at a new head start pending, so the fixture describes a state
   that cannot happen. CI runs this test: `scripts/select-tests.sh:75` maps
   `plugins/fleet/*` to every fleet test. The file is not in `allowedPaths`.
   The run: `FAIL 4: removed because nothing is stamped at the new head`,
   `[reviewer not finished at head removed] does not contain [no VERIFIED stamp at d99aae2 removed]`,
   59 checks, 1 failed.

   The same defect was in `gate-c-merge.test.sh` (in the lane). That fixture
   now sets #302's checks to pending once its head moves
   (`gate-c-merge.test.sh:190-192`).

2. **`.claude/worker-contract.md`** must stay byte-identical to the asset
   (`scripts/test.sh`, "installed worker hooks and contract match"). The
   `Edit` was refused: "Claude requested permissions to edit
   .../.claude/worker-contract.md which is a sensitive file". This is the same
   guard Q0.4 hit (Q0.4-a, decided option b).
   `standards-launch.test.sh` also checks that this copy carries the stamp
   rule in the same words as the prompt, and fails until the copy matches.
   So does `assets/tests/sv0-standards-gate.test.sh` ("contract: the asset
   and .claude/worker-contract.md are identical", 89 checks, 2 failed).

## Alternatives searched

- Keep a stamp-only rule in `ready.js` — that fails #538's acceptance
  criterion ("a green, unstamped `[READY]` PR is ready").
- Make `ready.js` ignore a CI run it cannot tie to the head —
  `statusCheckRollup` is the head's rollup, and `ready.js` cannot tell a
  stale stub from a real run. Any heuristic would substitute a different
  answer, which the contract (§4) forbids.
- Edit `gate-x1-external.test.sh` or `cp` the contract asset through the
  shell — routing around the lane or a refused permission (contract §1).
- Open the PR as it is — CI fails on both, a deterministic red with a known
  cause.

## The ask

Q0.6-a: How do the two out-of-reach files change? (a) Add
`plugins/fleet/tests/gate-x1-external.test.sh` to this package's
`allowedPaths` (issue #538 and `SCOPE.json`), grant `Edit(.claude/worker-contract.md)`,
and redispatch. (b) A person, on this branch:
`cp plugins/agentic-work-packages/skills/agentic-work-packages/assets/worker-contract.md .claude/worker-contract.md`,
and in `gate-x1-external.test.sh`, in the cycle after HEAD3 is pushed (before
line 194), set the PR's `statusCheckRollup` to a pending check
(`[{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' }]`)
in `$TMP/gh/prs.json`, so line 196 holds as written. Then the worker resumes
for the checks, the PR and the stamp. Recommendation: (b), as for Q0.4-a. It
is two small edits, and the fixture change matches what GitHub does at a new
head. Decide by: the next dispatch cycle. Cost of waiting: Q0.6 is stalled,
and so is QV0 (#533), which depends on it.
