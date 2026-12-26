# HANDOFF: G0.1 — last activity on each package row (#510)

## Done

- `row.lastActivity = { kind: 'label' | 'pr' | 'comment', text, at } | null` on every row of
  `GET /api/fleets/:id/packages`. `rowsOf` copies it from the read (`src/ui/model.js`); peer rows get
  `null` (their read supplies none); drop rows keep the snapshot's, else `null`.
- `Tracker.lastActivityMany(repo, { issues, pulls })` (`src/tracker.js`): one GraphQL query per 50
  numbers, issues and PRs together, each an aliased `issueOrPullRequest(number:$n<i>)` with an
  `...on Issue` or `...on PullRequest` fragment and `timelineItems(last:2, itemTypes:[...])`. The
  numbers are `-F` variables. `activityOf` / `activityEvent` / `newerEvent` turn the nodes into the
  event; a PR's `createdAt` is its "opened" event. A counted node with no time throws (the read fails)
  rather than letting an older event pass as the newest.
- `readActivity` in `readLocal` (`src/ui/model.js`): one call per repo, inside the existing worker
  thread and 30 s cache. A failed read is logged to stderr, adds no error to the answer, and leaves
  `null` on every row it was to supply (a row whose PR read failed is `null`, not its issue's older event).
- Gitea: `GiteaForge.activityField` / `lastActivityMany` (`src/forge/gitea.js`) read
  `/issues/{n}/timeline` per issue and PR and map Gitea's types (label, comment, pull_push, review,
  merge_pull, close, reopen) to the GraphQL nodes. `bin/gh-gitea.js` answers the new query.
- Stubs: `tests/stubs/gh.js` answers the query from `activity.json` (`"fail"` fails it);
  `tests/stubs/gitea-server.js` serves `/pulls/{n}/reviews/{id}` and dates its label events.
- Fixtures: `tests/fixtures/ui/gh-root/*/activity.json` (new files only; existing fixture files unchanged).
- Tests: `tests/ui-last-activity.test.sh` (new); `tests/gitea.test.sh` sections B3 and C.

## Decisions to know

- `last: 2`, not the issue's `last: 1`: GitHub writes a merge as MergedEvent then ClosedEvent at the
  same second; with `last: 1` a merged PR would read "closed". `newerEvent` keeps the merge on a tie.
- `issueOrPullRequest(number:)` rather than `pullRequest(number:)`: `ui-read-api.test.sh` counts
  `pullRequest(number:` lines in calls.log as comment queries, one per repo.
- Gitea has no draft/ready events (a draft is a WIP title), so those never appear on Gitea. A Gitea
  review's state is read with one extra call, for the newest review only.

- Golden (attempt 2, after the G0.1-golden decision put it in the lane):
  `tests/fixtures/uv0/packages.expected.json` gains one `"lastActivity":…` member per row, after
  `"session"`, copied from the body `gate-u0-server.test.sh` check 3 served on the first
  `bash scripts/test.sh --changed` run (6562 bytes, the served size); nothing else in it changed.

## Next

- Open the `[READY]: G0.1` PR against `development` with `Closes #510`, wait for CI and stamp it.
- Later Board packages read `row.lastActivity` from the fixture.

## Plan check

Package issue still matches: yes

The one detail that differs from the issue's wording is `timelineItems(last: 2)` instead of
`last: 1`, for the merge/close tie described above; the shape, events, batching and failure
behavior are as the issue states.
