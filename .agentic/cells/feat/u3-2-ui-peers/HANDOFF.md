# HANDOFF: U3.2 — fleet-ui peers (#288)

## Done

- `plugins/fleet/src/ui/peers.js` (new): `parsePeer` for
  `<owner/repo>#<epic>[@<account>[:<login>,...]]`; `createPeerReader` reads a
  peer's epic packages, PRs (the peer repo plus each package's `**Repo:**`
  repo), PR comments for stamps, and the newest `fleet-cycle-summary` (U3.1)
  posted by a coordinator, through `gh api repos/<r>/issues/<epic>/comments`
  with `.user.login`. With `@account`, gh runs with `GH_TOKEN` from
  `gh auth token -u <account>` (run with GH_TOKEN/GITHUB_TOKEN removed);
  without, the environment is passed through untouched. Coordinators default
  to `gh api user`. Cached 60 s; `?refresh=1` drops it. `guardRoutes` wraps
  every `/api/fleets/:id/` route: non-GET on a peer is 403, a read route other
  than packages is 404, before the handler runs.
- `plugins/fleet/src/ui/model.js`: peer ids `peer-<owner>-<repo>-<epic>`;
  `/api/fleets` entries carry `peer: true|false`; row building moved to
  `rowsOf` and shared; a peer's packages answer adds `peer`, `summary`,
  `coordinators`; sessions/cycles/alarms 404 for a peer; `prForBranch` exported.
- `plugins/fleet/src/ui/actions.js`: `runExclusive`, `runFleet`, `running`
  throw 403 for a peer (defense in depth behind the route guard).
- `plugins/fleet/bin/fleet-ui.js`: repeatable `--peer`; with only peers, no
  default `fleet.config.json` is loaded; routes passed through `guardRoutes`.
- `plugins/fleet/tests/ui-peers.test.sh` + `tests/fixtures/ui-peer/` (own gh
  stub that logs argv and the GH_TOKEN each call saw).

## Why the guard is in bin/fleet-ui.js

`src/ui/routes/*.js` and `server.js` are outside `allowedPaths`. Several routes
validate the body (400) or read `fleet.file`/`fleet.config` before reaching
`actions.js`, and GET `/doctor` spawns a child; only a wrapper in front of
every handler gives a 403/404 before anything runs. Peers exist only when
fleet-ui.js adds them, so that is where the wrapper is applied.

## Review (implement+review)

An independent review found no Important findings. Fixed: coordinator logins
compare without case; a coordinator's summary that does not parse is
`summary: null` + `summaryError` beside the packages (was a 502 hiding them);
the stamp module loads only when the peer has PRs.

Left as is, by choice:
- Without `@account`, gh inherits this process's environment, as the local
  read model's gh calls do. "No GH_TOKEN is set" means fleet-ui sets none;
  stripping an inherited token would change which account plain `gh` uses.
- The peer guard lives in `bin/fleet-ui.js`; a `createServer` without the
  guarded routes would not refuse peers. Only fleet-ui.js creates peers.
- `**Repo:**` lines pick the repos whose PRs are read under the token.
- The login pattern does not accept `name[bot]` coordinators.

## Known limits

- A body that is not JSON is a 400 from `server.js` before any route runs, peer
  or not; the 403 applies to every request that reaches a route.
- A peer's alarms are in its packages answer (`summary.alarms`), not in
  `/alarms`; the UI views (forbidden paths) do not render `summary` yet.

## Next

Merge after review. A later UI package can render `peer` and `summary`.

## Plan check

Package issue still matches: yes
