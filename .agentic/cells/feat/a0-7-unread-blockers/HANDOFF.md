# HANDOFF: A0.7 — a read that names a BLOCKER.md fleet does not recognize

Package issue: #591. Branch `feat/a0-7-unread-blockers`.

## Done

- `plugins/fleet/src/ui/routes/blockers.js`: `GET /api/fleets/:id/blockers` ->
  `{ blockers: [{ issue, package, path, recognized, text }] }`.
  - The file is the one reap reads: the first of `reap.blockerCandidates(session)`
    that exists (`src/reap.js:35`), and `recognized` is `reap.blockerFor(session).known`
    (`src/reap.js:42`), so the rule is reap's own code, not a copy.
  - `text` is the first 4000 characters (not bytes) when `recognized` is false, else null.
  - Paths come from `state.json` through `Store.load()`; the request gives the fleet id only.
  - A session with no worktree, a worktree that is gone, or one with no `BLOCKER.md`: no entry.
  - A peer or a drop fleet is a 404 from `peers.guardRoutes` (`src/ui/peers.js:304`),
    before the handler runs; the route is in neither `PEER_READS` nor `DROP_READS`.
- `plugins/fleet/tests/ui-blockers.test.sh` (40 checks) and `tests/fixtures/ui-blockers/*.md`.
  The test was committed first and failed on the pre-change tree (26 of 40).

## One decision a reader should know

A `BLOCKER.md` that resolves outside the session's worktree (a symlinked file, or a
symlinked cell directory), or that is not a regular file, is not read. Its entry
names the session record's path with `recognized: null` and `text: null`. Reap does
follow such a link, so this read cannot say what reap decides for it without reading
the target; it says the file is there and nothing more. The issue asks only that the
symlink is not read; a consumer that filters on `recognized === false` does not see
these, one that filters on `!recognized` does.

## Next

- Nothing in this package. A view that shows these entries is another package's.
- How the cycle treats an unrecognized `BLOCKER.md` is unchanged (out of scope here).

## To resume cold

- `bash plugins/fleet/tests/ui-blockers.test.sh` runs the route's test alone.
- `bash scripts/test.sh --changed` from the worktree root is the check.

## Plan check

Package issue still matches: yes
