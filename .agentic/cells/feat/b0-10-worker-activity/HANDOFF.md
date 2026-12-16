# HANDOFF: B0.10 (#408): worker activity

## Done

- `plugins/fleet/src/ui/routes/worker-detail.js`: `GET /api/fleets/:id/workers/:worker` adds
  - `activity`: `{ path, exists, truncated, skipped, events }`. The transcript is found as `<claudeDir>/projects/*/<sessionId>.jsonl` (`$CLAUDE_CONFIG_DIR`, else `$HOME/.claude`). If several projects hold one, the newest by mtime wins. It is read from its end through the existing `tail()` with no line limit, so at most 1 MiB. Events are `{ at, kind, text }` (plus `isError` on `tool_result`), the last 30, text cut at 400 characters. A non-UUID or missing `sessionId` gives `null`. No file gives `exists: false, events: null`.
  - `processes`: the descendants of `session.pid`, found breadth-first from one `ps -A -o pid=,ppid=,etime=,args=` call. At most 50 rows, `args` cut at 200 characters. `null` unless `session.alive`. A `ps` failure throws, so the route answers 500 rather than an empty list.
  - `worktree.diffStat`: the lines of `git diff --stat HEAD`. A failure goes in `worktree.errors`. The issue says "next to the existing `status`", so the field sits inside `worktree`; an external worker has `worktree: null`, so its diffStat is null.
- `plugins/fleet/ui/src/views/Workers.jsx`: an **Activity** section above the log tail shows the events as `HH:MM:SS (UTC) kind text` in monospace, all as text nodes. It also shows the running commands (`pid elapsed args`). The diff stat appears under the worktree status. The selected worker's detail is refetched every 15 s while its session is alive. A failed refetch shows an error Alert over the last detail.
- Fixture `plugins/fleet/tests/fixtures/ui/claude/projects/-fixture-worktrees-api-p1-2/00000000-0000-4000-8000-000000000012.jsonl`. `tests/ui-worker-detail.test.sh` and `ui/e2e/server.js` copy it to a temp `CLAUDE_CONFIG_DIR`.
- Tests: route (`ui-worker-detail.test.sh`, 51 checks), unit (`workers.test.jsx`, 3 new), E2E (`workers.spec.js`, 1 new). The route and unit tests were run red against the pre-change code first (13 and 3 failures). The E2E test was written after the view change. Its pre-change red was not run, because the session denied the temporary revert command.

## Next

- Coordinator: the epic edits listed under "Epic changes this package needs" in #408 (#399 scope and frozen-boundary exceptions, gap 9, B-D8; #401 seam).

## Plan check

Package issue still matches: yes
