# BLOCKER: F0.6 — the REWORK on PR #503 needs `plugins/fleet/tests/worker-permissions.test.sh:144` changed, and that file is outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** PR #503 REWORK by nodots @ 9c51555; origin/development 766e0ad (#502, F0.5)
**Owner:** coordinator
**Un-blocks when:** `plugins/fleet/tests/worker-permissions.test.sh` is in this branch's `allowedPaths`, or development no longer names `npm test` in `fleet.config.example.json` and `worker-permissions.test.sh:144`

## What was needed, and why

The REWORK asks to replace the example rule `Bash(npm test:*)` with one that
names no build tool (for example `Bash(gh pr view:*)`) in `CONFIG.md`,
`fleet.config.example.json` and `src/config.js`, and to "keep tests that assert
the old text consistent". It says all three files are in the lane. They are;
the test that asserts the old text is not:

- `plugins/fleet/tests/worker-permissions.test.sh:144`:
  `assert_eq "Bash(npm test:*)" "$(load "$FLEET_DIR/fleet.config.example.json" 'c.targets[0].permissions.allow.slice(-1)[0]')"`

Done in the lane (this commit): `CONFIG.md` (4 places) and `src/config.js:138`
now say `Bash(gh pr view:*)`. Local runs: config 39/0, config-layers 59/0,
worker-permissions 39/0, sv0 gate 86 checks / 2 failed, both on
`plugins/fleet/fleet.config.example.json:7` only.

`fleet.config.example.json` is left as on development: changing it alone turns
`worker-permissions.test.sh` red (1 of 39) instead.

## Alternatives searched

- Change the example file only. `worker-permissions.test.sh:144` fails; that file is outside `allowedPaths`, and the lane hook denies the edit.
- Leave the example file. The sv0 gate still matches it; `standards` stays red.
- Write the rule as `"Bash(npm\u0020test:*)"` in the JSON, so it parses to the pinned value and the grep misses it. It dodges the gate's intent; rejected.
- Edit the test through a shell redirect. §1 of the worker contract forbids routing around the lane.

## The ask

F0.6-c: (a) widen this lane to `plugins/fleet/tests/worker-permissions.test.sh`;
the worker changes `fleet.config.example.json:7` and `:144` to
`Bash(gh pr view:*)`, then pushes and stamps. (b) the coordinator makes those two
one-line changes on development; this branch merges development. :
(a), since the REWORK already asks this branch to make the change, and it is
two lines : decide-by the next coordinator cycle : cost-of-waiting PR #503
cannot be stamped or merged; every package that depends on F0.6 waits.
