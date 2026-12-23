# HANDOFF: F0.2 — a worker that parks after opening its PR is reaped as parked

## Done

- `plugins/fleet/src/reap.js` `classify`: an open PR (`state` `OPEN`, draft or
  not) together with a `BLOCKER.md` of a known `Kind` is `parked`. The detail
  starts `PR #<n> <state>; BLOCKER.md kind=…`, and the PR is the `artifact`. A
  merged or closed PR stays outcome `pr` whatever the blocker. An open PR with a
  blocker of no known `Kind` stays `pr`. The blocker is still read only from the
  worktree (`blockerFor`); sync's `blockerOnBranch` is not used by classify.
  The parked path (`reap`, status `parked`) and `src/unblock.js` are unchanged.
- `plugins/fleet/tests/parked-after-pr.test.sh` (new, written first and red on
  the old tree: T2.1 was reaped `pr`): end to end through `fleet launch` and
  `fleet cycle --apply` with the gh and claude stubs and a real bare remote.
  - A: open PR + known-Kind BLOCKER.md → reaped `parked`, PR in detail and artifact.
  - B: `fleet unblock list` shows `ask:T2.1-a`; `fleet unblock apply --item
    ask:T2.1-a --option b --apply` records, removes BLOCKER.md, pushes, and posts
    `REWORK: coordinator @ <sha>`; the next cycle closes the session as `pr`
    and re-dispatches T2.1 at attempt 2, the prompt naming PR #200.
  - C: merged PR + known-Kind BLOCKER.md → `pr`. D: open PR + unknown Kind → `pr`.
- `plugins/fleet/tests/fixtures/parked-after-pr/BLOCKER.md`: the blocker the
  test commits (one ask, two parsed options, a recommendation).
- `plugins/fleet/tests/reap.test.sh`: six classify rows for the new rule.

## Notes for a cold session

- `fleet launch` runs a cycle, and that cycle reaps earlier sessions, so the
  test launches one package at a time and commits each BLOCKER.md before the
  next launch. Launching all three in one cycle raced on the shared clone's
  fetch (`launch-fetch` alarm).
- The gh stub does not move a PR's `headRefOid` on push; the test sets it after
  each push, as GitHub would.

## Next

Nothing in this package. CI on the PR is the evidence; the VERIFIED stamp goes
on the PR against the CI run.

## Plan check

Package issue still matches: yes
