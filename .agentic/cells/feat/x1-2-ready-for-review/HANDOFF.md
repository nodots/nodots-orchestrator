# HANDOFF: X1.2 — ready-for-review cycle stage (#249)

## Done
- `plugins/fleet/src/ready.js`: `classify({ prs, live, held, records })`, the pr-ready.jq rules in the issue's order. A `[READY]` PR with no checks counts as green, which matches jq's `all()` over an empty list. The stamp patterns come from `stamp.js` (`STAMP`, `REVIEW_STAMP`). The cycle passes that module in from `cfg.scriptsDir`. `scripts/tests/check-stamp.test.sh` requires the pattern to be defined in one place only.
- `plugins/fleet/src/cycle.js` `readyStage`, run after the merge stage when `cfg.readyForReview` is set, skipped under `FLEET_ONLY_ISSUE`. It records `r.ready = [{ target, pr, ready, state, change }]`. A failed write raises `ready-label-write-failed` and exits `labelWriteFailed`. A failed list read raises `ready-list-failed`.
  A package counts as held when any of these is true:
  - this cycle holds it (provenance or progress);
  - it has no `agent-ready`;
  - its escalations reach `maxEscalations`;
  - its session is in `retry` on a hold that is not wip-cap, launch-* or latched. That last case is the progress-check hold, which the launch stage applies only after this stage. The reviewer found it.
- `tracker.js`: `listOpenPullsForReview`, `addPrLabel`, `removePrLabel`, and the header comment.
- `config.js`: `readyForReview`, default false, must be a boolean.
- Doctor label list, plus the label in `bootstrap-github-labels.sh`.
- `report.js`: a "Ready for review" section.
- gh stub:
  - new `pr list --base` endpoint, logged to reads.log as `pulls-for-review`. It flushes before exiting, because a 12 MB list otherwise got cut at 64 KB;
  - `pr edit --add/--remove-label` logs `pr-label`;
  - `labelFail` injects a write failure.
- Tests: `plugins/fleet/tests/ready.test.sh` (62 checks), plus readyForReview cases in `config.test.sh`.

## Not done / known nits (from review, left as-is)
- Live branches are matched by branch name only, because session records carry no repo.
- `REVIEWED:` matches on any comment line, as `stamp.js currentReviews` does. Stamps are not checked by author.

## Plan check

Package issue still matches: yes
