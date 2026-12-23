# HANDOFF: F0.4 — worker environment from fleet config

Implemented, tested and committed; the PR into `development` is opened with
this commit. What remains is CI at the head and the `VERIFIED:` stamp.

## Done

- `src/scope.js` `envProblems(env, at)`: the shared validation. Name matches
  `[A-Z_][A-Z0-9_]*`; `FLEET_*`, `CLAUDECODE` and credential-like names
  (`TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|PRIVATE_?KEY`, any case)
  are refused; a value is a string with no newline or NUL. `validate()` reports
  `execution.env.<NAME>` problems.
- `src/config.js`: `env` in `KNOWN_KEYS.target` (`:102`); `targets[i].env`
  validated with `envProblems`, naming `targets[i].env.<NAME>`.
  `DEFAULT_WORKER_ENV` (`NODE_OPTIONS=--max-old-space-size=6144`) exported.
- `src/launch.js`: `configEnv(target, sc)` merges target then package env, adds
  the shipped default only when neither the inherited environment nor config
  names it, and treats `""` as removal. `workerEnv` applies it after the
  `process.env` copy and before the `FLEET_*` ids; the ntfy token is deleted
  after config is applied. `buildPrompt` adds `Set in your environment: ...;
  run commands without prefixing them.` only for variables the target or
  package sets.
- `src/claim.js` `start()`: `workerEnv` gets `sc`, `target` and `cfg`, so the
  ntfy token no longer reaches claim workers.
- Docs: `CONFIG.md`, `references/scope-contract.md`,
  `fleet.config.example.json`.
- Tests: `tests/worker-env.test.sh` (35 checks) with the stub
  `tests/fixtures/worker-env/claude-env.sh`; it failed 31 of 36 against the
  pre-change tree. `tests/worker-permissions.test.sh:141`: the pinned target
  keys now include `env` (the F0.4-1 decision; lane re-cut to allow it).

## Run (attempt 2)

- `bash plugins/fleet/tests/worker-permissions.test.sh` — 39 checks, 0 failed
- `bash plugins/fleet/tests/worker-env.test.sh` — 35 checks, 0 failed
- Attempt 1: config 39/0, scope 30/0, claim 112/0, launch-tmux 55/0,
  standards-launch 77/0, integration-branch 71/0, verify-config 35/0,
  approval-config 16/0.

## Notes

- The worktree shows `claude-env.sh` as mode 100644 (unstaged); the committed
  mode is 100755. This session could not run `chmod` or `git restore`; the
  mode change is not committed.

## Next

Wait for CI on the PR head and stamp `VERIFIED:` against the CI run.

## Plan check

Package issue still matches: yes
