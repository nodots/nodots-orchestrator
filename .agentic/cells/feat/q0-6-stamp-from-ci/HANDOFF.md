# HANDOFF: Q0.6 — a green CI run at the head is the evidence

State: implemented and committed on `feat/q0-6-stamp-from-ci`. Stopped on
`BLOCKER.md` (Q0.6-a): two files out of reach. No PR is open.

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
- Contract §6 steps 2 and 4 (the asset), the launch prompt (`launch.js`
  `STAMP_RULE`), and both working agreements carry one sentence: "A VERIFIED
  stamp is needed only when the checks ran outside CI: …".
- Tests came first and failed before the change: `check-stamp.test.sh`
  (8 of 49 failed), `ready.test.sh` (3 of 67), `merge-stage.test.sh` (2 of
  71), `stamp-rerun.test.sh` (9 of 31), `standards-launch.test.sh` (5 of 85).
  All pass now, except the `.claude` contract-copy assertion (blocker).
  `gate-c-merge.test.sh`: once #302's head moves, its fixture checks go
  pending. 50 of 50 pass.

## Next

1. Clear Q0.6-a (see `BLOCKER.md`): copy the contract asset to
   `.claude/worker-contract.md`, and fix the stale rollup in
   `gate-x1-external.test.sh`.
2. Run `bash scripts/test.sh --changed`, then push and open
   `[READY]: Q0.6 …` against `development` with `Closes #538`.
3. This PR changes the stamp workflow. `workflow_run` takes effect only from
   the default branch, so this PR's own stamp check needs a stamp (or a
   comment-triggered re-run) to go green.

## For the coordinator

`sync-cells.sh:185` (not in this lane) still derives `cell:active` / "no
current VERIFIED stamp" for a PR that only green CI verifies. Label
derivation will lag the new rule until `sync-cells.sh` calls
`verifiedAtHead` with the PR's checks. That is a candidate follow-up package.

## Plan check

Package issue still matches: yes
