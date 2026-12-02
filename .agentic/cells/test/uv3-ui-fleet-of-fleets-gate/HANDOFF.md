# HANDOFF: UV3 — fleet-of-fleets gate

## Done

- `plugins/fleet/tests/fixtures/uv3/setup.sh`: two fleets in a temp dir. The local fleet is the ui fixture (acme/host#1) with `**Depends on programs:** acme/other#7` added to its epic body. The peer's own fleet is acme/other#7: a target clone and remote, external worker x, and a `tests/stubs/gh.js` dir built from `fixtures/uv3/other/*.json`.
- `plugins/fleet/tests/fixtures/uv3/gh.js`: one gh for both fleets. acme/other goes to `tests/stubs/gh.js`, run as login peer-account. Any other repo goes to `fixtures/ui/gh`. It logs `{side, argv, ghToken}` to `<dest>/calls.log`. `stubs/gh.js` records no comment author, so on a comments read that asks for `.user.login` this file adds `login: peer-account`, the account every stub write runs as.
- `plugins/fleet/tests/gate-u3-fleets.test.sh` (server half): assertions 1-5 of #291.
- `plugins/fleet/ui/e2e/gate-u3-fleets.spec.js` (browser half): lanes and edge, the peer's posted cycle, no peer buttons, 403 on every action route for the peer.

## How assertion 1 is read

"A cycle on the local fixture fleet" is a real `fleet cycle --apply` on a fixture fleet set up on this machine. That fleet is the peer's (acme/other#7), so the UI's `--peer acme/other#7@peer-account` reads its comment back. The UI's local fleet is the ui fixture, acme/host#1.

## Next

- Run `bash scripts/test.sh`. It runs both new files, and the e2e step runs the spec.
- Open the `[READY]: UV3` PR against `u/integration` with "Closes #291", then post the VERIFIED stamp.

## Plan check

Package issue still matches: yes
