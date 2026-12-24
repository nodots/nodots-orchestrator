# HANDOFF: F0.6 — decision classes

Stopped on BLOCKER.md (this directory): `.claude/worker-contract.md` could not
be written from the worker session. Everything else is done.

## Done

- `src/config.js`: `decisionPolicy` (manual | recommended), `decisionPolicyAllow`
  (classes from `DECISION_CLASSES`), `decisionPolicyMaxPerPackage` (positive
  integer), in `DEFAULTS` so `cfg.sources` and `fleet doctor` list them.
  `validateDecisionPolicy` runs on the fleet file and the user layer. The keys
  are accepted through `DECISION_POLICY_KEYS` rather than added to
  `KNOWN_KEYS.top`, because `tests/worker-permissions.test.sh:139-140` pins that
  set and is outside the lane.
- `src/blocker-parse.js`: `fields.class` from `**Class:**`.
- `src/unblock.js`: `class` on every item (asks/unpark from the BLOCKER field via
  `blockerClass`; latch resume; escalation-cap budget; other alarms epic; held
  scope), `policyVerdict(cfg, item, counts)`, `policy` on each listed item,
  computed after `withManualSteps`. counts read `state.policyDecisions` (F0.7
  keeps it). One addition beyond the issue text: a recommended option that is a
  hold stays (`stay (recommended option is a hold)`); applying a hold changes
  nothing and would never mark the item decided.
- `bin/fleet.js`: `unblock list` prints `class <c> · policy: <verdict>`;
  `doctor` prints `decision policy: ...` as an ok check.
- Docs: `CONFIG.md` (keys, classes, verdict, step whitelist),
  `fleet.config.example.json`, `assets/worker-contract.md`,
  `references/coordination.md`.
- Tests: `tests/decision-classes.test.sh` (first, cc033f7) and fixtures under
  `tests/fixtures/decision-classes/`.

## Next

1. `cp plugins/agentic-work-packages/skills/agentic-work-packages/assets/worker-contract.md .claude/worker-contract.md`, commit.
2. Remove BLOCKER.md, push, open `[READY]: F0.6` against `development` with
   `Closes #493`, wait on CI, stamp VERIFIED.

`docs/agentic-work-packages.md` also shows the BLOCKER header; it is outside the
lane, and `references/coordination.md` governs it.

## Plan check

Package issue still matches: yes
