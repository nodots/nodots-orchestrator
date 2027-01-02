# HANDOFF: D0.1 — worker status record (#365)

**State: blocked.** See BLOCKER.md next to this file. The code is done and committed; no PR is open.

## Done

- `plugins/fleet/src/worker-status.js` (new):
  - `render` and `parse`. The marker is escaped as in `report.js:177`. The field check refuses unknown fields, including inside `exit`; times must be ISO 8601; string values are single-line and at most 200 characters.
  - `runKey`, `hostLabel`, `workerLogins`, `trusted`, `upsert`, `HEARTBEAT_MS`, `heartbeatMs(env)` and `isStale`.
  - Logins are compared ignoring case and ignoring a trailing `[bot]`. REST gives a GitHub App's login with the suffix and GraphQL without it.
  - `upsert` never throws. When the comment rows carry no `login` (Gitea's `forge/gitea.js:148` until D0.2), it refuses, so it cannot post a duplicate on every heartbeat.
- `plugins/fleet/src/tracker.js`:
  - `editComment(repo, id, body)` runs `gh api -X PATCH repos/<r>/issues/comments/<id> -F body=@-` with the body on stdin. The id must be numeric. It is in `REPO_METHODS`.
  - The Gitea wrapper returns `{ok:false}` for a method `GiteaForge` lacks (today that is `editComment`, until D0.2) instead of throwing a TypeError.
  - `comment()` returns `id`, parsed from the `#issuecomment-<id>` URL, or null when the URL has none.
  - `listComments` uses the `peers.js` projection, so its rows now also carry `login`.
  - `listCommentsMany` and the new `listIssueCommentsMany` share `commentsMany(repo, numbers, kind)`. `listCommentsMany` rows stay exactly `{id, body, created_at}`, on the overflow re-read too.
- `plugins/fleet/tests/stubs/gh.js`:
  - Comment ids come from a counter (the largest existing id plus one), and each comment stores `login` from `FLEET_STUB_LOGIN`.
  - The stub prints URLs ending `#issuecomment-<id>`.
  - Comment listing honors the `login` projection.
  - New route: `PATCH .../issues/comments/<id>`, logged as `edit-comment <r> <id>`.
  - New route: the `issue(number:)` GraphQL bulk read, logged as `issue-comments-many`.
  - New failure switches: `fail.json` keys `comment` and `edit-comment`.
- `plugins/fleet/tests/worker-status.test.sh`: 47 checks, 0 failed. The first 44 were written before the code, and 41 of those failed then.
- An independent review (REVIEW.md passes) found 2 Important issues: duplicate posts on Gitea, and the `[bot]` login mismatch. Both are fixed and have tests. I also fixed the nits: times, a non-array trust list, and a stray `FLEET_STATUS_HEARTBEAT_MS` in the caller's environment.

## Next

1. The coordinator answers BLOCKER D0.1-a. With option (1), make two changes:
   - `plugins/fleet/tests/unblock.test.sh:112`: expect `https://example.invalid/1#issuecomment-1|https://example.invalid/40#issuecomment-2`.
   - `plugins/fleet/ui/e2e/unblock.spec.js:80`: expect the link `https://example.invalid/40#issuecomment-<n>`, with `<n>` read from that spec's run.

   `bash scripts/test.sh --changed` at this commit fails on exactly these two assertions and nothing else.
2. Run `bash scripts/test.sh --changed` from the worktree root, push, and open `[READY]: D0.1` against `development` with `Closes #365`.
3. D0.2 should note that `upsert` needs `login` on Gitea comment rows, and that `editComment` returns `{ ok, id, error }`.

## Plan check

Package issue still matches: no

Issue #365 is not updated yet. Two points diverge, and both are asked in BLOCKER.md:
- The stub's default login stays `coordinator`, not `fleet-bot` (D0.1-c).
- `unblock.test.sh` needs a one-line change outside the lane (D0.1-a).

`config.js` refusing `workers.<id>.login` and `hostLabel` (D0.1-b) is a gap in the epic, not in this package's code.
