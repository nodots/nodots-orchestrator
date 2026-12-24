# HANDOFF: F0.9 — a refused command re-dispatches on an approved rule, or asks for the exact rule

## Done

- `src/unblock.js`: `refusalApproval(target, packageRules, refusal)` approves a
  refusal when an allow rule (the target's effective list, or
  `state.packageAllow[<id>]`) matches it under `reap.ruleMatches` and no deny
  rule does. `refusalsOf(cfg, state, session)` judges a session's
  `session.refused` against its own target. `list()` adds the item
  `refused:<package id>`, class `allow-rule`, with `rules` and the options
  `package` (recommended: record, package-allow, unpark, rework when a PR is
  open), `target` (record, config-allow) and `keep`. There are two new step
  kinds: `package-allow` adds to `state.packageAllow`, and `config-allow`
  appends to `targets[i].permissions.allow` through `config.saveConfigFile`,
  which keeps a backup. Neither is in `POLICY_STEPS`. `RECORD_LINE` also
  accepts the decider `fleet`.
- `src/cycle.js` `refusalStage`, after reap. It writes the `r.refused` rows.
  For a parked session whose refusals are all approved, and whose
  `BLOCKER.md` has `Class: allow-rule` or no ask, it runs `applyPlan` (record
  `<id> refused decided (fleet, <date>): refused commands approved: <rules>.`,
  unpark, rework with a PR). Without a PR, it closes the session and returns
  an unpark request, so the same cycle re-dispatches it. The dispatch reason
  carries the note. Each rule re-dispatches a package once
  (`state.refusalRedispatch`). A repeat of an approved rule stays parked and
  raises `refusal-repeat`. A failed step raises `refusal-redispatch-failed`.
  `refusal-repeat` is added to `FAULT`.
- `src/launch.js` `buildArgs({ packageAllow })`. The cycle passes
  `state.packageAllow[q.id]`. `src/claim.js` reads it through
  `store.packageAllowFor`.
- `src/report.js`: a **Refused commands** section.
- `ui/src/alarm-codes.js`: `refusal-repeat` and `refusal-redispatch-failed`.
  `ui/dist` is not rebuilt, because it is outside the lane.
- `CONFIG.md`: a "Refused commands" section.
- `tests/refused-commands.test.sh` and its fixture
  `tests/fixtures/refused-commands/setup.sh` and `claude-wrap.sh`. It failed
  30 of 42 checks before the change and passes 40 of 40 after it.

## Verified locally

These suites pass: refused-commands (40), unblock (131), decision-policy (60),
worker-permissions (39), refused-read (34) and cycle (126). CI on the PR is the
full run.

## Next

- Wait for CI on the PR, then stamp `VERIFIED`.

## Plan check

Package issue still matches: yes
