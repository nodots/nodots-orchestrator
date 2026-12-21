# HANDOFF: T0.6 (#466) — docs for the epic-body rule, the markers, the label rule

## Done

- `plugins/fleet/skills/fleet/SKILL.md`: "What it does not do" states T-D1
  (three fleet-owned places, "never a package issue body"); `epic-edit-failed`
  added to the alarm list; an **Epic** paragraph under "Reading the report"
  lists the `epic:` lines and the notes `epic-body-raced`,
  `epic-region-missing:<name>`, `epic-region-invalid:<name>`.
- `plugins/fleet/README.md`: the pipeline line and stage list name the `epic`
  stage; the sync bullet states the T-D10 label rule; new section "The epic
  body" covers T-D1 to T-D7 and the T-D3 window.
- `references/epic.md`: item 8 names `- [ ] #N · <ID> <title>` as the format
  fleet checks; item 11 separates fleet's lines (inside the markers, T-D5
  format) from a person's entries (outside); the template carries the settings
  markers in Execution model and the progress markers in Progress log (live).
- `coordination.md`, `cheat-sheet.md`, `merge-procedure.md`,
  `coordinator-checklists.md`: each tick/progress-log instruction now says what
  fleet does and what stays the coordinator's.
- `docs/developer-guide.md`: the `sync-cells.sh` precedence restatement now
  matches the script header (incl. the T-D10 rule). No other page in `docs/`
  restated the body-edit rule.

## Evidence

- `tr '\n' ' ' < <file> | command grep -c 'never edits an issue body'` prints 0
  for SKILL.md, README.md, and the five references plus all four `docs/*.md`
  (concatenated).
- Markers match `src/epic-body.js` `markerRe`: `<!-- fleet:progress -->`,
  `<!-- /fleet:progress -->`, `<!-- fleet:settings -->`, `<!-- /fleet:settings -->`.
- Tests: CI runs `bash scripts/test.sh` on the PR (`.github/workflows/ci.yml`).
  This session could not run test scripts locally (permission denied); the
  only test reading these docs, `plugins/fleet/tests/ui-alias.test.sh`, checks
  presence of `fleet ui` flags, which the edits do not remove.

## Next

Wait for CI on the PR, then stamp `VERIFIED` against the CI run.

## Plan check

Package issue still matches: yes
