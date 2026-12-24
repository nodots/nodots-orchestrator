# BLOCKER: @ID@ — the package needs a file outside its lane

**Bucket:** on a decision
**Kind:** human-decision
**Class:** scope
**Reference:** issue #@ISSUE@
**Owner:** coordinator
**Un-blocks when:** the coordinator widens the lane or splits the package

## What was needed, and why
The change needs config/limits.json, which allowedPaths does not name.

## Alternatives searched
- Hard-code the limit in the lane — duplicates the config value.

## The ask
@ASK@: How does @ID@ reach config/limits.json? (a) widen the lane to config/limits.json (b) split the config change into its own package : recommend (a), the change is one line : decide-by the next @ID@ dispatch : cost-of-waiting @ID@ stays parked.
