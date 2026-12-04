# HANDOFF: U3.3 — fleet-of-fleets scope (#289)

## Done

- `plugins/fleet/src/ui/routes/programs.js`: `GET /api/programs[?refresh=1]` -> `{ programs, edges }`.
  One program per fleet's epic (local and peer), id `<owner/repo>#<epic>` lower-cased, with
  merged/total from `model.packages`. Edges `{ from, to }` run from the program depended on to
  the dependent (as `model.js` package edges do), from each epic body's
  `**Depends on programs:**` line (U-D7). A named program no fleet reads is a node with
  `watched: false` and null counts. A malformed entry, a self-reference, or an edge that would
  close a cycle goes in `problems`. A fleet whose read fails (502) is its node with `error`.
  The epic body comes from the repo's issue list (the peer fixture's gh answers no `issue view`);
  for a peer, under its account's token. `peerEnv` copies the token step of `peers.js` `ghFor`,
  which is not exported and is outside this lane.
- UI: `ALL_FLEETS` ("All fleets") in the picker (`App.jsx`); views with `View.allFleets` take
  `all` (every fleet's `{ fleet, status, data|error }`), others (Board) render once per fleet in a
  `FleetGroup` (`components/FleetGroup.jsx`). Dependencies: program graph, one band per fleet,
  reusing `graph.js`/`DependencyGraph` (new `label` prop, `data-in-band` on nodes). Workers,
  Alarms, Cycles: grouped by fleet; a peer's come from its packages and its newest coordinator
  summary, with no button. Config: "Config of" picker; a peer's is read-only. App-bar actions
  are hidden for a peer and for All fleets. Board reads no `/sessions` for a peer (a 404 there
  failed the E2E's console-error check on the first full run); its attempt line says the
  attempt is on the peer's machine.
- Tests: `plugins/fleet/tests/ui-programs.test.sh` (written first; failed 23/25 with 404 before
  the route), `plugins/fleet/ui/test/fleet-of-fleets.test.jsx`, `plugins/fleet/ui/e2e/fleet-of-fleets.spec.js`.
  The route test and the E2E copy both fixtures to a temp directory and add the
  Depends on programs lines there; the fixtures in the tree are unchanged.

## Review findings not acted on (nits)

- Only 502s are kept to one fleet in `/api/programs`; any other error is a 500, as elsewhere.
- Two fleets on one epic: the first decides the node, even if its read fails.
- The epic cache is not cleared by `model.drop()` (config save); stale up to the TTL.
- Switching the Config picker during an edit drops the draft.

## Next

Nothing in this package. A cold session: run `bash scripts/test.sh`, check the PR's stamp
matches the head.

## Plan check

Package issue still matches: yes
