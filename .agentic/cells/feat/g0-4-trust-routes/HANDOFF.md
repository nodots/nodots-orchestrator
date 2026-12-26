# HANDOFF: G0.4 — Trust routes (nodots/nodots-orchestrator#511)

## Done

- `plugins/fleet/src/trust.js`: `acceptTrust(key)` re-reads `configFile()` just before the write,
  refuses (`ETRUSTFILE`) a file it cannot read or parse (no backup, no write), writes
  `<file>.bak-<timestamp>`, then a same-directory temp file with the file's mode, renamed over it;
  writes through a symlink.
- `plugins/fleet/src/ui/routes/trust.js`: `GET /api/fleets/:id/trust` and
  `POST /api/fleets/:id/actions/trust` (400 for a key not a target's, 409 for an unparsable file,
  404 for a peer on GET, 403 for a peer on POST via `guardRoutes`).
- `plugins/fleet/tests/ui-trust.test.sh` (41 checks) and fixtures in `tests/fixtures/ui-trust/`.
- Attempt 2: `plugins/fleet/tests/gate-u3-fleets.test.sh:124` counts twelve action routes, naming
  trust (decision G0.4-1, scope amended on #511). 39 checks, 0 failed.
- Attempt 3 (REWORK at 99ac877: CI failed on the second route count): `plugins/fleet/tests/gate-lv0-drop.test.sh:176`
  counts twelve action routes, trust included (decision G0.4-2, scope amended on #511). 93 checks, 0 failed;
  `ui-trust.test.sh` 41/0 and `gate-u3-fleets.test.sh` 39/0 re-run locally. No other gate counts these routes
  (`grep -rn 'action routes' plugins/fleet/tests`; `ui-drop.test.sh:133` asserts non-empty only).

## Next

- CI on the PR is the full check run; stamp VERIFIED against it.

## Plan check

Package issue still matches: yes
