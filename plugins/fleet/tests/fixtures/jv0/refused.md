# BLOCKER: @ID@ — a command the package needs was refused

**Bucket:** blocked on a missing capability
**Kind:** human-decision
**Class:** allow-rule
**Reference:** the package issue
**Owner:** coordinator
**Un-blocks when:** the refused command is allowed, or the check is run another way

## What was needed, and why
The run's permission rules refused `docker compose up`, which the package's integration check starts its services with.

## Alternatives searched
- Start the services by hand — the check starts them itself.

## The ask
@ID@-a: How does the integration check get its services? (a) allow docker compose for this package (b) run the check against the shared services : recommend (a), the check names its own services : decide-by the next @ID@ dispatch : cost-of-waiting the integration check does not run.
