# HANDOFF: Q0.1 — test level, budget, no exact-set pins (#528)

## Done

- `references/working-agreements.md` §Test-first: the UI bullet is replaced by
  five rules (cheapest test that can fail; browser test only for a criterion
  that needs one, added to an existing spec first; test budget; assert on what
  the package changed; remove a redundant test). The bullet starting
  `- **Write the failing test before the change.**` is unchanged.
- `references/working-agreements.md` §Adding these to a plan: the same rules as
  plan lines.
- `docs/working-agreements.md` §2 and §13: the same rules, in the same words.
- `references/cell.md` acceptance-criteria template: a test-budget line, one per
  test added or extended, with level, added/extended, and suite.

## Evidence

- `node evals/gates/v2-degraded-contract.test.js` → `15 checks, 0 failed`.
  Note: the gate reads `assets/worker-contract.md`
  (`evals/gates/v2-degraded-contract.json:6`), not `working-agreements.md`, so
  the issue's claim that it finds the bullet in the working agreements is
  loose; the prefix is kept in both files regardless.
- `bash scripts/test.sh --changed` was refused by the session's permission
  surface; CI runs it on the PR and is the evidence.

## Next

- Wait for CI on the PR, then stamp `VERIFIED:` at the head.

## Plan check

Package issue still matches: yes
