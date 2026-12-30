# HANDOFF: J0.9 — The decision reaches the worker: a re-dispatch names what was decided (nodots/nodots-orchestrator#554)

Branch `feat/j0-9-decision-reaches-worker`, from development 8bb84f8 (contains J0.8, #578).

## Done

- `plugins/fleet/src/cycle.js` `launchReason(cfg, q, r)`: for a request with
  `from` (a re-dispatch), reads the journal (`journal.read`, `issue` the
  package's, `since` `q.from.startedAt`) and takes the `answered` events whose
  key starts `ask:`, `unpark:` or `refused:`. With any, the reason is
  `<reason>. Decided since your last attempt: <key>: <label>[ — <note>] (<by>, <date>); ...`,
  oldest first; a note is clipped to 600 characters and the decisions' text to
  2400, each with `…`. With none, `q.reason` as it was.
- The launch loop passes that reason to `launch` and writes it to
  `state.dispatches`. `q.reason` and `session.retry.reason` are not changed, so
  a request held on `wip-cap` does not grow, and the `worker-vanished`
  comparison holds.
- A journal that cannot be read does not stop a launch: the launch gets
  `q.reason` and the cycle reports `journalError`.
- A decision is told once: the launch replaces the session record, so the next
  re-dispatch reads from the new session's `startedAt`.

## Tests

- `plugins/fleet/tests/decision-prompt.test.sh`, fixtures in
  `tests/fixtures/decision-prompt/`: 50 checks. Written first; 12 checks failed
  before the change in `cycle.js`. Covers the unpark path, the rework path
  (open PR), two answers oldest first, the negatives (a hold, an alarm ack, a
  decision before the previous attempt, a 5000-character note), a request held
  two cycles on `wip-cap`, and no journaled decision.
- `plugins/fleet/tests/decision-policy.test.sh:92` and
  `plugins/fleet/tests/refused-commands.test.sh:82`: the one assertion in each
  that compares the dispatch reason now expects the decision text (J0.9-a,
  decided 2026-12-30, option (a)). Nothing else in them changed.

## Attempt history

- Attempt 1 built the change and stopped on J0.9-a: the two suites above
  asserted the old reason and were outside the lane. The coordinator chose (a),
  widened the lane and removed `BLOCKER.md` (5e1b9de, 698693a).
- Attempt 2 updated the two assertions and opened the PR.

## Next

- Nothing in this package. Observed and not in the lane: a `HANDOFF.md` for
  UW.2 (#439) is tracked at the repo root on `development`; the contract puts
  handoffs in the cell directory.
- A decision made by the policy or by fleet (`by` `policy recommended`,
  `fleet`) is told to the worker like a person's. #554 puts no filter on `by`.

## Plan check

Package issue still matches: yes
