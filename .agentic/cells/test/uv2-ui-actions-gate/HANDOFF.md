# HANDOFF: UV2 — Phase 2 actions gate (#286)

## Done

- `plugins/fleet/tests/gate-u2-actions.test.sh` (server half, curl, 68 checks): assertions 1-4 of #286.
  - It covers six actions, listed in `fixtures/uv2/actions.json`: dry-run, cycle, resume, launch (#14), stop (#12) and config save (PUT of the file's own JSON).
  - Each action is refused three ways first: no token (401), a wrong token (401), and a foreign Origin with the token (403). It checks that the stub records nothing, `ui-actions.jsonl` is absent, and the config is unchanged with no backup.
  - Form POSTs to `/actions/cycle` with a valid token are all 403. It sends urlencoded, multipart and text/plain, each from the foreign Origin and from the server's own Origin. Nothing is recorded.
  - Each action is then accepted with the token: 200, exit 0, and exactly one new stub argv equal to `fixtures/uv2/argv.expected.json` (with `@CONFIG@` = the config file). Each adds one log line with the action's name and that argv.
  - At the end, the log's actions are in fixture order.
- `plugins/fleet/ui/e2e/gate-u2-actions.spec.js` (browser half): assertion 5. Run cycle, Stop and Dispatch each show their result, and each runs the stub once with the expected argv.
- `fixtures/uv2/fleet-stub.cjs` is the shared stub fleet command. It records argv to `$STUB_CALLS` and prints what the real command prints. It changes nothing.

The gate can fail. With launch's expected argv changed to `15`, the server half reported 2 failures. The fixture was then restored.

## Verified

- `bash plugins/fleet/tests/gate-u2-actions.test.sh`: 68 checks, 0 failed
- `npm --prefix plugins/fleet/ui run e2e -- gate-u2-actions`: 3 passed
- `bash scripts/test.sh`: ALL PASS (Linux; no gitleaks/Darwin exemption needed)

## Next

The coordinator reviews and merges into `u/integration`. Phase 3 (#287) is unblocked once this merges.

## Plan check

Package issue still matches: yes
