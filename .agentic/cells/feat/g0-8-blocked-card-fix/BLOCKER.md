# BLOCKER: G0.8 — two of the fix links need data or a view that is outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** issue #517; `plugins/fleet/src/ui/model.js` and `plugins/fleet/ui/src/views/Alarms.jsx`, both in `forbiddenPaths`
**Owner:** coordinator
**Un-blocks when:** G0.8-a and G0.8-b are decided on #517, and for an option that changes a forbidden file, that change is merged to `development`

## What was needed, and why

Everything the lane can deliver is built, tested and committed on `feat/g0-8-blocked-card-fix`. `bash scripts/test.sh --changed` ends `ALL PASS` at the commit that adds this file's sibling changes (lint, 34 unit files, build, e2e). No PR is open: `[READY]` would claim two links that do not work on real data.

1. **The issue link (SCOPE.json fault, unknown label).** #517 asks for "the issue on the tracker (http(s) URLs only, as `PullRequest` does)". `PullRequest` reads `pr.url` from the row. A package row has no issue URL: `plugins/fleet/src/ui/model.js:125-149` lists every row field, and `url` is only inside `pr`. A fleet entry has no forge URL either (`model.js:326-336`). The server already builds this URL, GitHub or Gitea, in `plugins/fleet/src/unblock.js:101-104` (`issueUrl`).
   - Built: `FixLink` in `plugins/fleet/ui/src/views/Board.jsx` links to `p.url` when it is http(s), and shows the text with no link otherwise. On the real server no row has `url`, so these two kinds show their text and no link today.
   - `test/blocked-card.test.jsx` gives its S1 and U1 rows a `url` field. That field is not in today's row shape. The test says so in a comment.
2. **"The Alarms view at that alarm" (launch alarms other than `launch-trust`).** The Alarms view keeps the selected alarm in component state only (`plugins/fleet/ui/src/views/Alarms.jsx:242`, `useState(null)`), and reads no URL parameter. A link can open the view for the fleet, not the alarm.
   - Built: the link is `#view=alarms&fleet=<id>`. It carries no alarm parameter, because nothing would read it and it would stay in the fragment on every later view change.

## Alternatives searched

- Build `https://github.com/<fleet.repo>/issues/<n>` in the UI — wrong for a Gitea fleet (`unblock.js:103` uses the forge URL from the config, which the UI does not have); a wrong link is worse than none.
- Take the URL from the fleet's unblock list (`item.url`) — only parked asks, decision alarms and held packages are listed (`unblock.js:185-212`, `346`, `430-432`); a SCOPE.json fault or an unknown label is none of them, so those cards would still have no link.
- Derive the tracker base from another item's `url` in the same list — works only when the list is not empty, and parses a URL by guesswork.
- Use `p.pr.url` — a PR is in a target repo, not the tracker repo, and most blocked packages have no PR.
- Select the alarm from the Board by state shared with the Alarms view — the shell owns view state (`plugins/fleet/ui/src/App.jsx`, forbidden), and views share nothing but the URL fragment.
- Scroll to or highlight the alarm from outside `Alarms.jsx` — the rows carry `data-code` only (`Alarms.jsx:131`), and the detail pane opens on a click handled inside the view.

## The ask

G0.8-a: Where does a Blocked card get its issue's tracker URL? (a) add `url` to each package row in `plugins/fleet/src/ui/model.js` (built as `issueUrl` in `unblock.js` builds it), in a new package or by widening this lane; the UI here already reads it (b) accept G0.8 as built: the SCOPE.json and unknown-label cards show their text and no link, and #517 is edited to say so (c) drop the tracker link from G0.8 and remove the `p.url` read : (a), one field in one function, and the server already has the logic : decide-by the next G0.8 dispatch : cost-of-waiting G0.8 has no PR; the Blocked card's text and its wizard, Trust and Alarms links, which work today, are not merged

G0.8-b: How exact is the Alarms link? (a) accept the fleet's Alarms view as the target, as built, and edit #517 to say "the Alarms view for its fleet" (b) a follow-up package in `plugins/fleet/ui/src/views/Alarms.jsx` reads an `alarm=<code>#<issue>` fragment parameter and selects it; this lane then adds the parameter to the link : (a) now, (b) as its own package, since the Alarms open tab lists few alarms and the code is in the card's chip : decide-by the next G0.8 dispatch : cost-of-waiting none beyond G0.8-a; the link works as built
