# HANDOFF: A0.3 — One read of what happened across fleets, since a time

Package issue: #587. Branch: `feat/a0-3-activity-read`.

## Done

- `plugins/fleet/src/ui/routes/activity.js`: `GET /api/activity?since=<iso>&limit=<n>` -> `{ events, fleets }`. The file's header comment is the contract.
- `plugins/fleet/tests/ui-activity.test.sh` (61 checks) on `plugins/fleet/tests/fixtures/ui-activity/` (three local fleets, built at test time by `setup.sh`), a GitHub peer and a drop fleet. Written first: 56 of 61 checks failed before the route existed.

## Choices the issue left open

- `by` and the option's label of an `answered` event are in its `text`; the event keeps the seven fields of the issue. `ref` of a journal event is the exception's key; of `latched` and an escalation's `failed`, null.
- `count` is the fleet's events in the answer, after `limit`, as `routes/inbox.js` counts its items.
- A fleet whose read fails gives no events at all, its cycle records' neither, as the inbox does.
- A `limit` over 500 is a 400, as `routes/journal.js` treats its maximum.
- A record with no `at` (a hand-built snapshot) has the time its id starts with; one with neither is the fleet's error.
- A repeated movement keeps the first event. A re-dispatch on the same branch is so one `launched` event, by the issue's rule (fleet, issue, kind, ref).

## Known limit

Only records at or after `since` are opened. A merge whose merge-stage record is before `since` and whose sync record is after it shows as the sync's event (its time and `ref`). Closing that needs a read of older records, which the issue rules out.

## Next

A0.4 (#588) renders these events in `Since.jsx`. Nothing is left open in this package.

## To resume cold

Run `bash plugins/fleet/tests/ui-activity.test.sh` for the route alone; `bash scripts/test.sh --changed` from the worktree root for the check.

## Plan check

Package issue still matches: yes
