# HANDOFF: H0.9 (#228)

## Done
- `scripts/test.sh` reads `TEST_SH_STOP_AFTER`, documented in the header next to `REPO_ROOT`.
  Unset or empty: every stage runs. `static`: the hook-copy, installed-hook, standards-copy,
  syntax and credential stages run, then the script prints
  `STOPPED after static stages (TEST_SH_STOP_AFTER=static)` and `ALL PASS`/`FAILED`, and exits
  with that status. Any other value: it prints `FAIL  TEST_SH_STOP_AFTER=<value>: the only value is static`
  and exits 2 before any stage runs.
- `scripts/tests/v0-gate.test.sh`: the clean copy is a full run (`env -u TEST_SH_STOP_AFTER`) and
  asserts `ALL PASS` and `=== fixture tests ===`. The three seeded copies run with
  `TEST_SH_STOP_AFTER=static`. Each keeps its old assertions and adds
  `assert_not_contains "$OUT" "=== fixture tests ==="`.
- `scripts/tests/test-sh.test.sh`: new cases for static on a clean tree, static with a seeded
  syntax error, an unknown value, unset, and empty. The cases were committed first (fb718fc).
  Against the pre-change `test.sh` they ran 118 checks with 7 failed.
- The issue cites line numbers (`:27-82`, `:84-123`) from an older `test.sh`. The static stages
  now include the standards-copy stage, and the stop comes right after the credential stage.

## Timing (this machine)
- `v0-gate.test.sh` before: 24m33s. After: 5m33s.

## Next
- The CI `Fixture tests` duration goes in the PR body once CI has run on the PR.

## Plan check

Package issue still matches: yes
