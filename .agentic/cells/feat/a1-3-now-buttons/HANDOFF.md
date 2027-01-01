# HANDOFF: A1.3 (#596) Merge, Rerun checks and Send back as buttons on the Now items

## Done
- `components/now/Needs.jsx`: an `Actions` block per item. merge: Merge (recommended, first) and Open PR; ci-red: Send back to worker (recommended) and Rerun failed checks; stalled: Run cycle and Open worker; blocker-unread: Open worker only. Links A0.5 put on an item stay. No button for a peer or drop fleet (`fleet.peer`, `fleet.drop`, `item.readOnly`), a Gitea PR (`config.raw.forges[repo].type`), or a PR with no 40-hex head.
- `components/actions/ActionButton.jsx`: three actions added (`merge`, `rerun-checks`, `send-back`); the existing three are unchanged. New props `issue`, `head`, `subject`, `detail`, `onSettled`, `onBusy`. Send back requires a note (submit disabled until non-blank). A 409 shows the server's message in the dialog.
- `api.js`: `ACTIONS` gains the three routes.
- `views/Now.jsx`: when an action dialog closes after a run, it reads again with `refresh=1` on the packages; a timed read waits while a dialog is open (else a merged item would unmount its own dialog). A send-back with exit 0 is remembered as `{ head, session mark }`; the item says `sent back, waits for the next cycle` until the PR head or the session (`id:attempt:status`) changes.
- Tests: `ui/test/now-actions.test.jsx` (new), `ui/e2e/now-actions.spec.js` (new, real fleet-ui with the gh stub: a moved head refuses with the reason and merges nothing; a merge lands and the item leaves). `now.test.jsx` (button name `Open worker`) and `actions.test.jsx` (`merge` is now routed, so the unrouted example is `delete-all`) adjusted.

## Next
- Nothing in the package. The "under Since you last looked after the next cycle" criterion depends on the next cycle's activity events; it was not exercised here (no cycle is run by the fixture).

## Notes for a cold session
- Tests were written together with the change, not before it, so the failing-first step of the worker contract was not followed for `now-actions.test.jsx`.
- `npm --prefix plugins/fleet/ui ci` is needed in a fresh worktree before `npm --prefix plugins/fleet/ui test -- <file>`.

## Plan check

Package issue still matches: yes
