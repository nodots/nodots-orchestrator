# HANDOFF: A0.2b (#621)

## Done
- `plugins/fleet/ui/src/attention.js` (`fleetItems`, blocker loop): an unrecognized blocker whose row is known and merged (`row.merged` or `status` `cell:merged`) or not `OPEN` gives no item and does not claim the issue. A blocker with no row, or an open unmerged row, stays a `blocker-unread` item. Kind comment at the top updated.
- `plugins/fleet/ui/test/attention.test.js`: new test covering merged+open, `cell:merged`, closed, open unmerged, and no row. It failed before the change and passes after.
- `GET /api/fleets/:id/blockers` unchanged.

## Next
Nothing; wait for CI and merge.

## Plan check

Package issue still matches: yes
