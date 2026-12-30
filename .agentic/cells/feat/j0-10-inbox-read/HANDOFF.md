# HANDOFF: J0.10 — one read for every open exception across fleets, and one for the journal (#555)

## Done

- `plugins/fleet/src/ui/unblock-read.js` (new): `list` and `peerAnswer`, moved
  unchanged from `src/ui/routes/unblock.js`, which now requires `list`.
- `plugins/fleet/src/ui/routes/inbox.js` (new): `GET /api/inbox[?fleet=<id>]`
  -> `{ items, fleets }`. Each fleet is read through `unblock-read` at once;
  each item gets `fleet`, `readOnly` and `raisedAt`. Order: latch, gates, then
  oldest `raisedAt`, nulls last; ties keep the fleets' and the lists' order.
  A fleet whose read fails has `error`, `count` 0, `lock` null and no items;
  the answer is still 200. An unknown `?fleet=` is a 404.
- `plugins/fleet/src/ui/routes/journal.js` (new):
  `GET /api/fleets/:id/journal?limit&since&issue` -> `{ events, skipped }` from
  `journal.read`. A peer is a 404.
- `plugins/fleet/bin/fleet.js`: `fleet journal [--json] [--limit <n>]
  [--issue <n>] [--since <iso>]`; `limit` and `since` take a value; the command
  is in the header list.
- Tests, written first and failing on the pre-change tree (64 of 79 and 39 of
  57 checks failed): `plugins/fleet/tests/ui-inbox.test.sh`,
  `plugins/fleet/tests/journal-cli.test.sh`, on the fixture
  `plugins/fleet/tests/fixtures/ui-inbox/setup.sh` (two local fleets, each with
  a gh stub of its own through `bins.gh`, so one can fail alone).

- J0.10-b (decided 2026-12-30; scope re-cut at a81fc72): the two browser
  specs expect P1.8's Blocked card as it settles. The fixture's newest cycle
  record has `unlaunchable` on #18, so the fleet's unblock list holds an alarm
  item for P1.8 and `ui/src/views/Board.jsx:96-97` answers `ask` once
  `GET /api/fleets/:id/unblock` has answered; `alarm` stood only while that
  read was loading, which is why CI was red on #583 at 82b299a and the
  worktree run was not.
  - `ui/e2e/gate-gv0.spec.js:178`: P1.8's kind is `ask` (was `alarm`); the
    retrying `toHaveAttribute` at `:197` waits for the read.
  - `ui/e2e/board.spec.js:213-217` (G0.8): waits for `data-kind="ask"`, then
    the same text (`unlaunchable.detail`, the item's question) and the
    `Decide P1.8 unlaunchable` button, in place of the Alarms link that is
    there only until the read answers.

## Choices the issue left open

- `limit` over 1000 on the route is a 400 naming the limit, not a clamp to
  1000: a clamp would answer a different question than the one asked.
- `fleet journal` has no default `--limit`: it prints every event. The route
  defaults to 200.
- In the inbox, a fleet whose journal cannot be read (not: is absent) is a
  fleet with `error`, like a failed tracker read. Its items are not listed
  with a guessed `raisedAt`.
- An inbox item's `raisedAt` from a journal event whose `at` is not a date is
  ignored; an item whose `raisedAt` is not a date sorts with the nulls.
- A peer's 404 on the journal route is checked in the route itself
  (`model`'s `local` is not exported, and `src/ui/model.js` is outside the
  lane); the server's `peers.guardRoutes` answers the same 404 first.

## Next

- `plugins/fleet/README.md` and `CONFIG.md` are outside the lane: the two
  routes and `fleet journal` are documented only in the file headers and the
  `fleet --help` text.
- The inbox reads each local fleet's whole `events.jsonl` on the server's
  thread on every request. The file is append-only and never pruned; if it
  grows large, move that read into the worker (`src/ui/read-worker.js`).
- The Inbox program's UI builds on `GET /api/inbox`; no UI file changed here.

## To resume

Run from the worktree root: `bash plugins/fleet/tests/ui-inbox.test.sh`,
`bash plugins/fleet/tests/journal-cli.test.sh`, then
`bash scripts/test.sh --changed`.

## Plan check

Package issue still matches: yes
