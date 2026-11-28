# HANDOFF: U0.2 — fleet-ui server

## Done
- `plugins/fleet/tests/ui-server.test.sh` was committed first (17b053b) and failed against the pre-change tree: 3 checks, 3 failed, because the files did not exist.
- `plugins/fleet/bin/fleet-ui.js`: repeatable `--config`, falling back to `FLEET_CONFIG` and then `./fleet.config.json`, the same as `fleet daemon`. Each config is loaded with `config.loadConfig`, and an ECONFIG exits 64. `--port <n>` defaults to 0, which picks a free port. `--host` and `--host=` exit 64. The bin prints `http://127.0.0.1:<port>/#token=<token>` once, on stdout.
- `plugins/fleet/src/ui/server.js` checks each request in this order: Host (421), then Content-Type and Origin on any method except GET and HEAD (403), then the bearer token on `/api*`, compared timing-safe (401), then the 64 KB body limit, by Content-Length or by streamed bytes (413). After those it routes the request. Every response carries the security headers. Static files come from `$FLEET_UI_DIST`, else `plugins/fleet/ui/dist`. They are served from the raw request path, so a request is not normalized first. The resolved path and its realpath are both checked for containment, so a path or symlink outside the root is 404. With no dist directory, the server returns 503 naming the build command. Routes load from `src/ui/routes/*.js`, and a malformed or duplicate route is a startup error. A handler receives `{ req, body, json, fleets }` and its return value is sent as 200 JSON. A thrown error with a numeric `.status` sends that status, and any other throw is a 500.
- `plugins/fleet/src/ui/routes/health.js` serves `GET /api/health` -> `{ ok: true, fleets: [<absolute config path>] }`.
- Review: an independent reviewer found no Important issues. Both nits are fixed: HEAD is now exempt from the CSRF check, and a new traversal test reaches the real `/etc/passwd`. `server.requestTimeout` is now 30 s.

## Rework after the coordinator review at b808b78
- f9330c1 committed the failing tests first. Against the unchanged server and the old test helpers, `ui-server.test.sh` ran 90 checks with 10 failed. One of those failures shows finding 1: the suite was re-run against a bin that exits at once, and that run printed `4 checks, 0 failed` and exited 0.
- c6ae46e has the fixes:
  1. `must_start` records `FAIL  fleet-ui starts` and exits non-zero (`plugins/fleet/tests/ui-server.test.sh`, must_start). `start_ui` also stops waiting once the bin process has died. The suite checks this about itself: it re-runs itself with `UI_TEST_BIN` set to a broken bin and asserts a non-zero exit.
  2. `wrong_token` replaces the last character with one it is not. It is tested against tokens that end in `0` and in `1`.
  3. `server.js` has a `clientError` handler. Parser errors get a 400, a 431 for HPE_HEADER_OVERFLOW, or a 408 for ERR_HTTP_REQUEST_TIMEOUT, and each one carries SECURITY_HEADERS. `requireHostHeader: false` sends a request with no Host to check 1, so it gets a 421 with the headers instead of Node's bare 400.
  4. New tests cover: no Host on HTTP/1.1 and on HTTP/1.0, Host in upper and mixed case, `--config` given twice (both files listed in order, and a bad second file exits 64), and loadRoutes rejecting a non-array, a bad method, a null route, a bad path, a bad handler, and a duplicate route within one file and across two files.
  5. `bin/fleet-ui.js` is now mode 100755 in git, set with `git add --chmod=+x`. In this session `chmod` and `git checkout` were denied, so the file in this worktree is still 644. The local `is executable` check therefore fails here. It passes on any fresh checkout, CI included.

## Next
- Unparked by U-B1 on #270, which applies X-B1. `bash scripts/test.sh` at 9426fda on Darwin has three red files, all from the linux_x64 gitleaks pin: `check-secrets.test.sh` 4 failed, `gate-h-hardening.test.sh` 3 failed, and `v0-gate.test.sh` 2 failed through its nested run. The stamp is `ci-pending`. CI `Fixture tests` at the head is the full-suite evidence; check it before merge.
- The full local `bash scripts/test.sh` at c6ae46e ended FAILED. The reds were:
  - `check-secrets` (4) and `gate-h-hardening` (3), from the gitleaks pin, as before.
  - `ui-server` (1), the exec-bit check, failing on the local 644 file.
  - `v0-gate` (2). Its clean copy is made with tar from the working tree (`scripts/tests/v0-gate.test.sh:31-33`), so it inherits the same reds.
  - `provenance` (1), `B: no reviewer is launched`. It passed in the first run and in the nested v0-gate run. It is a race in that test: the reviewer that section A launches detached can write `$RLOG/201.1.argv` after section B's check at line 171. That file is outside this lane, so it is not fixed here.
- The rework stamp is also `ci-pending`. CI `Fixture tests` at the new head is the evidence for the exec-bit check too, because the local worktree file is 644. Running `git checkout -- plugins/fleet/bin/fleet-ui.js` sets the bit locally.

## Plan check

Package issue still matches: yes
