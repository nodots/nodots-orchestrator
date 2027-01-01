# HANDOFF: A1.1 (#594), routes to merge a green PR and to rerun its failed checks

## Done
- `plugins/fleet/src/ui/routes/pr-actions.js`: `POST /api/fleets/:id/actions/merge` and `/rerun-checks`, body `{ issue, head }`, each through `runExclusive`.
  - Both read the packages fresh and refuse with 409 when the PR is not open or its head is not the body's `head`. A peer is a 403 before the body is read; a bad `issue` or `head` is a 400.
  - merge: refuses unless `pr.ready` and every check passed; refuses a live worker (a session record that is alive, `model.sessions`), `cell:awaiting-reviewer` / `cell:awaiting-lab`, and a base, read fresh with `tracker.viewPull`, that is not `launch.baseBranch(target)`. Runs `gh pr merge --merge --match-head-commit <head>`.
  - rerun-checks: parses the whole `gh run list` output (no 4096-character cut; `--limit 1000`); output that is not JSON is a 502. Reruns each failed run (`failure`, `timed_out`, `cancelled`, `startup_failure`).
  - A Gitea PR is a 409 naming the forge.
- `tests/stubs/gh.js`: `gh run list --commit` (from `runs.json`) and `gh run rerun` (logs `rerun <repo> <id>`).
- `tests/ui-pr-actions.test.sh`: 165 checks, covering the acceptance criteria. Fixtures are built inside the test, so `fixtures/ui-pr-actions/` is not used.
- `gate-u3-fleets.test.sh` and `gate-lv0-drop.test.sh`: the route count 12 becomes 14; the description strings say fourteen to match.

## Next
A1.2 changes the same two route counts after this.

## Notes
- "A worker is live on the branch" is read as a session record that is alive, not any session record: the fixture keeps closed ones.
- The peer 403 is counted by the two gate tests, which post a body with no `head`; the peer check therefore runs before body validation.

## Plan check

Package issue still matches: yes
