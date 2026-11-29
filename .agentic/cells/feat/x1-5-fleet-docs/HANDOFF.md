# HANDOFF: X1.5 — fleet docs for coordinators, claim, resume, progress hold, ready-for-review

## Done

Documentation only; no code changed.

- `plugins/fleet/README.md`: stage list now matches `src/cycle.js:4`
  (`… reap → verify → review → rework → merge → ready → launch …`) with
  provenance, progress hold, rework, merge and ready bullets; new sections
  Configuration (table: `coordinators`, `readyForReview`), Coordinators
  (including the `fleet doctor` label provenance section), The progress hold,
  Ready for review, External workers (`fleet claim`, `--resume`, `--dry-run`,
  `--interactive`, every refusal stage from `src/claim.js`), and an alarm
  table with a next step per code; Layout gains the four modules; "Not yet"
  no longer calls `fleet claim` Phase B.
- `plugins/fleet/skills/fleet/SKILL.md`: stage line; alarm entries for
  `label-foreign-actor`, `label-actors-failed`, `login-failed`, `no-progress`,
  `progress-check-failed`, `progress-write-failed`, `ready-label-write-failed`,
  `ready-list-failed`; a held package resumes when a coordinator re-adds
  `agent-ready`; "The reviewer's queue" (`ready-for-review`); "External
  workers".
- `references/multi-account.md`: "Who may write coordinator labels"
  (`coordinators`), "The worker cycle with fleet" (`fleet claim` /
  `fleet claim --resume`, opt-in `require-fleet-worker.js`); the old manual
  cycle is kept as "The worker cycle by hand".
- `docs/developer-guide.md`: cycle line and a stage table, `claim` in the
  command table and exit codes, `coordinators` and `readyForReview` in the
  config table, the four modules in the source layout.

Sources read for every statement: `src/claim.js`, `src/provenance.js`,
`src/progress.js`, `src/ready.js`, `src/cycle.js:61-118,160-201,339-380,415-456,520-531`,
`src/config.js:44-47,189-213`, `bin/fleet.js:132-161,318-342`,
`tests/claim.test.sh`, `hooks/require-fleet-worker.js` header, `fleet --help`.

## Rework after the coordinator review at 19988f2

All four findings are fixed in `plugins/fleet/README.md`:

- Important: the `flat` row now reads "as many findings as the previous
  review, or more (short of `not-converging`)". `src/progress.js:72-73` makes
  `flat` the fall-through after `converging`.
- `claim-session` is no longer called "not a refusal". `src/claim.js:116` calls
  `refuse('session')`, and `bin/fleet.js:148` prints `claim-<stage>` and
  exits 1. A push rejected after the cut comes back from `prepareWorktree`
  with its launch stage.
- The `--resume` table gains `worktree` (`claim.js:239`) and
  `scope-missing` (after checkout) (`claim.js:240`). In both, the worktree is
  kept.
- The preflight list adds the lane's base (`scope-base-mismatch`) and trust,
  in `launch.js:527-531` order.

## Notes

- The issue's line refs (`developer-guide.md:167`, `:244`) are the cycle line
  and the source table; the stage table is new, placed under the cycle line.
- X-B1 (#242 decision, comment on #253): the full `bash scripts/test.sh`
  cannot pass on this Darwin host (gitleaks linux pin); see the PR stamp.

## Next

Coordinator review of the PR. Nothing left in scope.

## Plan check

Package issue still matches: yes
