# HANDOFF: G0.7 — Trust fix page (#516)

## Done

- **View.** `plugins/fleet/ui/src/views/Trust.jsx`: reads `GET /api/fleets/:id/trust` and lists each target (repo, key, trusted or not, read error, packages held). An untrusted target has an "Accept trust" button. Its dialog names the path, the file and `projects["<key>"].hasTrustDialogAccepted`, and says workers will then use the repo's `permissions.allow` rules. Confirm posts `{ key }` to `actions/trust`, then the targets are read again. A refused write (409) shows its error in the dialog, which stays open. A peer or drop fleet gets a note and no request.
- **Registry.** `views/index.js` exports `hiddenViews` (Trust, `hidden: true`) and `allViews`. `views` is still the six nav views, because `src/App.test.jsx:44-45` (outside the lane) asserts that export holds exactly six.
- **Shell.** `App.jsx` resolves the URL's `view` against `allViews` and the nav maps `allViews.filter(v => !v.hidden)`. `#view=trust&fleet=<id>` opens the page with no nav item selected.
- **Alarms.** An open `launch-trust` alarm's detail on a local fleet has a "Fix" link (`TrustFixLink` in `Trust.jsx`): an anchor with the page's href, and a plain click is one history entry. No link on a resolved alarm or a read-only (drop) fleet. G0.8 can use `TrustFixLink` on a Blocked card.
- **E2E server.** `e2e/server.js` writes `{}` to `<temp dir>/claude.json` and passes it as `CLAUDE_CONFIG_FILE`. The temp directory is the one it already removes on exit, so the file and `acceptTrust`'s backups go with it.
- **Tests.** `ui/test/trust.test.jsx` (10), two tests added to `ui/test/nav-rail.test.jsx`, `ui/e2e/trust.spec.js` (2). Committed first, alone (`b8101ab`), and `bash scripts/test.sh --changed` was red on that commit.

## Learned

- The fixture's `launch-trust` alarm detail starts with `./api`, and the route matches held packages on the resolved absolute `localPath`. So against the fixture, "Packages held" is `none`. The unit test covers held packages; the e2e does not assert them. The fixture was left as it is.
- An open MUI dialog hides the page behind it from role queries in jsdom. Read a row behind a dialog with `document.querySelector`.
- This session's permissions allow `bash scripts/test.sh --changed` only in that exact form: no pipe, no redirect, no `npm` call. The UI tests run only through it.

## Next

- G0.8 links a Blocked card's `launch-trust` reason to this page.

## Plan check

Package issue still matches: yes
