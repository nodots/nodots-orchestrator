# HANDOFF: UV0 — fleet-ui server gate (#274)

## Done

- `plugins/fleet/tests/gate-u0-server.test.sh`: sets up the ui fixture fleet
  (`fixtures/ui/setup.sh`, its `gh` wrapper as `GH_BIN`), starts
  `bin/fleet-ui.js --config <fixture> --port 0`, and drives it with curl.
  - 1: URL shape `http://127.0.0.1:<port>/#token=<64 hex>`; `lsof -p <pid>` LISTEN
    sockets are exactly `127.0.0.1:<port>`; `server.address()` is `127.0.0.1`.
  - 2: `/api/health`, `/api/fleets/fleet/packages`, `/api/fleets/fleet/alarms`:
    401 without the token, 421 with `Host: attacker.test` (with and without the
    token), 200 with both right.
  - 3: the packages body, byte-equal to `fixtures/uv0/packages.expected.json`.
    Only `fetchedAt` (wall-clock) is replaced by `@FETCHED_AT@`, after it is
    checked to be one ISO time; the byte count of the replacement is asserted.
    Normalization is in node, because BSD sed appends a newline. The expected
    file's statuses and PR numbers were checked against the fixture's
    `gh-root/*/issues.json` and `prs.json` labels, not only copied from the server.
  - 4: `FLEET_UI_OUT=<tmp> npm --prefix plugins/fleet/ui run build`, then
    `FLEET_UI_DIST=<tmp>`: `GET /` is 200, `text/html`, the built index.html.
    If `plugins/fleet/ui/node_modules` is absent (fresh checkout, or the v0 gate's
    tree copy) the test runs `npm --prefix plugins/fleet/ui ci` first; CI installs
    it before `scripts/test.sh`, so there it is a no-op.
- `UV0_ACTUAL_OUT=<file>` copies the normalized packages body out, to regenerate
  the expected file when the fixture changes on purpose.

## Assertion 5 (fails before Phase 0)

Pre-Phase-0 `development` is `b3dab0c` (parent side of the U0.2 merge `dd75346`).
`git log --oneline b3dab0c -- plugins/fleet/bin/fleet-ui.js plugins/fleet/src/ui plugins/fleet/tests/fixtures/ui`
prints nothing: none of those paths exist there, so the gate fails at
`bin/fleet-ui.js exists` and `fleet-ui starts`, and assertions 2 and 3 cannot pass.
A live run of the gate in a scratch worktree at `b3dab0c` was not possible in this
session (`git worktree add` needed approval nobody could give). A cold session
with that permission should run it and quote the output in the PR.

## Next

- Coordinator: CI `Fixture tests` run at the head; the PR stamp names it.

## Plan check

Package issue still matches: yes
