# BLOCKER: F0.6 — the sv0 standards gate is red on development (F0.5's `npm test` example), and the last match is pinned by a test outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** baseline
**Reference:** PR #503 standards run https://github.com/nodots/nodots-orchestrator/actions/runs/51470219029 ; origin/development 766e0ad (#502, F0.5)
**Owner:** coordinator
**Un-blocks when:** `plugins/fleet/fleet.config.example.json` and `plugins/fleet/tests/worker-permissions.test.sh:144` no longer name `npm test` on development or on this branch

## What was needed, and why

The `standards` check on PR #503 fails in
`plugins/agentic-work-packages/skills/agentic-work-packages/assets/tests/sv0-standards-gate.test.sh:148-154`.
That gate forbids `npm test` in `plugins` and `docs` outside tests. F0.5 (#502)
put the example rule `Bash(npm test:*)` into `plugins/fleet/CONFIG.md`,
`plugins/fleet/fleet.config.example.json` and `plugins/fleet/src/config.js`. Those lines are on
origin/development 766e0ad, and this branch changes none of them. F0.5's
`--changed` run did not select the gate. This PR touches the contract asset, so
the gate runs here and fails (2 checks of 86).

The CONFIG.md and config.js lines are inside this lane. This branch changes them
to `Bash(make check:*)`. The example file's rule is pinned by
`plugins/fleet/tests/worker-permissions.test.sh:144`
(`assert_eq "Bash(npm test:*)" ... "fleet.config.example.json carries a permissions block"`),
which is outside `allowedPaths`. With the example file changed, that test fails
(39 checks, 1 failed). With it unchanged, the gate still fails on
`fleet.config.example.json:7`.

## Alternatives searched

- Change only the in-lane files. Done; the gate still matches `fleet.config.example.json:7`.
- Change the example file too. `worker-permissions.test.sh:144` fails, and that file is outside the lane.
- Spell the rule so the gate's pattern misses it, such as `npm  test`. It still breaks the pinned value at :144, and it would only dodge the gate's intent.
- Stamp anyway. The `standards` check on the head is red, and §6 requires every check other than the stamp to pass.

## The ask

F0.6-b: how is the baseline red cleared? (a) the coordinator fixes it on
development: the example rule becomes `Bash(make check:*)`, and so does
`worker-permissions.test.sh:144`; this branch then merges development. (b) Widen
this lane to `plugins/fleet/tests/worker-permissions.test.sh`, and this branch
makes both changes. : (a), since it is a red already on the base branch, and
every PR that selects the gate fails on it until development is fixed :
decide-by the next coordinator cycle : cost-of-waiting F0.6 (PR #503) cannot be
stamped or merged, and every package that depends on it waits.
