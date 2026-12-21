# HANDOFF: T0.3 — an open PR without a current stamp derives `cell:active`

## Done

- `assets/scripts/sync-cells.sh`: new rule 5 in `derive()`, after BLOCKER and
  before "branch exists, no PR". An open PR (not `[VERIFY]:`, which returns
  earlier, and without a current stamp, which also returns earlier) with no
  BLOCKER derives `cell:active`, reason `PR #<n> open, no current VERIFIED stamp`.
  Header comment renumbered (rules 5-7).
- `assets/tests/sync-cells.test.sh`: new fixture `state-open.json` (#461-#464):
  the new case, and the three precedence cases (stamp at an old head -> active;
  `[VERIFY]:` unstamped -> awaiting-lab; BLOCKER + open PR -> blocked). Before the
  change it failed 3 checks; after, 153 checks, 0 failed.
- Changed expectations:
  - `sync-cells.test.sh:197`: issue #2 (open PR, no stamp) was `unchanged`, now
    `cell:queued -> cell:active`.
  - `sync-cells.test.sh:441`: assertion unchanged, description reworded (the
    row is still `unchanged` because it was already `cell:active`).
  - `plugins/fleet/tests/close.test.sh:95`: the refusal names `#11 T1.2 is cell:active`.
  - `plugins/fleet/tests/close.test.sh:212`: the close-check's overridden list now
    also holds `#11 T1.2 is cell:active, not cell:merged` (the package was
    `cell:merged` with PR #201 reopened; the open PR now derives `cell:active`).
- `references/adapter-github.md`: label list entry for `cell:active`, the derive
  table row, and the WIP consequence (T-D10).

## Next

CI runs `bash scripts/test.sh` on the PR; stamp VERIFIED against that run.

## Plan check

Package issue still matches: yes
