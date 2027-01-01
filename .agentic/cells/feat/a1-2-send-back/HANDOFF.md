# HANDOFF: A1.2 (#595) send-back route

## Done
- `plugins/fleet/src/ui/routes/send-back.js`: `POST /api/fleets/:id/actions/send-back`, body `{ issue, head, note }`, through `runExclusive`. It posts the note, a blank line and `REWORK: <login> @ <head>` with `tracker.prComment`; `<login>` is `tracker.login(repo)`. It starts no cycle; the answer says the worker goes back at the next cycle.
- 409 with the reason when: no open PR; the head moved (the list's, then `viewPull` fresh); latched; no session record, or a status that is not `closed` (`src/rework.js:119`); no `agent-ready` (`viewIssue`, fresh); at `maxEscalations` (`prior.length - 1 >= maxEscalations`, as `src/cycle.js:836`). 404 for an issue not of the epic. A peer is the 403 of `actions.js`.
- 400 for a bad body; a note line that starts `REWORK:`, `VERIFIED:`, `REVIEWED:` or `Review by` after `\n`, `\r`, U+2028 or U+2029 (or at the start) is refused.
- `tests/ui-send-back.test.sh` (136 checks): refusals A, bad bodies B (each prefix after each terminator), the comment C, and D: a real `fleet cycle --apply` re-dispatches the worker, and a second send-back at the same head re-dispatches again.
- The two write-route counts are 15 (`gate-u3-fleets`, `gate-lv0-drop`); the peer 403 for send-back is in both.

## Notes
- The route was written before its test, so the test was never seen red against a missing route.
- `tracker.prComment` is a synchronous child, so the server answers nothing else while it runs. Two requests at once are two send-backs in turn, never a 409; the test says so. The route reads (PR, issue, login) are synchronous too, as in A1.1.
- The row carries no `agent-ready`, and `model.js` is forbidden, so the route reads the issue fresh.

## Next
- Nothing in this package. The Now view's button (a later package) calls this route.

## Plan check

Package issue still matches: yes
