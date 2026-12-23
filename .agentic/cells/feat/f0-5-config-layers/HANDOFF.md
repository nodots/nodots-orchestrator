# HANDOFF: F0.5 — Layered configuration (nodots/nodots-orchestrator#487)

Branch `feat/f0-5-config-layers`, cut from development at 170d76c.

## Done

- **User layer** (`plugins/fleet/src/config.js` `loadUserLayer`, `userConfigFile`).
  `FLEET_USER_CONFIG`, else `~/.config/fleet/defaults.json`. ENOENT/ENOTDIR is
  no layer; any other read error, invalid JSON, a non-object, a key outside
  `USER_KEYS` (F-D6) or a bad value fails as `fleet config: user config <file>: ...`.
  The decision-policy keys pass through unvalidated (F0.6 validates them).
- **Merge** (`validate(raw, baseDir, layers)`). Scalars (`workerTerminal`,
  decision-policy keys): fleet over user over shipped. `notify`: replaced whole.
  `models`: key by key. `permissions.allow/deny`: union shipped → user → target
  (`layeredRules`); `target.permissions` stays `{ allow, deny }` (pinned by
  worker-permissions). `env`: user then target, key by key, into `target.env`;
  shipped `DEFAULT_WORKER_ENV` is still added by launch.js only (unchanged).
- **Provenance**: `cfg.sources` (path → `shipped` | `user:<file>` |
  `fleet:<file>` | `target`; rule lists → `[{ rule, layer }]`);
  `effectiveConfig(cfg)` → `[{ path, value, layer }]`.
- **Doctor** (`bin/fleet.js`): `effective config:` section first; `--json`
  prints `{ checks, effectiveConfig }` instead of lines; the broad-rule WARN
  also covers `cfg.sources[targets[i].permissions.allow]`, naming the layer.
- **UI save**: `checkConfigChange` calls `validate` with no layers, so it never
  reads the user file.
- **Isolation**: `tests/lib.sh` exports `FLEET_USER_CONFIG=/dev/null/...`;
  `ui/playwright.config.js` sets it in `process.env` and the webServer env.
- **Docs**: `CONFIG.md` "Layers" section; README Configuration links it.

## Tests

- `tests/config-layers.test.sh` (59 checks) committed first in bf603c5; it
  failed 48/59 on 170d76c and passes now.
- Unchanged and passing locally: config (39), ui-config-save (45),
  ui-config-route (18), worker-permissions (39), worker-env (35),
  doctor-allow-rules (26), doctor-provenance (33), doctor-tmux (4), ui-server (105).

## Next / open

- CI on the PR is the full run; stamp VERIFIED from it.
- `scripts/tests/gate-h-hardening.test.sh` runs fleet without `tests/lib.sh`,
  so it would read an operator's user file if one exists. `scripts/**` is
  outside this lane; a follow-up could set `FLEET_USER_CONFIG` there.
- Doctor's text output gains an `effective config:` block before the checks;
  the UI doctor route reads those lines as `info`.

## Plan check

Package issue still matches: yes
