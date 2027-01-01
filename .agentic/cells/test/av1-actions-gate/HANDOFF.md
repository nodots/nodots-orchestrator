# HANDOFF: AV1 gate

## Done
- `plugins/fleet/tests/fixtures/av1/setup.sh`: one fleet, one item of each kind (latched, decide, ci-red, merge, stalled); PR #120's head has 60 workflow runs.
- `plugins/fleet/tests/gate-av1.test.sh`: server half, 224 checks, 0 failed. Refusals (red head, moved head, fork PR, peer, marker in note, no or wrong token, foreign Origin) each leave no stub write; rerun on 60 runs; Send back then two real cycles leave V1.2 closed with outcome pr and nothing vanished; no route adds an allow rule.
- `plugins/fleet/ui/e2e/gate-av1.spec.js`: clears all five items from Now (resume in the wizard, answer, Merge, Rerun then Send back, Run cycle) and ends at `Nothing needs you`.
- `bash scripts/test.sh --changed` in the worktree: gate-av1 test and spec pass, gate-av0 spec still passes. One red, `gate-fv0.test.sh` (git ref-lock race on `refs/remotes/origin`, a file this package does not touch): classed infrastructure, re-run once alone, passed 98/98.

- CI red on the first push, `ui: e2e` (deterministic, no re-run): the Decide step asserted one epic comment, but the latch's own record is a second one; and Run cycle left V2.1 stalled because the cycle adopts a `cell:active` package only with a worktree on its branch, and `wipCap` 4 left one slot. Fixed in the spec and the fixture (V2.1 worktree, `wipCap` 10); the worktree run of `bash scripts/test.sh --changed` was run again, and its only red was a typo in the test I had just edited (fixed, test re-run 224/224).

## Next
- Wait for CI at the head (`gh pr checks`). No VERIFIED stamp: CI runs the checks.

## Plan check

Package issue still matches: yes
