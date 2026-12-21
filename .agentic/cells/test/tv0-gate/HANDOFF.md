# HANDOFF: TV0 gate (#467)

## Done

- `plugins/fleet/tests/gate-tv0.test.sh`: assertions 1-5 of the issue, through
  `fleet cycle --apply` with the gh stub, `claude-stream.js` behind the relay and
  a private tmux socket. Every check is named for its assertion number.
- `plugins/fleet/tests/fixtures/tv0/epic.md`: the epic body: both marker pairs, the
  markers quoted inline, a Success-criteria checklist and a hand-written
  paragraph. The test puts the CR on the one CRLF line as it copies the
  fixture, so a git line-ending setting cannot strip it.
- `plugins/fleet/tests/fixtures/tv0/revert-proof.sh`: reverts each of T0.1-T0.5 on
  a scratch branch in a temp clone and runs the gate there. Run by hand; the
  suite does not run it.

## How the gate is arranged

- One fleet carries the whole story: T1.1's window is killed, T1.2 opens its PR
  and then the server is killed. `maxEscalations` is 0, so neither relaunches.
- The PR opens before any sync has seen T1.2's branch, so its label is still
  `cell:queued` when the cycle runs. A later PR would find `cell:active` already
  set by the branch rule, and the gate would miss a T0.3 revert.
- The body is compared byte for byte with the fixture carrying exactly the
  expected changes, built with string edits and not with `epic-body.js`.

## Evidence

- Gate alone on macOS: 68 checks. The first run failed only the CRLF check, fixed
  since; the control run of `revert-proof.sh` printed `--- 68 checks, 0 failed`.
- `revert-proof.sh`: failed checks with one package reverted: T0.1 13, T0.2 2,
  T0.3 2, T0.4 50 (of 73), T0.5 20.
- Not checked: whether the reverted runs left a process behind on this machine
  (the session refused `ps`). A passing run asserts that itself.
- The full suite is CI's run (Standards checks); see the VERIFIED stamp.

## Next

Wait for CI on the PR, then stamp VERIFIED against that run.

## Plan check

Package issue still matches: yes
