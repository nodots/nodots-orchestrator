# HANDOFF: U0.3 read API

## Done
- `plugins/fleet/src/ui/server.js`: a route path may carry `:name` segments (U0.3-D1 on #270). A parameter matches one non-empty segment and is URL-decoded. Bad percent-encoding is a 400. An exact path wins over a pattern. Two paths that differ only in a parameter's name are a duplicate at load. Handlers get `params` and `query` (URLSearchParams). Tests: `tests/ui-server.test.sh`. They were written first and failed 9 of 104 before the change.
- `plugins/fleet/src/ui/model.js`: the read model. Package rows, edges, `depsMerged`, `launchable` (the cycle.js launch predicate at `cycle.js:331-336`, which the issue cites as 302-307, plus `depsMerged`), the last VERIFIED stamp (from `stamp.js` STAMP in `cfg.scriptsDir`), the `fleet status --json` view, cycles, and open/resolved alarms. Tracker reads are cached 30 s per config file, and `refresh` drops the cache. A failed tracker read is a 502 naming the repo.
- Routes, one file each: `routes/{fleets,packages,sessions,cycles,alarms}.js`.
- A fleet id is the config file's basename without `.json` and a trailing `.config`, so the fixture's id is `fleet`. A second config with the same name gets `-2`.
- Fixture fleet `plugins/fleet/tests/fixtures/ui/`. `setup.sh <dest> [<live pid>]` copies the templates out of the tree. It substitutes `@ROOT@` and `@LIVE_PID@` in state.json, writes `<dest>/bin/gh` (an executable shim for the wrapper), and creates worker a's worktree with `git worktree add`. P1.4 (#14) is the one launchable package. `critical-path.json` holds P1.2 → P1.5 → P1.7 → P1.8.
- `fixtures/ui/gh`: the wrapper around `tests/stubs/gh.js`. It routes calls by `--repo` or by the `repos/<o>/<r>` path, logs every call to `calls.log`, and answers `gh auth token -u <a>` with `token-<a>`.
- `plugins/fleet/ui/e2e/server.js`: runs setup.sh, builds the UI to a temp dir, starts `bin/fleet-ui.js` on the fixture, and prints its URL.
- `tests/ui-read-api.test.sh`: 67 checks. Every acceptance criterion is covered.

## Notes for the next package
- Set `GH_BIN=<dest>/bin/gh` and `GH_STUB_ROOT=<dest>/gh-root`. `chmod` could not run in this session, so the exec bit on `fixtures/ui/gh` and `setup.sh` was set through `git add --chmod=+x`.
- The fixture is read-only for later packages (#273).

## Review
- An independent review (implement+review) found 2 Important bugs. Both are fixed, with regression checks. (1) A SCOPE.json that cannot be read gave `depsMerged`/`launchable` true. Fixture P1.9 (#19) now covers it. (2) Fleet ids could collide (`fleet-2` given twice). Three nits are fixed too: bad percent-encoding on an unserved path is now a 404, a package that already has a PR is not launchable, and an owned `worker:` label wins. Nits left open: the cache expiry has no test past 30 s; Playwright drops the e2e server's stdout, so a later spec that needs the token needs a `playwright.config.js` change, which is outside this lane; and Tracker reads are synchronous.

## Rework after the coordinator review of PR #301 (at 2420510)
- Important: the launch predicate's clauses `!r.session`, `r.state === 'OPEN'` and `r.status === 'cell:queued'` (`model.js:172-174`) could each be deleted with the tests still green. Three fixture packages now each fail exactly one clause. P1.10 (#20) has a session (state.json `sessions.20`, closed). P1.11 (#21) is CLOSED. P1.12 (#22) is `cell:blocked`. Otherwise each is owned, has no PR and has its dependency merged. Each mutation was run and reverted. Each turned 3 checks red: "the one launchable package", the clause's own P1.10/11/12 row check, and "?refresh=1 answers the same packages".
- Nits fixed. Cache expiry: a fake-clock check on `createModel({ now })` (a hit at 29 999 ms, a read at 30 000 ms). The `true` mutation at `model.js:96` turns it red. Stale stamp: P1.8 now has a draft PR, acme/web#202. Its last stamp names an older sha, so `current: false`. The `current: true` mutation at `model.js:68` turns it red. 401: each of the five routes, with no token and with a wrong token.
- Nit left open: `!r.pr` vs `branchExists` (`cycle.js:318` `untouched`). The read model has no branch listing, and adding one is a tracker read the package does not specify. It is a design question for the coordinator.
- `ui-read-api.test.sh`: 84 checks. The packages list, edges, host issue list, acme/web PR list and the sessions line were updated for the new fixture rows. `critical-path.json` is unchanged and still checked.

## Next
- U0.3-B2 was cleared by U-B1 (#270, posted on #273). On darwin, `bash scripts/test.sh` fails only in `check-secrets.test.sh` (4 of 20), `gate-h-hardening.test.sh` (3 of 27), and `v0-gate.test.sh` (2 of 11, through the nested run). All three fail on the Linux gitleaks binary. The other 218 test files pass, as do ui ci/browsers/lint/test/build/e2e and the four eval tests.
- Attempt 3 opened the `[READY]: U0.3` PR (#301). The rework commit is stamped `ci-pending` at its head. The local run is the same shape as before: 218 PASS, and only the three gitleaks reds that U-B1 excuses. What remains: CI `Fixture tests` and `standards` pass at the head, then the coordinator re-reviews and merges. A push voids the stamp; re-run and re-stamp after one.
- A full `bash scripts/test.sh` on darwin takes over 20 minutes, mostly in `v0-gate.test.sh`, which runs the nested copies. Run it in the background with a long timeout.

## Plan check

Package issue still matches: yes
