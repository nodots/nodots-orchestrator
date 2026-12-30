# HANDOFF: J0.5 — a second REWORK at an unchanged head is acted on once (#550, closes #501)

## Done

- `plugins/fleet/src/rework.js`
  - `currentRework` returns `{ who, sha, n }`: `n` is the number of `REWORK:`
    markers in the PR's comments that name the head; `who` is the latest of
    them (it was the first; with one marker the two are the same).
  - `state.rework[<repo>][<pr>]` is `{ sha, n }`. A marker is new when the head
    differs from `sha`, or the head is `sha` and the count is greater than `n`.
    A string value from an older state file is read as `{ sha, n: 1 }`; a skip
    does not rewrite it.
  - `record()` writes the pair on both paths: the no-session alarm and the
    re-dispatch.
  - A skipped marker is a review row with action `rework-skipped` and detail
    `<id>: REWORK by <who> at <short sha>: already acted on` or `...: head moved`.
    `staleRework` (new, exported) gives the latest marker that names a sha that
    is not the head.
  - The request's reason text is unchanged.
- `plugins/fleet/tests/rework-stage.test.sh`: written first; 22 of 62 checks
  failed against the unchanged stage, 0 of 62 after. Two more packages (T1.4,
  T1.5) carry the new cases: two markers at one head across two cycles, a third
  cycle with no new marker, the old string form, and `head moved`.

## Changed existing assertions

- `rework: the head acted on is recorded in state.rework` now expects the pair.
- `old head: nothing is noted for it` became `old head: the Review section
  names the marker as skipped, head moved`. The package's negative criterion
  asks for the row, so the old assertion could not stand.
- `marker: who and sha from the first line` now expects `n` as well.

## Known limits, not in this lane

- The count is the only identity a marker has. A marker deleted and then
  posted again at the same head leaves the count where it was, so it is
  reported `already acted on`. Fixing it needs a comment id from the sync.
- A `head moved` row repeats every cycle while the PR is open and the old
  marker is still in its comments, which is every reworked PR after its push.
- `plugins/fleet/README.md` (around line 1121, "Once per head", "A marker at
  another sha is ignored", `rework.<repo>.<pr>`) and
  `plugins/fleet/skills/fleet/SKILL.md:346` ("once per head") describe the old
  behavior. Both are in `forbiddenPaths` for this package.

## Next

- Update the README and the skill text in a package whose lane holds them.

## To resume cold

- `bash plugins/fleet/tests/rework-stage.test.sh` is the targeted test.
- `bash scripts/test.sh --changed` from the worktree root is the check.

## Plan check

Package issue still matches: yes
