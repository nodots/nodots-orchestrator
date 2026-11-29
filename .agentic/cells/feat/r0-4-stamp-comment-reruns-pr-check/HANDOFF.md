# HANDOFF: R0.4 — a stamp comment re-runs the PR's own stamp check

## Done

- `scripts/tests/stamp-rerun.test.sh` committed first (932a2d0); against the
  pre-change tree it printed `--- 17 checks, 13 failed`.
- `scripts/stamp-rerun.js`: the selector. `rerun <id>` / `wait <id>` / `none`,
  exit 1 with one `stamp-rerun:` line on bad input. Test now `17 checks, 0 failed`.
- `.github/workflows/stamp-check.yml`: `stamp` runs on `pull_request` only;
  new `rerun-on-comment` job (issue_comment on a PR) with job-level
  `actions: write`, polls 30 s x 30 for a running run, then `gh run rerun`.

## In progress

- Full `bash scripts/test.sh` run and an independent review of the diff.

## Next

- Commit, push, open `[READY]: R0.4` PR against `development` with `Closes #232`,
  post the VERIFIED stamp for the head sha.

## Note for the coordinator

`issue_comment` workflows run the default branch's copy of the workflow file.
Until this PR merges to `development`, a comment on any PR (this one included)
runs the old workflow, which has no `rerun-on-comment` job. The acceptance
criterion "on this PR, posting the stamp turns the PR-head check green with no
manual re-run" can therefore only be observed on the first PR stamped after
merge. This PR's own check needs one last manual re-run.

## Plan check

Package issue still matches: yes
