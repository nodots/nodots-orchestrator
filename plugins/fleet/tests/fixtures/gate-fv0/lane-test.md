# BLOCKER: @ID@ — the lane test needs a runner the package does not name

**Bucket:** on a decision
**Kind:** human-decision
**Class:** lane-test
**Reference:** issue #@ISSUE@
**Owner:** coordinator
**Un-blocks when:** the coordinator picks a runner

## What was needed, and why
The PR is open. Its lane test can run under the unit runner or the browser runner; the package names neither.

## Alternatives searched
- Run both — doubles the lane-test time.

## The ask
@ASK@: Which runner does the lane test use? (a) run the unit runner (b) run the browser runner : recommend (b), the browser runner covers the page : decide-by the next @ID@ dispatch : cost-of-waiting the lane test stays red.
