# HANDOFF: Q0.6 — a green CI run at the head is the evidence

State: implemented on `feat/q0-6-stamp-from-ci`; `[READY]: Q0.6` PR open
against `development` (`Closes #538`). Q0.6-a is decided and cleared.

## Done

- `plugins/agentic-work-packages/skills/agentic-work-packages/assets/scripts/stamp.js`:
  `verifiedAtHead(pr)` is the one rule: a current stamp, or `ciEvidence(pr.checks).ok`.
  `ciEvidence` checks that every check except `STAMP_CHECK` (the stamp job's
  name) is SUCCESS, NEUTRAL, SKIPPED, `pass` or `skipping`, and that at least
  one is not skipped. It reads statusCheckRollup CheckRuns and StatusContexts,
  and `gh pr checks` rows. `currentStamp` and `reviewMet` are unchanged.
- `scripts/check-stamp.js`: reads `checks` from the input and applies
  `verifiedAtHead`. The failure names the red or pending checks. The review
  policy is still applied after it.
- `.github/workflows/stamp-check.yml`: the stamp job passes
  `statusCheckRollup` to the script (`checks: read`, `statuses: read`). The
  `rerun-on-comment` job is now `rerun`. It also fires on `workflow_run`
  (`Standards checks`, `CI`, completed, `event == pull_request`,
  `conclusion == success`) and re-runs the PR's stamp run on
  `workflow_run.head_sha` through `stamp-rerun.js`. `workflow_run` uses the
  default branch's copy of the workflow, so this works only after the merge.
- `plugins/fleet/src/ready.js`: a first-line stamp, or `ciEvidence` through
  `stamp.js`. A `stamp.js` without `ciEvidence` falls back to stamp only.
  `plugins/fleet/src/merge.js` `unmet`: a stamp, or `verifiedAtHead` on the
  `gh pr checks` rows, read once. Report strings are unchanged.
- Contract §6 steps 2 and 4 (the asset and `.claude/worker-contract.md`,
  identical), the launch prompt (`launch.js` `STAMP_RULE`), and both working
  agreements carry one sentence: "A VERIFIED stamp is needed only when the
  checks ran outside CI: …".
- Tests came first and failed before the change: `check-stamp.test.sh`
  (8 of 49 failed), `ready.test.sh` (3 of 67), `merge-stage.test.sh` (2 of
  71), `stamp-rerun.test.sh` (9 of 31), `standards-launch.test.sh` (5 of 85).
  All pass now. `gate-c-merge.test.sh`: once #302's head moves, its fixture
  checks go pending. 50 of 50 pass.
- `plugins/fleet/tests/gate-x1-external.test.sh` (attempt 2, the amended
  scope): it failed 1 of 59 under the new rule (`reviewer not finished at
  head removed` where it expected `no VERIFIED stamp at <sha> removed`),
  because the fixture kept a green rollup at the unstamped new head. A
  `pending <pr>` helper now sets the rollup and `checks.json` to IN_PROGRESS
  after HEAD3 is pushed, and the assertion reads `CI running removed`. 59 of
  59 pass. `v1-gate.test.sh` (15) and `v3-gate.test.sh` (71) pass unchanged.

## Next

1. Wait for the PR's checks at the head. This PR changes the stamp workflow,
   and the `workflow_run` trigger takes effect only from the default branch,
   so this PR's own stamp check does not re-run by itself when the other
   checks finish. A VERIFIED comment (or any comment) re-runs it through the
   existing comment trigger.
2. After the merge to `development` (the default branch), confirm on a later
   PR that the stamp check goes green with no comment.

## For the coordinator

`sync-cells.sh:185` (not in this lane) still derives `cell:active` / "no
current VERIFIED stamp" for a PR that only green CI verifies. Label
derivation will lag the new rule until `sync-cells.sh` calls
`verifiedAtHead` with the PR's checks. That is a candidate follow-up package.

The root `HANDOFF.md` on this branch is UW.2's (#439), from the base; it is
not this package's.

## Plan check

Package issue still matches: yes
