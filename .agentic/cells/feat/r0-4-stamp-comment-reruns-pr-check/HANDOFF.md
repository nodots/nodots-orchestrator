# HANDOFF: R0.4 — a stamp comment re-runs the PR's own stamp check

## Done

- `scripts/tests/stamp-rerun.test.sh` was committed first (932a2d0). Against
  the pre-change tree it printed `--- 17 checks, 13 failed`.
- `scripts/stamp-rerun.js` is the selector. It prints `rerun <id>`, `wait <id>`
  or `none`. On bad input it exits 1 with one `stamp-rerun:` line. Its test now
  prints `17 checks, 0 failed`.
- `.github/workflows/stamp-check.yml`:
  - `stamp` runs only on `pull_request`.
  - The new `rerun-on-comment` job runs on `issue_comment` on a PR. It has
    job-level `actions: write` and a per-PR concurrency group. It lists the
    `pull_request` runs on the head, waits up to 15 min (30 s polls) for a
    running one, following the newest run on the head, then runs `gh run rerun`.
- A review per REVIEW.md had two Important findings:
  - The poll loop only stopped on the first run's id, so a newer run on the
    same head made it time out. Fixed.
  - The root `HANDOFF.md` belongs to another package. It is not this lane's
    file, and this lane's handoff is this file.
- Review nits:
  - A concurrency group was added.
  - Statuses such as `waiting` or `action_required` (a fork run that needs
    approval) are treated as `wait`, as the issue specifies. Such a run times
    out after 15 min.

## Next

- Open the `[READY]: R0.4` PR against `development` with `Closes #232`, and
  post the VERIFIED stamp for the head sha.
- After merge, link the first `rerun-on-comment` run on a stamped PR in #232.

## Note for the coordinator

An `issue_comment` workflow runs the default branch's copy of the workflow
file. Until this PR merges to `development`, a comment on any PR, this one
included, runs the old workflow, which has no `rerun-on-comment` job. So the
acceptance criterion "on this PR, posting the stamp turns the PR-head check
green with no manual re-run (run linked)" cannot be observed before merge. This
PR's own stamp check needs one last manual re-run. The first PR stamped after
merge proves the criterion.

## Plan check

Package issue still matches: yes
