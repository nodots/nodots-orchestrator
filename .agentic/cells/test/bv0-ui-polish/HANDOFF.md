# HANDOFF: BV0 (#401)

## Done

- `plugins/fleet/ui/e2e/gate-b0-polish.spec.js`: the BV0 gate. It starts its own
  `e2e/server.js`, the same way the B0 per-package specs do
  (`e2e/url-state.spec.js:33-49`), so worker a has its session transcript. Each
  acceptance criterion is one test, and every test runs in light and in dark
  mode:
  Board/rail/Backlog/compact cards, Cycles by rail/charts/filter/record reload,
  Back keeps the rail, token never in hash, unknown view/fleet/cycle, Workers
  Activity under the rail, heading plus header-button contrast. Every test also
  asserts that no `No column` region appears and that there is no page or
  console error.
- PR #415 against `development`. No implementation edits.

## Next

- Wait for the `standards` check on PR #415's head, which runs
  `bash scripts/test.sh` in CI. If it is green, post the `VERIFIED:` stamp
  comment with the CI run URL and the head sha.
- If a gate test fails, it is a deterministic red. Name the B0 package that
  owns the fault in `BLOCKER.md`, next to this file. Do not edit
  implementation code.

## Notes for a cold session

- This session could not run `npm ci` or Playwright locally (permission denied
  without an approval surface). CI is the only run of the spec.
- Expected values come from the fixture: the cycle records in
  `plugins/fleet/tests/fixtures/ui/fleet/state/cycles/` and worker a's
  transcript in `plugins/fleet/tests/fixtures/ui/claude/`.

## Plan check

Package issue still matches: yes
