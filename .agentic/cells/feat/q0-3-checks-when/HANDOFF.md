# HANDOFF: Q0.3 — `checks[].when` and `run-checks.js --when` (nodots/nodots-orchestrator#530)

Branch `feat/q0-3-checks-when`. The root `HANDOFF.md` in this worktree belongs to
UW.2 (#439), already on `development`; it is not this package's.

## Done

- Schema (`assets/standards.schema.json`): optional `checks[].when`, enum
  `pr`/`merge`. `additionalProperties` stays false.
- `check-standards.js`: `when` is an allowed check key; any value but `"pr"` or
  `"merge"` (`null` included) is `checks[<i>].when: <value> must be "pr" or "merge"`.
  The normalized manifest gives every check `when` (absent → `"pr"`), key order
  `name, command, when`.
- `run-checks.js`: `--when pr|merge|all`, default `all`. Filters the **base**
  manifest's normalized checks. Last line
  `run-checks: <k> of <n> checks passed (when <w>, manifest from <base>)`, `<n>`
  the selected count (0 of 0 exits 0). Unknown or missing value: usage, exit 2.
- `.github/standards/{run-checks,check-standards}.js` copied byte-identical.
- `references/standards.md`: the field in Validation rules and the example,
  normalized order, new §Which checks run when (the flag, the base decides, a
  worker runs every check whatever its `when`).

## Tests

- `check-standards.test.sh`: minimal normalizes `when` to pr; `valid-when.json`
  fixture validates with key order; module cases for pr/merge/nightly/all/PR/""/null/1;
  `invalid-when-unknown.json` (`"nightly"`, names `checks[0].when`); count 19 → 20.
- `run-checks.test.sh`: `--when pr`, `--when merge`, no flag, `--when all`,
  absent `when` is pr, 0 of 0, the base's `when` decides, unknown/bare value exits 2.
  Existing tally lines now carry `when all`.
- `ev0-standards-enforcement-gate.test.sh`: tally lines carry `when all`.
- Run locally: check-standards 128/0 failed, run-checks 64/0, ev0 14/0, sv0 89/0;
  outside the lane, fleet fixture-standards 20/0, standards-init 31/0,
  sv1-standards-gate 46/0, standards-launch 77/0, review-stage 81/0.
- The new tests failed before the change (14 failed in run-checks, 8 in check-standards).

## Next

- CI on the PR is the evidence; stamp `VERIFIED` against the CI run at head.
- The workflow (`.github/workflows/standards-checks.yml`, not in this lane) calls
  `run-checks.js` without `--when`, so CI still runs every check (`all`).
  Wiring `--when pr` on pull requests and `--when merge` on push is later work.

## Plan check

Package issue still matches: yes
