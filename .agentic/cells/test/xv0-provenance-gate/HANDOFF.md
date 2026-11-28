# HANDOFF: XV0 — Phase 0 provenance gate (#247)

## Done

- `plugins/fleet/tests/gate-x0-provenance.test.sh`: one fixture fleet (gh stub
  as `coordinator`, `coordinators: ["coordinator"]`, workers `a` local and
  `jack` external, review policy `{passes: 1}`, reviewer `stub-prose`), run
  through `fleet cycle --apply --json` and `fleet doctor`, plus the plugin's
  `hooks/require-coordinator.js` called directly. Scenarios 1–5 map to the
  issue's verifier assertions 1–5.
- `plugins/fleet/tests/fixtures/xv0/reviewer-prose.sh`: the reviewer that
  writes `Here is my verdict:` before a `fail` JSON with a `line: 0` finding.
  It lives in the fixtures dir because `tests/stubs/**` is forbidden.
- `--baseline <ref>` mode: fleet and the plugin from `git archive <ref>`,
  stubs and fixtures from this tree. Used for assertion 6.

## Results

- HEAD: `29 checks, 0 failed`.
- `--baseline 618ac75` (development before Phase 0, the parent of the X0.1
  merge a7af9de): `29 checks, 17 failed` — scenarios 1, 2, 4 and 5 fail;
  scenario 3 passes there (nothing is flagged, so P3 launches), as expected.

## Notes for a cold session

- P2 raises two `label-foreign-actor` alarms (one per foreign label), so
  scenario 1 compares the set of issues.
- Full `bash scripts/test.sh` cannot pass on this Darwin host (X-B1 on #242:
  linux-x64 gitleaks, v0-gate runtime); the VERIFIED stamp follows the X-B1
  instructions in the issue comment.

## Next

- Coordinator review and merge; Phase 1 (#248, #250, #252) dispatches after.

## Plan check

Package issue still matches: yes
