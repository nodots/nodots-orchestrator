# HANDOFF: F0.1 — worker permissions from fleet config (#485)

## Done

- `plugins/fleet/src/config.js`
  - `DEFAULT_WORKER_ALLOW` and `DEFAULT_WORKER_DENY`, per F-D4 on #492, are exported.
  - `validatePermissions` validates `targets[i].permissions { allow, deny, defaults }`. The validated target carries `permissions: { allow, deny }`, already merged: shipped and target lists, order kept, duplicates dropped. `defaults: false` drops the shipped allow list only.
  - `KNOWN_KEYS` holds the top-level, target and worker key sets. Validation refuses any other key with `<path> is not a fleet config key`. `targets[i].workerAllow` fails with a message that names `targets[i].permissions.allow`.
  - How the set was found: grep of `cfg.*`, `c.*` and `config.*` reads in `src/**` and `bin/**`, of `target.*` reads, and of `t.*` in `validate`. The set includes the keys that `validate` derives (`forges`, `skillRoot`, `scriptsDir`, `contractPath`, `workerIds`, `ownedIds`), because the issue asks for every `cfg.*` key read.
- `plugins/fleet/src/launch.js` `buildArgs` takes `target`. It adds `--allowedTools <rule>...` and `--disallowedTools <rule>...`, with each rule as its own argv element, and skips a flag whose list is empty. `--setting-sources` and `isolateWorkers` are unchanged. `launch()` passes the target for both terminals.
- `plugins/fleet/src/claim.js`: `start()` takes `target` and passes it to `buildArgs` for the detached claim (new claim and `--resume`). The interactive claim passes no flags, as before.
- `plugins/fleet/CONFIG.md` (new) covers the `permissions` key, the shipped lists, how they combine with the repo settings, and the unknown-key rule.
- `fleet.config.example.json` has one `permissions` block.
- `plugins/fleet/tests/worker-permissions.test.sh` is new and was written first. Before the change it failed 34 of 39 checks. It covers the config merge and refusals, the pinned key sets, the example, UI fixture and `daemonIntervalMinutes` configs, `buildArgs`, and the stub-recorded argv for a detached cycle launch, a tmux cycle launch and a detached `fleet claim`.

## Choice to review

- The F-D4 deny list spells the `gh` deny `gh pr merge *`. This change ships it as `Bash(gh pr merge:*)`, the `:*` prefix form that also matches a bare `gh pr merge`. The allow rules use the same `:*` form as the repo's existing rules. The `git push` denies are as written, wrapped in `Bash(...)`.

## Next

- CI on the PR, then the `VERIFIED` stamp.

## Plan check

Package issue still matches: yes
