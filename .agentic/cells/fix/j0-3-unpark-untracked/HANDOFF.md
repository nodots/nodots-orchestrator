# HANDOFF: J0.3 — `fleet unblock`: unpark works when BLOCKER.md is untracked (#548, closes #526)

## Done

- `plugins/fleet/src/unblock.js`
  - `blockerState(gitBin, file)`: `absent` (no file), `tracked` (`git ls-files --error-unmatch` exits 0), `untracked` (exits 1); any other exit throws EREAD.
  - `runStep`, kind `unpark`: the branch check stays first. Then tracked: unchanged (`git rm`, commit that path alone, plain push). Untracked: the file is deleted, no commit, no push, `{ ok: true, untracked: true }`, `ctx.pushed` stays null. Absent: `{ ok: true, absent: true }`.
  - Kind `rework`: when `ctx.pushed` is null, `git fetch origin <branch>` then `git rev-parse origin/<branch>` in the session's worktree names the head; either failing fails the step with `no pushed head to name: <command>: <reason>`.
  - `plan()`: the unpark detail is `git rm <path>, commit it alone, plain push` (tracked, byte-identical), `delete <path> (untracked): no commit, no push`, or `nothing to remove: <path> is absent`.
- `plugins/fleet/tests/unblock-untracked.test.sh` (new, 37 checks), written first: 16 checks failed on the unchanged code, with the #526 error (`git rm …: fatal: pathspec … did not match any files`).
- `plugins/fleet/tests/unblock.test.sh` is unchanged and passes (131 checks).

## One thing to know

`plan()` has no session: its callers pass an item, and `cycle.js:299` builds one with `blocker: { path }` only. So `plan()` asks git in the directory of `item.blocker.path`, which is inside the session's worktree (`reap.js:35` `blockerCandidates`). `runStep` asks the same way. The result is the one the issue names; `list()` and the item shape are untouched.

## Next

- J0.6 and J0.7 change `src/unblock.js` after this package.
- Not covered here: a BLOCKER.md that is staged and never committed is `tracked` to `git ls-files`, and `git rm` refuses it as before. The issue does not name that case.

## Plan check

Package issue still matches: yes
