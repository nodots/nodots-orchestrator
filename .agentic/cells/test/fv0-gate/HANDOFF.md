# HANDOFF: FV0 — gate for program F, phase 0 (#495)

## Done

- `plugins/fleet/tests/gate-fv0.test.sh`: one end-to-end suite through
  `fleet cycle --apply`, 98 named checks, one per acceptance criterion part
  (prefixes L, A, U, P, N). Four fixture fleets, built at test time under a
  temp dir: a tmux fleet (L, A, U), a detached fleet (A detached), a tmux fleet
  under the policy (P, N scope and cap), and three configs that must fail (N).
- `plugins/fleet/tests/fixtures/gate-fv0/`:
  - `worker.js`: the gate's own CLAUDE_BIN. Per package and attempt
    (`GATE_FV0_PLAN`) it opens a PR, pushes a BLOCKER.md from a template, emits
    a result with `permission_denials`, and exits or lingers (SIGTERM → 143).
    Speaks stream-json under the relay and `-p`/json detached. Registers its pid
    in `FLEET_TEST_PIDDIR` and exits when its parent goes, as the shared stubs do.
  - `gh-wrap.sh`: runs `tests/stubs/gh.js` after moving each open PR's
    `headRefOid` to its branch's head on the remote (what GitHub does on a
    push), so the policy's unpark push and REWORK line up with no test poking.
  - `lane-test.md`, `scope.md`, `allow-rule.md`: BLOCKER.md templates
    (`@ASK@` is `<id>-q<attempt>`, so each attempt's ask is a new decision).
  - `user.json`: the user layer (`FLEET_USER_CONFIG`).
- The shared stubs, `lib.sh` and all of `src/` are unchanged.

## Results

`bash plugins/fleet/tests/gate-fv0.test.sh` → `--- 98 checks, 0 failed`.
No defect found in the F0 packages; no BLOCKER.md.

## Notes for the reviewer

- "fleet doctor names the layer of each": doctor shows config layers only. The
  package override comes from SCOPE.json `execution.env`, not a config layer,
  so the gate checks doctor names the user and target variables (and the target
  layer of the variable the package overrides) and checks the override in the
  worker's environment and prompt.
- "within two cycles": the cycle after the relay ends the worker reaps it
  parked; the next one decides, unparks, posts REWORK and re-dispatches. The
  check sums F3.1's launches over those two cycles.
- The REWORK comment carries the forge login fleet runs as
  (`REWORK: coordinator @ <sha>`), not "policy recommended"; the epic record
  says "policy recommended".
- No code changes, so "the failing test came first" has nothing to precede;
  the first run had one red, a wrong expectation in the gate (REWORK author),
  fixed in the test.

## Open: one intermittent red in CI

CI run 51493395958 (head 656c583) failed the gate 14 of 102: in the policy
fleet's first cycle, F3.1 and F3.2 launched and F3.3 did not, and every F3.3
check after that followed from it. The report was not kept, so its alarms are
unknown. It did not repeat in three local runs (one with CI set) or in CI run
51495289921 (head d0ae5ad, 98 checks, 0 failed). Since d0ae5ad the gate prints
each cycle's alarms as a `note`, so a repeat names its cause in the CI log. The
suspect, not proven, is a race in the shared clone between fleet's
launch-time git work for the third package and the first two workers'
immediate pushes. If it repeats, read the note and file it against the launch
stage. Do not loosen the check.

## Next

CI runs the fleet suite (non-.md files under `plugins/fleet/` select it). Stamp
VERIFIED against the CI run at the PR head.

## Plan check

Package issue still matches: yes
