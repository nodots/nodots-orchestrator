# BLOCKER: U0.3 — the server cannot route `/api/fleets/:id/*`, and `server.js` is outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Reference:** #273 (U0.3), epic #270, `plugins/fleet/src/ui/server.js` (U0.2, #272)
**Owner:** the coordinator
**Un-blocks when:** the package issue #273 records the decision below. For option A, that means the #273 `SCOPE.json` block and the cell's `SCOPE.json` list `plugins/fleet/src/ui/server.js` (and `plugins/fleet/tests/ui-server.test.sh`) in `allowedPaths`. For option B, a merged change on `development` gives the router path parameters.

## What was needed, and why

#273 requires four routes with a path parameter: `GET /api/fleets/:id/packages`, `/sessions`, `/cycles` and `/alarms`. Each route goes in its own file under `src/ui/routes/`.

The router U0.2 shipped matches the request path to each route's `path` by string equality:

- `plugins/fleet/src/ui/server.js:209`: `const forPath = routes.filter(r => r.path === p);`
- `plugins/fleet/src/ui/server.js:172`: routes come from `loadRoutes()`, which copies each `{ method, path, handler }` as given (`server.js:64-83`).
- `plugins/fleet/src/ui/server.js:189`: `p` is the raw path with the query removed.

A route declared as `/api/fleets/:id/packages` therefore matches only the literal text `:id`, so every real request gets a 404. The handler receives `{ req, body, json, fleets }` (`server.js:220`) and no path parameters.

`plugins/fleet/src/ui/server.js` is in this lane's `forbiddenPaths`. The only route files I may write are the five under `src/ui/routes/`.

Nothing has been built yet. I stopped on the first point that needs this decision. The read model, the fixture fleet, the `gh` wrapper and `e2e/server.js` do not depend on the router's shape, but the routes and the route tests do.

## Alternatives searched

- **A query parameter instead of a path parameter** (`/api/fleets/packages?fleet=<id>`). The router can serve it today, but it changes the API that #273 specifies and that every later UI package will build on. That is a scope change, which goes in the package issue, not in a worker's choice.
- **Route files that work out literal paths when they load.** A route module would re-parse `process.argv` and `FLEET_CONFIG` the way `bin/fleet-ui.js:27-45` does, load the configs again, and export one literal `/api/fleets/<id>/packages` per fleet. That copies the bin's argument parsing into five files. It also breaks for any caller of `createServer({ fleets })` that does not go through the bin, such as `ui-server.test.sh`. It is the router change done covertly, outside the file that owns routing.
- **One catch-all route.** Not possible: the match is equality, with no prefix or wildcard (`server.js:209`).
- **An array subclass or Proxy as the route export, to fool `loadRoutes`.** It defeats the startup validation in `server.js:68-80`, and it is routing around the lane.

## The ask

U0.3-B1: How does `/api/fleets/:id/...` get routed? Options:
(A) Add `plugins/fleet/src/ui/server.js` and `plugins/fleet/tests/ui-server.test.sh` to U0.3's `allowedPaths`. The change would be small: a route `path` may contain `:name` segments, each matching one URL-decoded path segment, and the handler receives them as `params`. Exact paths keep working as they do now, and duplicate detection covers patterns.
(B) Cut a U0.2 follow-up package for the same change and make U0.3 depend on it.
(C) Change the API in #273 to query parameters (`/api/fleets/packages?fleet=<id>` and so on).

: Recommend (A). The change is about 15 lines in the file that owns routing, it comes with its tests, and U0.3 is the first package that needs it.

: decide-by the next coordinator cycle

: cost-of-waiting: U0.3 stalls, and so does every later UI package that depends on the read API and the fixture fleet (`fixtures/ui/`). That is all of Phase 1 of #270.
