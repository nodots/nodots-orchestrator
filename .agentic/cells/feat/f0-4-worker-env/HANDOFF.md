# HANDOFF: F0.4 — worker environment from fleet config

Stopped on BLOCKER.md (same directory): the known-target-key pin in
`plugins/fleet/tests/worker-permissions.test.sh:141` is outside the lane.
Everything else is implemented and committed. No PR is open.

## Done

- `src/scope.js` `envProblems(env, at)`: the shared validation. Name matches
  `[A-Z_][A-Z0-9_]*`; `FLEET_*`, `CLAUDECODE` and credential-like names
  (`TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|PRIVATE_?KEY`, any case)
  are refused; a value is a string with no newline or NUL. `validate()` reports
  `execution.env.<NAME>` problems.
- `src/config.js`: `env` in `KNOWN_KEYS.target`; `targets[i].env` validated
  with `envProblems` (first problem fails, naming `targets[i].env.<NAME>`),
  kept on the validated target only when present. `DEFAULT_WORKER_ENV`
  (`NODE_OPTIONS=--max-old-space-size=6144`) exported.
- `src/launch.js`: `configEnv(target, sc)` merges target then package env, adds
  the shipped default only when neither the inherited environment nor config
  names it, and treats `""` as removal. `workerEnv` applies it after the
  `process.env` copy and before the `FLEET_*` ids; the ntfy token is deleted
  after config is applied, so config cannot put it back. `launch()` passes
  `{ ...req, target }` to `workerEnv` and `spawnInTmux` (whose body is
  unchanged). `buildPrompt` adds `Set in your environment: ...; run commands
  without prefixing them.` only for variables the target or package sets; the
  shipped default alone adds no line, which keeps the byte-for-byte prompt in
  `tests/verify-config.test.sh:119-136` unchanged.
- `src/claim.js` `start()`: `workerEnv` now gets `sc`, `target` and `cfg`, so
  the ntfy token no longer reaches claim workers (headless and interactive).
- Docs: `plugins/fleet/CONFIG.md` (key, order, shipped default, refusals),
  `references/scope-contract.md` (`execution.env`),
  `fleet.config.example.json` (an `env` block).
- Tests: `plugins/fleet/tests/worker-env.test.sh` (35 checks) with the stub
  `tests/fixtures/worker-env/claude-env.sh`, which dumps its environment.
  It failed 31 of 36 against the pre-change tree.

## Run

- `bash plugins/fleet/tests/worker-env.test.sh` — 35 checks, 0 failed
- config 39/0, scope 30/0, claim 112/0, launch-tmux 55/0, standards-launch
  77/0, integration-branch 71/0, verify-config 35/0, approval-config 16/0
- worker-permissions — 39 checks, 1 failed: "the known target keys are
  pinned" (the blocker)

`bash scripts/test.sh --changed` has not been run; CI runs it on the PR.

## Next

1. Clear the blocker: add `env` to the pin at
   `plugins/fleet/tests/worker-permissions.test.sh:141`.
2. Remove BLOCKER.md, open the PR against `development` titled
   `[READY]: F0.4 ...` with `Closes #491`, wait for CI at the head, and stamp
   `VERIFIED:` against the CI run.

## Plan check

Package issue still matches: yes
