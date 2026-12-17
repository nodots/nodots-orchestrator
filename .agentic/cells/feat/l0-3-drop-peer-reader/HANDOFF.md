# HANDOFF: L0.3 — fleet ui --drop <dir>

## Done

- `plugins/fleet/src/ui/peers.js`: `dropFleet(spec)` parses `<dir>[#<label>]`. The label follows the last `#` and matches `[A-Za-z0-9._-]+`. The dir must exist and be a directory. The result is `{ file: 'drop:<abs dir>', peer: { drop: true, dir, label } }`. Also new:
  - `isDrop` reports whether a fleet is a drop fleet.
  - `readDrop(fleet)` reads `<dir>/snapshot.json` only and runs `snapshot.validate`. A missing file, a parse error, or a validate problem is a 502 naming the file and the fault.
  - `dropStaleMinutes()` reads `FLEET_DROP_STALE_MINUTES` (default 30). Any other value throws; it never falls back to the default.
  - `DROP_READS` adds sessions, cycles and alarms for drop fleets only.
  - `guardRoutes` answers 403 on a drop fleet for every non-GET route, and the message names the drop dir.
- `plugins/fleet/src/ui/model.js`:
  - `fleetIds` names a drop fleet `drop-<label|basename>`.
  - `dropSnapshot` reads the snapshot synchronously and caches it for `TTL_MS`. `refresh` reads the file again.
  - `fleetList` has a drop entry, with nulls where the snapshot is unreadable.
  - `packages` takes the snapshot's rows with `launchable: false` and adds `snapshot: { host, at, ageSeconds, stale }`. It has no `summary`.
  - `sessions`, `cycles` (with `limit`) and `alarms` come from the snapshot.
- `plugins/fleet/src/ui/routes/programs.js` `epicOf`: a drop fleet's epic is the snapshot's `{ title, closed }` with `body: ''`. No offload and no gh call. A drop fleet with an unreadable snapshot (repo null) is its own program, keyed by its file, and carries the error.
- `plugins/fleet/bin/fleet-ui.js`: `--drop` is repeatable. It is in the usage line and the header comment. With only `--drop`, no `fleet.config.json` is loaded. An invalid `FLEET_DROP_STALE_MINUTES` with a `--drop` exits 64.
- Fixtures `tests/fixtures/ui-drop/{valid,truncated,schema-2,tmp-only}` were built by hand. In `valid/`, D1.3 is `launchable: true` in the source.
- `tests/ui-drop.test.sh` uses a gh stub that fails and logs every call.

## Verification

This session could not run single test scripts. Only `bash scripts/*` is permitted, and the instructions keep the full suite for CI. The test was committed (5c08c8a) before the implementation. Against the pre-change tree, fleet-ui exits 64 on the unknown `--drop`, so the "starts on --drop alone" assertion fails. The CI standards run on the PR is the evidence.

CI run 49968749463 had two failures:

- `ui-drop.test.sh`: a bug in the test itself, where `join` turned `null` into "". Fixed.
- `ui-alias.test.sh`: `--drop` was not documented in README.md or SKILL.md. The BLOCKER was resolved by L-D9 on #418, which widened the lane to both files.

Attempt 2, the REWORK at b187f99:

- `plugins/fleet/README.md`, "The fleet UI": there is a `--drop` example. The Start bullet says "unless a `--peer` or `--drop` is given". The Drop fleets bullet documents `--drop <dir>[#<label>]`, the drop id, the 403 on actions, and `FLEET_DROP_STALE_MINUTES`.
- `plugins/fleet/skills/fleet/SKILL.md:112`: `--drop <dir>[#<label>]` is listed beside `--peer`.
- `tests/ui-alias.test.sh` section D greps each `fleet ui --help` flag in both files. Both now contain `--drop`.

## Next

- Wait for the PR #427 checks at the new head, then stamp VERIFIED against that CI run.

- A refresh on sessions, cycles or alarms needs `?refresh=1` passed by those route files, which are outside this lane. `refresh=1` on packages rereads the file, and the shared cache then serves the new snapshot to the other three reads.
- L0.4 and LV0 use `tests/fixtures/ui-drop/valid/`.

## Plan check

Package issue still matches: yes
