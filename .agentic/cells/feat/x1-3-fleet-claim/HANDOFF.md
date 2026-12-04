# HANDOFF: X1.3 — fleet claim <issue> <worker>

## Done

- `plugins/fleet/src/launch.js`: the checks `launch()` ran before `prepareWorktree`
  (scope-base-mismatch, trust, identity, CI gate, integration branch, branch
  standards, isolation, instructions leak) moved, in the same order and with the
  same messages, into exported `preflight(cfg, target, issue, sc, { tracker, id })
  -> { ok, standards, ciRecord, identity } | { ok:false, stage, error }`.
  `launch()` calls it; nothing else in launch.js changed. `identity` is returned
  as well because the identity read sits between trust and CI, and keeping it
  there keeps the refusal order unchanged.
- `plugins/fleet/src/claim.js`: `claim(cfg, { issue, worker, dryRun, interactive }, { tracker })`.
  Refusals (source `claim`, printed `claim-<stage>`): worker unknown / not
  external, issue unreadable / not open / not agent-ready / not `worker:<w>`,
  foreign `agent-ready` or `worker:<w>` (X0.3 `provenance.foreign`; an unreadable
  timeline is refused, fail closed), `scope.describe` problems, target unknown,
  branch on origin, worktree path exists. Then `preflight` (its refusals print
  `launch-<stage>`, as the cycle's alarms do). Reuses `targetFor`, `baseRef`,
  `laneScope`, `prepareWorktree`, `buildPrompt`, `buildArgs`, `workerEnv` from
  launch.js. Headless: detached `claude -p`, log and exit file under
  `<stateDir>/claims/<slug>-<ts>.{log,exit}`. `--interactive`: `claude "<prompt>"`
  with inherited stdio; fleet exits with its status. No session record is kept.
- `plugins/fleet/bin/fleet.js`: `claim [--dry-run] [--interactive] <issue> <worker>`
  in the header/usage; 64 on bad arguments, 1 on a refusal.
- `plugins/fleet/tests/claim.test.sh` (written first, committed failing): every
  refusal, the standards-missing preflight refusal, a dry run that writes
  nothing, a real claim against a fixture origin (pushed `<ID>: scope`, stub
  claude env incl. `FLEET_WORKER_ID=c`, `CLAUDECODE` unset), a reclaim, and an
  interactive claim. `tests/stubs/gh.js` already served `issue view` and the
  timeline; unchanged.

## Known limits

- A claim does not re-read the standards manifest from the new worktree as
  `launch()` does (`readWorktreeStandards` is not exported, and launch.js is in
  lane for the preflight extraction only). The prompt uses the manifest
  preflight read on the base ref, which the worktree was cut from.
- `fleet claim --resume` is named in the branch-held message; it is not part of
  this package.

## Next

- Coordinator review and merge of the `[READY]: X1.3` PR.

## Plan check

Package issue still matches: yes
