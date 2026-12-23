# BLOCKER: F0.4 — adding `env` to the known target keys breaks a pin outside the lane

**Bucket:** on a decision
**Kind:** human-decision
**Reference:** #491 (F0.4), `plugins/fleet/tests/worker-permissions.test.sh:141`
**Owner:** the coordinator
**Un-blocks when:** the package issue's SCOPE.json lists `plugins/fleet/tests/worker-permissions.test.sh` in `allowedPaths`, or the coordinator makes the one-line change on this branch

## What was needed, and why

The issue asks for two things that cannot both hold inside the lane:

- "Add `env` to the known target keys from F0.1" (`KNOWN_KEYS.target`, `plugins/fleet/src/config.js:95`). Without it `rejectUnknown` (`config.js:101`) refuses `targets[i].env` as "not a fleet config key".
- "Existing ... `worker-permissions` suites pass unchanged."

`plugins/fleet/tests/worker-permissions.test.sh:141` pins the target key set
exactly:

```
assert_eq "autoMerge,ci,defaultBranch,forge,integrationBranch,localPath,permissions,repo,standards,verify" ...
  "the known target keys are pinned"
```

With `env` added it prints `autoMerge,ci,defaultBranch,env,forge,...` and that
one check fails (`--- 39 checks, 1 failed`). The file is outside
`allowedPaths`, so this worker cannot update the pin.

All the other work is done and committed on this branch (see HANDOFF.md).

## Alternatives searched

- Accept `env` without listing it in `KNOWN_KEYS.target` (a separate set passed to `rejectUnknown`) — contradicts the issue ("add `env` to the known target keys") and the comment at `config.js:81-85`, which says the set is every key fleet reads. It hides the key from the pin instead of pinning it.
- Leave the pin red — fails the acceptance criterion and `bash scripts/test.sh`.
- Edit the pin through a shell write — routes around the lane; the contract forbids it.

## The ask

F0.4-1: Widen the lane to `plugins/fleet/tests/worker-permissions.test.sh` so line 141 gains `env` (`autoMerge,ci,defaultBranch,env,forge,integrationBranch,localPath,permissions,repo,standards,verify`), or make that one-line change yourself on `feat/f0-4-worker-env`; or decide `env` stays out of `KNOWN_KEYS.target` : recommend widening the lane, since the pin exists to change with the key set : decide-by the next cycle : cost-of-waiting F0.4 cannot open its `[READY]` PR, and workers keep parking for `NODE_OPTIONS`
