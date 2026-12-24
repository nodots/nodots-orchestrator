# HANDOFF: F0.6 — decision classes

Done; PR `[READY]: F0.6` open against `development` (Closes #493). The
BLOCKER on `.claude/worker-contract.md` was decided (F0.6-a): the coordinator
copied the asset into it (779e09b); it is byte-identical to
`assets/worker-contract.md`.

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
- Docs: `CONFIG.md`, `fleet.config.example.json`, `assets/worker-contract.md`,
  `.claude/worker-contract.md`, `references/coordination.md`.
- Tests: `tests/decision-classes.test.sh` (written first, cc033f7) and fixtures
  under `tests/fixtures/decision-classes/`.

## Targeted runs (before the PR)

- `tests/decision-classes.test.sh`: 37 checks, 0 failed
- `tests/unblock.test.sh`: 127 checks, 0 failed
- `tests/unblock-parse.test.sh`: 37 checks, 0 failed
- `tests/config.test.sh`: 39 checks, 0 failed

## Stopped on BLOCKER.md (F0.6-b)

PR #503's `standards` check is red on the sv0 gate: development's `npm test`
example rule (from F0.5, #502). This branch fixes the in-lane copies
(`CONFIG.md`, `src/config.js` now say `Bash(make check:*)`). The copy in
`fleet.config.example.json` is pinned by `tests/worker-permissions.test.sh:144`,
which is outside the lane. See BLOCKER.md. Locally, after the in-lane fix:
sv0 gate 86/0 with the example also changed; config 39/0; config-layers 59/0.

## Next

- Once F0.6-b is decided: (a) merge development once it carries the fix, or
  (b) change the example rule and `worker-permissions.test.sh:144` together.
  Then remove BLOCKER.md, push, wait on the PR's checks at the head, and stamp
  VERIFIED against the CI run.
- `docs/agentic-work-packages.md` also shows the BLOCKER header; it is outside
  the lane, and `references/coordination.md` governs it (follow-up).

## Plan check

Package issue still matches: yes
