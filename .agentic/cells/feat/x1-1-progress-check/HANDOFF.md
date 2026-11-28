# HANDOFF: X1.1 — progress check (#248)

## Done

- `plugins/fleet/src/progress.js`: `decide(verdicts)` with the seven rules from #248, `history(cfg, repo, pr)`, which reads `<stateDir>/review/<repo>-<pr>-*/{prompt.md,verdict.json}` through `review.parseVerdict` and keeps one entry per head, and `check(ctx)`, which performs the hold: it removes `agent-ready` first, then comments, then raises alarm `no-progress`. A comment that already carries the marker for the head overrules the hold.
- `plugins/fleet/src/cycle.js`:
  - Hook 2 runs after the review stage. It checks each `failed` review note whose package has no session record. In a dry run it also checks `would-fail` notes for closed local sessions, because the review stage makes no request in a dry run (`review.js:298`).
  - Hook 1 sits in the `review-failed` branch, before the escalation cap. A hold keeps the request as `retry`.
  - `no-progress` and `progress-(check|write)-failed` are added to `VERIFY_FAULT`.
- `plugins/fleet/tests/progress.test.sh`: unit cases for each rule and for the history, plus six cycles end to end. 46 checks.

## Judgment calls (not spelled out in #248)

- A person's `REWORK by` request (`rework.js:75`) goes down the same `review-failed` path, but the progress check skips it: the person has already decided.
- If `listComments` fails, the package is held under `progress-check-failed`, because the code cannot tell whether a hold comment already exists. It does not fall back to continuing.
- In the repeat rule, two findings whose significant-word sets are both empty do not count as a repeat. EDI's `progress.jq` was not readable from this host, so this point could not be checked against it.
- The issue's line references (`cycle.js:231-236`, `:166-169`) are stale. The hooks were placed by meaning: the review-failed branch and the end of the review stage.

## Next

- The coordinator merges once CI's `Fixture tests` run is green at the head.

## Plan check

Package issue still matches: yes
