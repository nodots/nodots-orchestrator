# HANDOFF: T0.5 (#465): the cycle keeps the epic body current

## Done

- `plugins/fleet/src/tracker.js`: `editIssueBody(repo, n, body)` (`gh issue edit <n> --repo <r> --body-file -`, body on stdin), routed to Gitea like the other repo methods. The header lists the write and the T-D1 limit.
- `plugins/fleet/src/forge/gitea.js`: `editIssueBody`, `PATCH /repos/<r>/issues/<n>` with `{ body }`.
- `plugins/fleet/src/cycle.js`:
  - `epicQueue(state, r)` queues the progress lines in `state.epicPending`: resumes not yet queued (`state.epicResumesQueued` counts them), then the cycle's movement line (`report.summarize`) or latch line. The queue is saved in the one `store.save` of a full `--apply` cycle.
  - `epicStage(...)` runs after that save and before `notices(true)`. It applies `epic-body.js` to the epic body read at the top of the cycle (the closed check), makes no call when nothing changed, re-reads and compares before the edit (`epic-body-raced` on a mismatch), and refuses a body over 65,536 characters. A failed read, render or edit raises `epic-edit-failed` with a detail naming which. Pending lines leave the state only once they are in the region: after a successful edit, or when the region already holds them, and never when the progress region is missing or invalid.
  - `r.epic = { changes, notes, edited }` reaches the JSON, the cycle file and the comment.
  - An exhaustion cycle with `epic-edit-failed` becomes an alarm (T-D4). The latch exit is judged on the outcome before the epic stage, so the exit code is unchanged.
  - Dry run: reads, renders, edits nothing, and never writes `state.epicPending`.
- `plugins/fleet/src/report.js`: `render` prints `epic: check #<n>`, `epic: progress +<k>`, `epic: progress capped, …`, `epic: settings changed` and `epic: <note>`.
- `plugins/fleet/ui/src/alarm-codes.js`: `epic-edit-failed`.
- Stubs: `gh.js` handles `issue edit --body-file -` (`bodies.json`, logs `edit-body <n>`), and adds `views.json` (epic view count), `race.json` (a body change after view k) and `fail.json` (`{"edit-body": true}`). `gitea-server.js` handles PATCH of an issue body.
- Tests: `tests/epic-sync.test.sh` (new, fixture `tests/fixtures/epic-sync/epic.md`) covers every acceptance criterion through `fleet cycle --apply` with the gh stub. `tests/gitea.test.sh` B1 and D cover the PATCH.
- Failing test first: commit `T0.5: epic-sync.test.sh … before the change` ran under `bash scripts/test.sh` before the src change. Result: `FAIL plugins/fleet/tests/epic-sync.test.sh --- 53 checks, 40 failed`.

## Next

- T0.6 documents the body-edit rule, the markers and `epic-edit-failed` (SKILL.md, README, references).
- Every cycle on an epic without the markers carries the notes `epic-region-missing:progress` and `epic-region-missing:settings` (T-D7). This is intended.

## For a cold session

- Only `bash scripts/test.sh` from the worktree root is permitted in a worker session. Running a single `tests/*.test.sh` directly was refused.
- First cycle with the feature: an existing `state.resumes` with no `epicResumesQueued` queues every past resume once.

## Plan check

Package issue still matches: yes
