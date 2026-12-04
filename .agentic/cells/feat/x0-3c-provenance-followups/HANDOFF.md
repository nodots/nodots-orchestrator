# HANDOFF: X0.3c provenance follow-ups

## Done
- `plugins/fleet/src/cycle.js:223` (held in-flight verify loop): when the
  GET `/runs/<id>` fails, raises `verify-unreachable` with the detail shape of
  `plugins/fleet/src/verify.js:168` (`...; run <id> for PR #<pr> is kept`), on
  the package issue, and keeps/sets aside the record as before.
- `plugins/fleet/tests/provenance.test.sh`:
  - section G': coordinator labeled agent-ready, jack unlabeled it, coordinator
    labeled worker:a; #11 stays trusted and promoted. A mutant copy of fleet
    (tracker.js treats `unlabeled` as `labeled`) flags #11 on the same fixture,
    asserted in-test.
  - section H'''': held #13's run with verifier killed -> verify-unreachable on
    #13, in-flight record for PR #200 kept, report action `held`.
- Pre-change proof (attempt 3): with the alarm line at `cycle.js:223` removed,
  `provenance.test.sh` is 102 checks, 2 failed (the two H'''' alarm checks);
  restored, 102/0.
- Targeted runs at 87175db: provenance 102/0, cycle 126/0, verify-stage 90/0,
  doctor-provenance 33/0, install 69/0.
- `bash scripts/test.sh` locally was killed at its 40-minute background limit
  with no summary. Under X-B1 / X0.3c-D1 (#242), CI `Fixture tests` is the
  full-suite evidence; the PR carries a `ci-pending` stamp.

## Next
- Coordinator: confirm CI `Fixture tests` and `standards` pass at the PR head,
  then review and merge.

Note: root `HANDOFF.md` is from G2.4, not this package.

## Plan check

Package issue still matches: yes
