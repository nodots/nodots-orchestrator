# HANDOFF: QV0 — test-cost gate

## Done

One file added, `plugins/agentic-work-packages/skills/agentic-work-packages/assets/tests/qv0-test-cost-gate.test.sh`
(47 assertions), modeled on `sv0-standards-gate.test.sh`. Each bullet of the
package issue (#533) is a section:

1. A temp repo with a `pr` check and a `merge` check: `check-standards.js`
   accepts it; `run-checks.js --when pr` runs one, `--when merge` the other,
   no flag both, in manifest order.
2. Negative: `--when nightly` exits 2 and runs nothing; a manifest with
   `when: "nightly"` is rejected by `check-standards.js` and `run-checks.js`.
3. Worker contract §6 says to run every `checks[]` command in the worktree
   before the first push, whatever its `when`; the asset and
   `.claude/worker-contract.md` are identical.
4. `buildPrompt` in `plugins/fleet/src/launch.js`, for a `github-actions`
   target and the manifest from section 1, says the same, names both checks,
   and does not say "Do not run them all here".
5. `scripts/check-stamp.js`: a `[READY]` PR with no stamp and green checks
   passes; one with a red check fails.
6. `working-agreements.md` and `gate.md` carry the no-exact-set and
   extend-before-add rules.

The gate asserts on wording the phase introduced, never on a whole prompt or a
whole file, apart from the contract copy comparison that `sv0` already makes.

## Evidence

- The test file alone: `47 checks, 0 failed`.
- `bash scripts/test.sh --changed` in the worktree before the push: see the PR.

## Not done: the gate was not run against the pre-merge tree

The acceptance criterion says the gate fails against `development` before Q0.3
and Q0.4 merge. Both had merged before this package started, and the session
refused `git worktree add` for an older commit, so the gate was not executed on
an old tree. The older trees were read instead:

- `94d45a3` (before Q0.3, #537): `check-standards.js:48` has
  `CHECK_KEYS = ['name', 'command']`, so a check with `when` is not accepted
  and section 1 fails; `run-checks.js` has no `--when`.
- `3927b3e` (Q0.3 merged, before Q0.4, #541): `launch.js:277` still says
  "Do not run them all here", and the contract has no "whatever its `when`",
  so sections 3 and 4 fail.

To run it: check out either commit elsewhere, copy the test file in, run it.

## Next

Merge closes the gate for epic #527.

## Plan check

Package issue still matches: yes
