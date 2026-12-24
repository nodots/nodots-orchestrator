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

## REWORK on PR #503 (attempts 3 and 4)

- Attempt 3 (nodots @ 9c51555): the in-lane example rule is now
  `Bash(gh pr view:*)` (the sv0 standards gate forbids `npm test` outside
  tests): `CONFIG.md` (4 places), `src/config.js:138`.
- Attempt 4 (F0.6-c decided, lane widened, nodots @ 2a4234b):
  `fleet.config.example.json:7` allows `Bash(gh pr view:*)`;
  `tests/worker-permissions.test.sh:144-146` reads the example file's own
  allow list. `Bash(gh pr view:*)` is also a shipped rule
  (`DEFAULT_WORKER_ALLOW`), so the merged list drops the target's copy and the
  old `slice(-1)[0]` read would give `Bash(gh issue view:*)`.
- Runs: `tests/worker-permissions.test.sh` 39 checks, 0 failed.
  `bash scripts/test.sh` (full, as the review asks): every file PASS but
  `tests/launch-tmux.test.sh` (55 checks, 4 failed: `fleet stop --apply` exit
  70, relay still alive, reap read no exit code). Re-run alone once: 55
  checks, 0 failed. It tests launch/stop/reap, none touched here; read as a
  timing red under the full run's load. CI at the head is the evidence.

## Next

- Push, wait on the PR's checks at the head, stamp VERIFIED against the CI run.
- `docs/agentic-work-packages.md` also shows the BLOCKER header; it is outside
  the lane, and `references/coordination.md` governs it (follow-up).

## Plan check

Package issue still matches: yes
