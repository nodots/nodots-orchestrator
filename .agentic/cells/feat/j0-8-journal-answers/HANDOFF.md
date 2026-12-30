# HANDOFF: J0.8 — each answer is journaled (#553)

## Done

- `plugins/fleet/src/unblock.js`: `applyJournaled(cfg, item, plan, { state, tracker, configFile, note, cycleId })`
  is the one helper. It appends `answered` (`acknowledged` when the option has
  `hold: true`) before `applyPlan`, and `applied` or `failed` after it. The
  event carries `key` (the item id), `issue`, `package`, `by`, `option`,
  `label`, `note`, and `cycleId` when a cycle decided. `failed` has
  `detail: "step <n> (<kind>): <error>"`.
- `plan()` now returns `by`: `coordinator <login>`, or the decider passed in.
  The record line is built from the same value, and is unchanged.
- `unblock.apply` calls the helper after the lock is held, and sets
  `report.journalError` when a journal write threw. The exit is unchanged.
- `plugins/fleet/src/cycle.js`: `decideStage` and `refusalStage` call the
  helper in place of `applyPlan`, under `--apply` only, with `r.cycleId`. A
  journal error goes to `r.journalError`. `journalExceptions` (J0.7) now keeps
  the first `journalError` of the cycle and no longer overwrites it.
- `plugins/fleet/tests/journal-answers.test.sh`: 66 checks. It was written
  first and failed 33 of 67 checks on the unchanged tree.

## Decisions a reader should know

- A hold writes `acknowledged` and then `applied` (its record step ran).
- A policy decision has no `note`: `decideStage` passes `policy recommended`
  to `plan()` as the resume reason only, and that is already in `by`.
- After a journal write throws, nothing more is written for that answer, so
  `applied` never appears without its `answered`.
- The clips are in characters: note 2000 (the issue's), label 500, detail
  1000. A line can still pass `journal.MAX_LINE_BYTES` (8192) on a note of
  characters that each escape to six bytes of JSON; `journal.append` then
  refuses the line and the apply reports `journalError`.
- The existing `unblock`, `decision-policy` and `refused-commands` suites
  needed no edit.

## Check, before the push

`bash scripts/test.sh --changed` at the code commit `32a67ab`, from the
worktree root: exit 0, ending

```
PASS  plugins/fleet/tests/journal-answers.test.sh  --- 66 checks, 0 failed
PASS  plugins/fleet/tests/unblock.test.sh  --- 132 checks, 0 failed
PASS  plugins/fleet/tests/decision-policy.test.sh  --- 66 checks, 0 failed
PASS  plugins/fleet/tests/refused-commands.test.sh  --- 40 checks, 0 failed
PASS  plugins/fleet/tests/gate-fv0.test.sh  --- 98 checks, 0 failed
ALL PASS
```

The full `bash scripts/test.sh` was not run in the worktree; `--changed` ran
every fleet fixture test. This file was added after that run.

## Next

- J0.9 reads these events to tell the worker; J0.10 follows.
- `report.js` does not render `journalError`; it is in the JSON report and the
  cycle record only, as in J0.7.

## Plan check

Package issue still matches: yes
