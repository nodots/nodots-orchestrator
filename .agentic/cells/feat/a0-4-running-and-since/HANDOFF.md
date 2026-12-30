# HANDOFF: A0.4 — The Running and Since sections

Package issue 588, branch `feat/a0-4-running-and-since`, worker h.

## What is done

Two components of the Now view, with their data passed in. Neither makes a
request, and neither is mounted yet: A0.5 builds the view.

- `plugins/fleet/ui/src/components/now/Running.jsx` — one line per live
  session across fleets, then one line per fleet.
- `plugins/fleet/ui/src/components/now/Since.jsx` — the events of
  `GET /api/activity` counted by kind and listed, and the window they are
  read for (`seenWindow`, `useSeen`).
- `plugins/fleet/ui/test/now-running.test.jsx` (17 tests),
  `plugins/fleet/ui/test/now-since.test.jsx` (13 tests),
  `plugins/fleet/ui/test/fixtures/now/two-fleets.json`.

The tests were committed first (041350a) and failed on the missing imports;
the components came in the next commit.

## What A0.5 needs to know

**Running** props: `fleets`, `packages`, `sessions`, `configs`, `lastCycles`,
`now`, `onOpenWorkers`. Every map is keyed by fleet id, in the shapes
`ui/src/attention.js` takes: `configs[id]` is the whole answer of
`GET /api/fleets/:id/config` (its `loaded` is read), and `lastCycles[id]` is
the record itself, not the `{ cycles: [...] }` answer. A failed read is
`{ error }` in place of its answer.

- A session is live when `alive === true`, the rule of `ui/src/status.js:193`,
  so the Status block and this one count the same workers.
- A free slot is `wipCap` less the live sessions, the count the cycle launches
  by (`plugins/fleet/src/cycle.js:863`).
- `onOpenWorkers(fleetId)` is called when a session's line is pressed. The view
  writes `view=workers&fleet=<id>` (`ui/src/urlState.js`). Without the prop the
  line is text.
- Sessions that were not read say `workers not read: <error>`; a fleet of this
  machine with null sessions says `workers not known`. Neither says
  `no worker running`.

**Since** is controlled. The view holds the window:

```jsx
const seen = useSeen();   // { since, marked, kept, markSeen }
// read GET /api/activity?since=<new Date(seen.since).toISOString()>
<Since events={answer.events} reads={answer.fleets} fleets={fleets} packages={packages}
       since={seen.since} marked={seen.marked} kept={seen.kept} now={now} onMarkSeen={seen.markSeen} />
```

- `seen.since` changes only when Mark as seen is pressed, so it is safe as an
  effect dependency.
- The mark is kept in `localStorage` under `fleet-ui.now.seenAt`, an ISO time.
- When storage throws on the write, the window still moves on the page,
  `kept` is false, and the block says a reload shows the last 24 hours.
- `reads` is the answer's `fleets`. A fleet with an `error` is shown as not
  read, and `Nothing changed` then ends `in the fleets that were read`.
- The answer is capped (`limit`, 100 when absent, `src/ui/routes/activity.js`).
  The block counts what it is given; it does not know of events over the cap.

## Decisions the issue did not spell out

- An event's link is its issue (`issue <n>`), from the row's `url`, only when
  that is http(s). The Running lines carry no link: a line is one button.
- A session past its timeout says `over its timeout`; past 80% and not over,
  `near its timeout`. At exactly 80% it is not marked.
- A kept mark ahead of now is treated as none: it would hide every event.
- A drop fleet's sessions are in its snapshot, so its line gives the count and
  also says its workers run on its own machine.

## Checks

`bash scripts/test.sh --changed` was run once in the worktree before the push.
CI runs the same on the PR, and its green run at the head is the evidence.

## Next

A0.5 mounts both in `ui/src/views/Now.jsx`.

## Plan check

Package issue still matches: yes
