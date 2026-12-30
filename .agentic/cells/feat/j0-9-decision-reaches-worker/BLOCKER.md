# BLOCKER: J0.9 — two suites outside the lane assert the dispatch reason the package changes

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** scope
**Reference:** issue #554; `plugins/fleet/tests/decision-policy.test.sh:92`, `plugins/fleet/tests/refused-commands.test.sh:82`
**Owner:** coordinator
**Un-blocks when:** J0.9-a is recorded on epic #545 and, for option (a), the two test files are in `allowedPaths` of #554's `SCOPE.json`

## What was needed, and why

The change is built as #554 states it and committed on the branch (d6f2cc5, not pushed; no PR):

- `plugins/fleet/src/cycle.js`: `launchReason` reads the journal for the package's `answered` events with key `ask:`, `unpark:` or `refused:` since `q.from.startedAt`, and the launch call and `state.dispatches` get `<reason>. Decided since your last attempt: ...`. `q.reason` and `retry.reason` are unchanged.
- `plugins/fleet/tests/decision-prompt.test.sh` with `tests/fixtures/decision-prompt/`: 50 checks, 0 failed. Before the change the same file failed 12 checks.
- `vanished`, `reap`, `cycle`, `rework-stage`, `journal-answers`, `parked-after-pr`, `redispatch-hold`: 0 failed.

`bash scripts/test.sh --changed` ends `FAILED`, on two checks, every other fleet suite passing:

```
FAIL  plugins/fleet/tests/decision-policy.test.sh  --- 66 checks, 1 failed
  FAIL  B: the dispatch is an unpark
        expected ["unparked"], got ["unparked. Decided since your last attempt: ask:P1.1-a: run the browser runner (policy recommended, 2026-12-30)"]
FAIL  plugins/fleet/tests/refused-commands.test.sh  --- 40 checks, 1 failed
  FAIL  A: the dispatch reason names the approved rule
        expected ["refused commands approved: Bash(gh pr list *)"], got ["refused commands approved: Bash(gh pr list *). Decided since your last attempt: refused:P1.1: refused commands approved: Bash(gh pr list *) (fleet, 2026-12-30)"]
```

Both are deterministic and both are the change working as #554's scope of work says: since J0.8 the decide stage journals `answered ask:<id>` by "policy recommended" and the refusal stage `answered refused:<id>` by "fleet" (`src/unblock.js:752`), and #554 takes every `answered` event with those key prefixes, whoever answered. Each assertion compares `state.dispatches[...][1].reason` for equality with the old reason. Neither file is in `allowedPaths`. #554's acceptance names the `reap`, `cycle` and `rework-stage` suites and also asks for `ALL PASS`; the two cannot both hold as the lane is cut.

## Alternatives searched

- Edit the two assertions — both files are outside `allowedPaths`.
- Tell only a person's answers (`by` starting `coordinator `) — passes both suites, but #554 puts no filter on `by`, and a worker whose ask the policy decided would not learn which option was chosen. A design decision the package does not make.
- Put the decision in the prompt only and leave `state.dispatches` as it was — passes both suites, but #554 says the reason is "written to `state.dispatches`".
- Skip a decision whose label equals the reason — fixes the refusal case only.

## The ask

J0.9-a: How do the two out-of-lane assertions and #554's scope agree? (a) widen the lane to `plugins/fleet/tests/decision-policy.test.sh` and `plugins/fleet/tests/refused-commands.test.sh`, and the worker updates the two assertions to expect the decision text (b) tell the worker only a person's answers, so policy and fleet decisions add nothing to the reason and both suites stay as they are; #554 edited to say so (c) put the decision in the launch prompt only and leave the reason in `state.dispatches` as it was; #554 edited to say so : recommend (a), since it is #554 as written, and a policy-decided ask is where the worker most needs the chosen option : decide-by the next J0.9 dispatch : cost-of-waiting J0.9 has no PR, and the epic's later packages that read the dispatch reason wait on it.
