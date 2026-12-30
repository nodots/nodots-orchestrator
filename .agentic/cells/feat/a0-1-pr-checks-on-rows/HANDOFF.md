# HANDOFF: A0.1 — each package row carries its PR's checks and whether the PR is ready

Package issue: #585. Branch: `feat/a0-1-pr-checks-on-rows`.

## What is done

- `plugins/fleet/src/tracker.js:39` `PR_FIELDS` asks for the head commit's check
  rollup on the batched PRs-by-head query: its state, and the count of check
  runs and status contexts per state. No request per PR.
- `plugins/fleet/src/ui/model.js` `rowsOf` gives `row.pr` three fields:
  - `base`: `baseRefName`, null when the read has none.
  - `ci`: `{ state, pass, fail, pending }` (`ciOf`), null when the read carries
    no rollup. `state` is the forge's rollup state as given.
  - `ready`: the title starts `[READY]:` and the PR is not a draft (`readyOf`).
- Buckets (`CI_BUCKET`): cancelled, timed-out, action-required, startup-failure,
  stale, failure and error are `fail`; success, skipped and neutral are `pass`;
  any state the map does not name is `pending`.
- A Gitea PR has `ci: null`: `forge/gitea.js` `pullShape` carries no rollup, and
  no commit-status request is made.
- A drop snapshot row from before this change answers `base`, `ci` and `ready`
  as null (`dropPr`); a snapshot that has them keeps them.
- `tests/stubs/gh.js` answers a PR's `commits` only when the query asks for
  `statusCheckRollup`, so a test fails when the query stops asking.
- The ui fixture's PRs 201 (green) and 202 (red, draft) carry a rollup; the uv0
  golden and `ui-read-api.test.sh` follow.

## Evidence

- `tests/ui-pr-checks.test.sh` was committed first (4abdf72) and failed 22 of
  38 checks on the unchanged tree; it passes 38 of 38 after the change.
- gh calls for one packages read of the fixture fleet: 6 before, 6 after.

## What a reader should know

- The rollup field names were not checked against the live GitHub API in this
  session: `gh api graphql` and a fetch of the GraphQL reference were both
  denied. The query text is the one commit b8a15e9 shipped. A wrong field name
  fails every PR read loudly (`PR list for <repo> failed`), on the cycle too,
  since `cycle.js`, `claim.js` and `unblock.js` use the same query. Run one
  packages read against a GitHub fleet before release.
- `ready` reads the title and the draft flag only, as the issue states. A merged
  PR titled `[READY]:` has `ready: true`; a consumer checks `pr.state` too.
- `COMPLETED` (a check run with no conclusion) is not in the map, so it counts
  as `pending`. b8a15e9 counted it as `pass`.
- A drop row's `ready` and `base` are null when the snapshot lacks them. The
  issue names null for `ci` only; null for the other two follows `row.url`.

## What is next

- A0.2 and A0.3 read `row.pr.ci` and `row.pr.ready`.

## Plan check

Package issue still matches: yes
