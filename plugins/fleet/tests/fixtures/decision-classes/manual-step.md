# BLOCKER: N3.4 — the lane test needs a path outside the lane

**Bucket:** on a missing capability
**Kind:** human-decision
**Class:** lane-test
**Reference:** issue #4
**Owner:** coordinator
**Un-blocks when:** the lane is re-cut with tests/e2e/**

## What was needed, and why
The lane test lives in tests/e2e/, outside allowedPaths.

## Alternatives searched
- Put the test under src/ — the runner does not read it there.

## The ask
N3.4-a: How does the lane test get written? (a) widen allowedPaths with tests/e2e/** (b) skip the lane test : (a) : decide-by the next N3.4 dispatch : cost-of-waiting the package cannot reach [READY].
