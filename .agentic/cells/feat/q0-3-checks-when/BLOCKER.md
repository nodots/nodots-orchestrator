# BLOCKER: Q0.3 — the installed copies of run-checks.js and check-standards.js are outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** nodots/nodots-orchestrator#530 (Q0.3), its `SCOPE.json`
**Owner:** the coordinator
**Un-blocks when:** `.github/standards/run-checks.js` and `.github/standards/check-standards.js` are in `allowedPaths` (in the issue and `SCOPE.json`) and out of `forbiddenPaths`, or the package is recut to say how the copies are kept in step

## What was needed, and why

Q0.3 changes `assets/scripts/run-checks.js` (the `--when` flag and the new
summary line) and `assets/scripts/check-standards.js` (validating
`checks[].when`). Both are in the lane.

This repo commits installed copies of both, and `scripts/test.sh:117-136`
fails unless each copy is byte-identical to its asset:

- `.github/standards/run-checks.js` ↔ `assets/scripts/run-checks.js` (`scripts/test.sh:120`)
- `.github/standards/check-standards.js` ↔ `assets/scripts/check-standards.js` (`scripts/test.sh:121`)

That check is a static stage, so it runs under `bash scripts/test.sh` and
under CI's `bash scripts/test.sh --changed`. The acceptance criterion
"`bash scripts/test.sh` ends `ALL PASS`" cannot be met without updating the
copies, and `SCOPE.json` forbids `.github/**`. No other package in epic #527
(Q0.1, Q0.2, Q0.4, Q0.5, QV0) names these copies.

No change was made. The branch carries only the scope commit.

## Alternatives searched

- Change the assets and leave the copies stale — the copy check fails
  (`FAIL  .github/standards/run-checks.js differs from ...`), so the
  `ALL PASS` criterion and CI both fail.
- Write the copies through a shell `cp` — routes around the lane; the
  contract (§1) forbids it.
- Relax the copy check in `scripts/test.sh` — `scripts/**` is forbidden, and
  it would weaken a check that exists so the repo's CI runs what it ships.
- Leave `run-checks.js` and `check-standards.js` unchanged — the package's
  scope of work is those two files; nothing would be delivered.
- Split Q0.3 so a follow-up package syncs the copies — leaves `development`
  red between the two merges.

## The ask

Q0.3-lane: Add the two installed copies to Q0.3's lane? Options: (a) add
exactly `.github/standards/run-checks.js` and
`.github/standards/check-standards.js` to `allowedPaths`, with a
`forbiddenPaths` that no longer covers them (replace `.github/**` with
`.github/workflows/**` and `.github/pull_request_template.md`), in the issue
and `SCOPE.json`; (b) recut Q0.3 into an asset change plus a copy sync merged
together. : (a) — two files, each copied whole from its asset, and the copy
check proves they match. : decide-by the next coordinator cycle :
cost-of-waiting Q0.3 stalls, and Q0.4 (#532), which follows it, and QV0 wait
on it.
