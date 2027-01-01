# HANDOFF: A1.5 — All fleets in Cycles, one set of charts

## Done
- `plugins/fleet/ui/src/views/Cycles.jsx`: with All fleets, `AllCycles` reads each readable fleet's `/api/fleets/:id/cycles` (local and drop; a GitHub peer is not read) and draws one set of five charts. `sumOverFleets` orders every record by `at`; each point sums each fleet's newest record at or before it. A fleet adds nothing before its first record. A record with no count adds nothing and is never read as 0. A point with no count from any fleet is "no count".
- A point's title is `<fleet> <cycle>, total: <n>`, so the same cycle id in two fleets is two points.
- An unreadable fleet shows `fleet <id>: <error>` above the charts; the scope line says "Left out: <id> (unreadable)". A peer is named in a note and in "Left out". The one-fleet view is unchanged.
- Tests: four new in `test/cycles.test.jsx` (summed fixture with known numbers, failed read, same cycle id, no-count plus peer). Updated the All-fleets cases in `fleet-of-fleets.test.jsx`, `url-state-views.test.jsx` and the e2e specs `fleet-of-fleets`, `gate-u3-fleets`, `gate-lv0-drop`.
- `bash scripts/test.sh --changed` ends `ALL PASS`.

## Next
Nothing in this package.

## Plan check

Package issue still matches: yes
