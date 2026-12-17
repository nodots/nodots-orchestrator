# HANDOFF: L0.1 — `fleet export` (#419)

## Done

- `plugins/fleet/src/snapshot.js`: `SCHEMA` (`fleet-snapshot/1`), `scrub(value) -> { value, leaks }`,
  `validate(obj) -> { ok, problems }`, `build({ fleet, now, host }) -> { snapshot, leaks }`, and
  `alarmsOf(records)`, a copy of the `model.alarms` rule (`src/ui/model.js:289-305`) run over the
  exported cycles. `model.js` is outside this lane and does not export the rule over a list of records,
  so a change to one is a change to both. The comment saying so is in `snapshot.js` only; `model.js` is L0.3's lane.
- `build` reads through `createModel()` (`packages`, `sessions`, `cycles({ limit: 20 })`) and
  `routes/programs.js` `readEpic` (title and closed only). It writes nothing.
- `validate` checks every L-D2 field and type, plus: no L-D3 key at any depth, no absolute-path string or key,
  cycles newest first and at most 20, and alarms equal to `alarmsOf(cycles)`. It does not check the home
  directory: the reader's home is not the exporter's. `scrub` does.
- `plugins/fleet/bin/fleet.js`: `out` and `host` are value flags in `parse`; `fleet export` subcommand
  (`exportSnapshot`); header lines for `fleet export` and `fleet ui ... [--drop <dir>[#<label>] ...]`.
  `usage` now prints the header up to its closing ` */` instead of a fixed `slice(4, 30)`, so a new line
  is not cut off.
- Exit codes: 64 for neither or both of `--out`/`--dry-run`, a flag with no value, an unknown option or
  an extra argument; 70 for a leak (stderr lists each JSON path, never the value), a tracker read failure
  (names the read), an invalid snapshot, or a write failure. `--out` writes `.<name>.<pid>.tmp` in the
  target's directory with mode 0600 (`wx`), fsyncs, and renames.
- `plugins/fleet/tests/export.test.sh` (70 checks): written first; 42 of 68 failed on the pre-change tree.

## Verified here

`bash plugins/fleet/tests/export.test.sh` — 70 checks, 0 failed. Also unchanged and passing:
ui-alias (19), ui-read-api (89), close (67), stop (68), daemon (44), install (106).
The full `bash scripts/test.sh` runs in CI (Standards checks workflow); the PR's VERIFIED stamp cites it.

## Next

- L0.3 imports `snapshot.js` (`SCHEMA`, `validate`) for the drop reader.

## Plan check

Package issue still matches: yes
