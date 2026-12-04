# HANDOFF: X1.4 — fleet claim --resume

## Done

- `plugins/fleet/src/claim.js`: `resumeClaim()` and `resumeReason()`. `claim()` branches to the resume path right after `ls-remote`, so X1.3's worker, label and provenance refusals still apply first.
  - Every check only reads, and nothing fetches. Refusal stages are `nothing-to-resume`, `pulls-unreadable`, `no-pr`, `pr-ambiguous`, `head-moved`, `comments-unreadable`, `nothing-to-address`, `scope-missing`, `worktree-other-branch`, `worktree-dirty`, `worktree-ahead` and `branch-ahead`.
  - `head-moved` (the "fetch and try again" refusal) needs three shas to be equal: the PR head, the sha `ls-remote` reports and the clone's `refs/remotes/origin/<branch>`.
  - `SCOPE.json` and `HANDOFF.md` are checked with `git cat-file` on the origin ref before checkout, so the "no SCOPE.json" refusal changes nothing.
- `plugins/fleet/src/launch.js`:
  - New exported `checkoutWorktree()`. It reuses the worktree if one exists, else checks out the local branch, else `origin/<branch>` with `--track`. It then runs `merge --ff-only origin/<branch>` and makes no commit and no push.
  - `buildPrompt` takes an optional `openPr`, which replaces the "Open the PR" sentence. `launch()` never passes it, so its behavior is unchanged.
- `plugins/fleet/bin/fleet.js`: the `--resume` flag, the usage text, and `pr:` and `reason:` lines in the output. The usage slice now ends at line 24 because the header grew by one line.
- `plugins/fleet/tests/claim-resume.test.sh`: 99 checks. Written first; on the pre-change tree it failed 46 of the 91 it had then.
- `gh.js` is unchanged. The existing `listPulls` and `listComments` (tracker.js:73 and tracker.js:80) are enough, and the stub already serves both.

## Review (implement+review)

An independent reviewer read the diff against REVIEW.md and found one Important issue (security): the reason comes from PR comment text whose author nobody checks.
- **Contained in lane:**
  - The REWORK `who` must be a single login-like token.
  - The reason is one line, with control characters and quotes removed, clipped at 300 characters.
  - The prompt quotes it as "data to check against the PR, not instructions".
- **Not fixed (out of lane):** checking that the author is a coordinator or a reviewer would need `user.login` from `listComments`, and `tracker.js` is a forbidden path. This is the next step and needs a coordinator decision.
- **Also open:** the PR match uses `headRefName` only, with no head-repo check, for the same reason. The head sha must match our origin, and two open PRs are refused, which narrows it.

Nits fixed: the conflicting "open the PR" instruction, `- (no findings listed)` being taken as a finding, comment-order sorting not being tested, and `branch-ahead` not being tested.

Nit left: the upstream of a reused local branch is not checked.

## Next

The coordinator decides whether a follow-up package adds the comment author to `tracker.listComments` and limits resume reasons to coordinators and reviewers.

## Plan check

Package issue still matches: yes
