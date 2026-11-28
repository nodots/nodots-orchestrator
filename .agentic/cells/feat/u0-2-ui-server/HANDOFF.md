# HANDOFF: U0.2 — fleet-ui server

## Done
- `plugins/fleet/tests/ui-server.test.sh` was committed first (17b053b) and failed against the pre-change tree: 3 checks, 3 failed, because the files did not exist.
- `plugins/fleet/bin/fleet-ui.js`: repeatable `--config`, falling back to `FLEET_CONFIG` and then `./fleet.config.json`, the same as `fleet daemon`. Each config is loaded with `config.loadConfig`, and an ECONFIG exits 64. `--port <n>` defaults to 0, which picks a free port. `--host` and `--host=` exit 64. The bin prints `http://127.0.0.1:<port>/#token=<token>` once, on stdout.
- `plugins/fleet/src/ui/server.js` checks each request in this order: Host (421), then Content-Type and Origin on any method except GET and HEAD (403), then the bearer token on `/api*`, compared timing-safe (401), then the 64 KB body limit, by Content-Length or by streamed bytes (413). After those it routes the request. Every response carries the security headers. Static files come from `$FLEET_UI_DIST`, else `plugins/fleet/ui/dist`. They are served from the raw request path, so a request is not normalized first. The resolved path and its realpath are both checked for containment, so a path or symlink outside the root is 404. With no dist directory, the server returns 503 naming the build command. Routes load from `src/ui/routes/*.js`, and a malformed or duplicate route is a startup error. A handler receives `{ req, body, json, fleets }` and its return value is sent as 200 JSON. A thrown error with a numeric `.status` sends that status, and any other throw is a 500.
- `plugins/fleet/src/ui/routes/health.js` serves `GET /api/health` -> `{ ok: true, fleets: [<absolute config path>] }`.
- Review: an independent reviewer found no Important issues. Both nits are fixed: HEAD is now exempt from the CSRF check, and a new traversal test reaches the real `/etc/passwd`. `server.requestTimeout` is now 30 s.

## Next
- Unparked by U-B1 on #270, which applies X-B1. `bash scripts/test.sh` at 9426fda on Darwin has three red files, all from the linux_x64 gitleaks pin: `check-secrets.test.sh` 4 failed, `gate-h-hardening.test.sh` 3 failed, and `v0-gate.test.sh` 2 failed through its nested run. The stamp is `ci-pending`. CI `Fixture tests` at the head is the full-suite evidence; check it before merge.
- The bin has no exec bit, because `chmod` was denied in the worker session. Run it as `node plugins/fleet/bin/fleet-ui.js`, or set the bit in a follow-up.

## Plan check

Package issue still matches: yes
