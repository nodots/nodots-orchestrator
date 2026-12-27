# HANDOFF: Q0.5 — test-cost audit (#531)

## Done

- `references/coordinator-checklists.md`: new **Test-cost audit** section after
  §Weekly review, and the weekly review gains a step that runs it. It covers
  per-program thresholds written on the epic (job-minutes per package, runs per
  package, slow file, browser/e2e share), then four measurements, each with the
  command that produces it: CI runs and job-minutes per branch
  (`gh run list --branch` / `gh run view --json jobs`), slowest test files and
  the browser/e2e share, exact-set and golden assertions (`git grep`, plus
  `git log` change counts per golden), and tests that duplicate a cheaper one.
  The outcome is filed as packages, never edited in a live lane.
- `assets/retrospective-template.md`: new **Test-cost audit** section before
  §Sign-off, holding the thresholds, a per-package runs and minutes table, the
  slowest files, candidates to rewrite and remove, and the packages filed.

The job-seconds `jq` expression was run against real run 52004593156 and
printed `5`.

## Next

Docs only; CI's `test.sh --changed` runs the static stages. Once Q0.1 and Q0.2
merge, the golden-assertion step could cite their sections in
`working-agreements.md` and `gate.md`. It cites neither now, because that text
is not on `development` yet.

## Plan check

Package issue still matches: yes
