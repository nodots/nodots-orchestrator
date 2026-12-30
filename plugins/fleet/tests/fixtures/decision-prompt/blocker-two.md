# BLOCKER: @ID@ — the lane test needs a runner and a fixture the package does not name

**Bucket:** on a decision
**Kind:** human-decision
**Class:** lane-test
**Reference:** the package issue
**Owner:** coordinator
**Un-blocks when:** the coordinator picks a runner and a fixture

## What was needed, and why
The lane test can run under the unit runner or the browser runner, on the small fixture or the full one; the package names none of them.

## Alternatives searched
- Run every combination — four times the lane-test time.

## The ask
@ID@-a: Which runner does the lane test use? (a) run the unit runner (b) run the browser runner : recommend (b), the browser runner covers the page : decide-by the next @ID@ dispatch : cost-of-waiting the lane test stays red.

@ID@-b: Which fixture does the lane test load? (a) load the small fixture (b) load the full fixture : recommend (a), the small fixture is enough for the page : decide-by the next @ID@ dispatch : cost-of-waiting the lane test stays red.
