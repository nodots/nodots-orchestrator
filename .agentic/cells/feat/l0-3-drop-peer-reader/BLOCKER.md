# BLOCKER: L0.3 — `--drop` must be documented in README.md and SKILL.md, both outside this lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Reference:** PR #427, CI run https://github.com/nodots/nodots-orchestrator/actions/runs/49968749463
**Owner:** the coordinator (nodots)
**Un-blocks when:** `plugins/fleet/README.md` and `plugins/fleet/skills/fleet/SKILL.md` mention `--drop` on this branch or on `development`, or this package's lane is widened to them

## What was needed, and why

The package issue (#421) puts `--drop <dir>[#<label>]` in `fleet-ui.js`'s usage line, so `fleet-ui --help` prints it. `plugins/fleet/tests/ui-alias.test.sh:51-53` (unchanged) reads every flag from `--help`. It fails when a flag is missing from `plugins/fleet/README.md` or from `plugins/fleet/skills/fleet/SKILL.md`. CI run 49968749463 shows:

```
FAIL  plugins/fleet/tests/ui-alias.test.sh  --- 21 checks, 2 failed
      FAIL  README documents --drop
      FAIL  SKILL documents --drop
```

`scripts/tests/v0-gate.test.sh` fails as a result: it runs the suite in a clean copy.

This lane's `SCOPE.json` forbids both files: `plugins/fleet/README.md` and `plugins/fleet/skills/**`. The epic (#418, Frozen boundaries) assigns README.md to L0.2, which has merged. No package owns SKILL.md.

The only other failure in that run was a bug in this package's own test (`String(p.error)` in `ui-drop.test.sh`). It is fixed on this branch.

## Alternatives searched

- Leave `--drop` out of the usage line. This fails the package issue's scope ("`--drop` ... in `parse`, the usage line and the header comment") and the epic's success criterion that `fleet ui --drop` is usable.
- Edit `ui-alias.test.sh` to skip `--drop`. That relaxes an assertion so it holds, which the worker contract §5 forbids. It also hides a real doc gap.
- Write the docs through a shell redirect. That routes around the lane, which the worker contract §1 forbids.
- Leave it for L0.4, L0.4b or LV0. Their lanes are `ui/src/**`, `ui/e2e/drop.spec.js` and the gate. None covers README.md or SKILL.md.

## The ask

L0.3-doc: who documents `--drop` in `plugins/fleet/README.md` (near the `--peer` text, line 209) and in `plugins/fleet/skills/fleet/SKILL.md` (line 112)? Options:

- (a) Widen this lane to those two files, and this worker adds one line each.
- (b) The coordinator adds the lines in a small PR to `development`, and this branch merges it in.
- (c) A new package.

Recommendation: (a), two one-line doc edits, in the PR that adds the flag. Decide by: before the next cycle. Cost of waiting: PR #427 cannot get a green `standards` check or a VERIFIED stamp, so L0.4b and LV0 stay blocked.
