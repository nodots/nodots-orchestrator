# HANDOFF: F0.7 — decision policy `recommended` (#486)

## Done

- `src/unblock.js`: `applyPlan(cfg, item, plan, { state, tracker, configFile })` runs a plan's steps
  on the state object passed in (no lock, no load, no save); the `resume` step calls
  `resumeLatch` on that object. `apply` takes the lock, loads state, calls `applyPlan`, and saves
  only when the state changed (a resume), so a plan with no state step leaves `state.json` as it was.
  `list` takes an optional `state`. `plan` takes `by` (`POLICY_DECIDER`, "policy recommended"):
  the record is `<id> decided (policy recommended, <date>): <label>.` and the note is then the
  resume reason only. `RECORD_LINE` reads both forms.
- `src/cycle.js`: `decideStage` runs after the closed check and before the latch check, on a full
  cycle under `decisionPolicy: "recommended"` (not with `FLEET_ONLY_ISSUE`). Non-latch items first,
  the latch last and only when no item of a parked session is left undecided
  (`r.decideNotes`: `latched stays: <id> is undecided (<verdict>)`). Each attempt, applied or
  failed, counts in `state.policyDecisions[<package or item id>]`; the state is saved right after
  the stage under `--apply`. Failed step → `decision-policy-failed` (item, step, ran, not run), the
  stage goes on. Count reset: after sync, a package whose issue carries `cell:merged` loses its
  entry. `epicQueue` queues the summary line when `r.decided` is non-empty.
- `src/report.js`: **Decided by policy** / **Would decide by policy** and **Decision policy**
  sections; `summarize` appends `; decided <id>=<option>, ...` (nothing when there are none, so
  the pinned renders are unchanged). `src/notify.js`: one event `decided:<id>` per decision.
  `src/store.js`: the `policyDecisions` key is documented (not added to `EMPTY`, so a fleet that
  never decides writes no new key). `ui/src/alarm-codes.js`: `decision-policy-failed`.
  `CONFIG.md`: "The decide stage".
- Tests: `tests/decision-policy.test.sh` (60 checks, written first: 35 failed on the pre-change
  tree) on a new fixture `tests/fixtures/decision-policy/` (two parked packages, no PR;
  `gh-wrap.sh` fails one record comment via `DP_FAIL_COMMENT`). `tests/unblock.test.sh`: 4
  `applyPlan` / record-line checks. Run locally and passing: decision-policy, unblock (131), cycle
  (126), daemon (44), decision-classes (37), notify (105), report (13), verify-stage (90),
  parked-after-pr (30). The UI unit tests (`ui/test/alarms-codes.test.js`) run in CI only (no
  `node_modules` here).

## Open questions for the coordinator

- The latch's count is keyed `latched` and is never reset by a merge, so after three policy
  resumes the latch stays for a person for good (until `state.json` is edited). The package does
  not say when it should reset; a follow-up could reset it on a cycle with movement.
- A latched cycle returns before the report is posted (pre-existing), so the "latched stays"
  note reaches the cycle's JSON/stdout, not the epic.

## Plan check

Package issue still matches: yes
