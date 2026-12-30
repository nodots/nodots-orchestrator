# HANDOFF: J0.6 — every queued alarm is an item with options and a recommended one (#551)

## Done

- `plugins/fleet/src/unblock.js`
  - `alarmItems` takes every open alarm whose catalog entry (`src/alarm-catalog.js` `entryOf`) has `queue: true`, but `latched`. A code with no entry is queued (`entryOf` answers `queue: true`, `known: false`).
  - A code outside `DECISION_CODES` is one item per code and issue; a second alarm with the same code and issue adds its detail to the question, one per line.
  - Decision ids of the new items: `<package id> <code>`, `#<issue> <code>` when the issue is no package of the epic, `<code>` with no issue. The decision codes keep `pkg ? "<id> <code>" : <code>`.
  - `alarmOptions` for a new item: `hold` (with an issue only: `record`, remove `agent-ready`, remove `cell:queued`), `ack` (`record`), `keep` (`record`, `hold: true`). `recommended` is the catalog's; `ack` when the catalog says `hold` and there is no issue.
  - Every alarm item, the decision ones too, carries `kind`, `meaning` and `action` from the catalog. A new item's `class` is `null`.
- `plugins/fleet/tests/unblock-alarms.test.sh` and `tests/fixtures/unblock-alarms/setup.sh`: new, 50 checks. Committed first (c7d7dd7), 34 of 48 failing against the unchanged source.
- `plugins/fleet/tests/decision-policy.test.sh`: case G, the cycle under `decisionPolicy: "recommended"` applies none of the new items.
- `plugins/fleet/tests/ui-drop.test.sh`: a drop fleet's `GET .../unblock` lists the snapshot's open alarm as a read-only item.
- `plugins/fleet/tests/unblock.test.sh`: one assertion changed, see below.

## What a reviewer should know

- **One existing assertion in `tests/unblock.test.sh` changed** (case I, the peer). The drop snapshot `tests/fixtures/ui-drop/valid/snapshot.json` has an open `stale-pr` alarm on #12. It has no catalog entry, so it is now an item, and the peer's list is `["alarm:stale-pr#12","alarm:escalation-cap#12"]`, not `["alarm:escalation-cap#12"]`. The assertion on the escalation-cap item's options is kept, read by id. This follows the issue's "Peers ... gets the new items as a read-only guide"; no decision-code case changed.
- **A second alarm item on the same package hides `held:<n>`.** `list` marks an issue covered while any alarm item for it is listed (`covered`, unchanged). After `hold` on one alarm, `held:<n>` appears once no other alarm item for that issue is listed. The fixture keeps one queued alarm on #4 for that reason.
- The fixture has no `recommended: null` alarm without an issue other than `latched`, which is never an alarm item; the catalog's null codes are the decision codes, all raised with an issue.
- `hold` is offered for any alarm with an issue, also when the issue is no package of the epic (the issue's wording: "with an issue").

## Evidence

- `bash plugins/fleet/tests/unblock-alarms.test.sh`: 50 checks, 0 failed
- `bash plugins/fleet/tests/unblock.test.sh`: 132 checks, 0 failed
- `bash plugins/fleet/tests/decision-policy.test.sh`: 66 checks, 0 failed
- `bash plugins/fleet/tests/ui-drop.test.sh`: 98 checks, 0 failed
- `bash plugins/fleet/tests/gate-lv0-drop.test.sh`: 93 checks, 0 failed
- `bash scripts/test.sh --changed`, attempt 1: `FAILED` on `plugins/fleet/tests/journal.test.sh` (`50 concurrent appends leave 50 lines`), J0.1's test. Decided on #545 and fixed by #572; `development` with the fix is merged into this branch (630e0c3).
- `bash scripts/test.sh --changed`, attempt 2 at 630e0c3: `FAILED` on `plugins/fleet/tests/gate-fv0.test.sh` only (6 of 99 checks), all following from `tmux -L fleet-fv0-test-<pid> new-window for window F1.3 failed: server exited unexpectedly`. Classified an infrastructure red (worker contract §5), one re-run.
- The re-run, same tree: `ALL PASS`, 104 test files, exit 0.

## Next

- J0.8 follows on `src/unblock.js`.
- The unblock UI shows the new items through the existing item view; it does not yet show `meaning` and `action`. `plugins/fleet/ui/**` is outside this lane.

## Plan check

Package issue still matches: yes
