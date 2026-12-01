# HANDOFF: U1.2 — Dependencies view (#276)

## Done

- `plugins/fleet/ui/src/components/graph/graph.js`: the pure graph functions.
  - `buildGraph` throws on a duplicate id, an edge naming no package, or a cycle.
  - `depth` is the longest chain of dependencies above a package.
  - `criticalPath` is the longest chain of unmerged packages; ties go to package order.
  - `lit` / `litEdges` give what a hover lights.
  - `layout` puts a column per depth and a band per phase.
  - `edgePath` draws from the right side of the dependency to the left side of the dependent.
- `DependencyGraph.jsx`: the SVG. It styles with presentation attributes only, because the server CSP is `default-src 'self'` (`plugins/fleet/src/ui/server.js:33`).
  - Each edge is `path[data-from][data-to]`: solid from a merged dependency, dashed otherwise.
  - The critical path is red.
  - Each node is `role="button"`, and the launchable node is marked.
- `SidePanel.jsx`: "Blocked by" lists the unmerged `deps`. A package with SCOPE.json `problems` shows "Blocked by: unknown". The panel also shows "Unblocks" and the Upstream / Downstream counts.
- `views/Dependencies.jsx` replaces the placeholder. A graph error, such as a cycle, shows as an Alert and nothing is drawn.
- Tests:
  - `test/dependencies-graph.test.js` checks the critical path against `tests/fixtures/ui/critical-path.json`.
  - `test/dependencies-view.test.jsx` covers the view.
  - `e2e/dependencies.spec.js` runs against the fixture fleet.

## Test order

- The Vitest tests were committed first (373732e) and failed against the placeholder: 8 of 8 failed.
- The E2E came with the implementation (2972a00). The reviewer flagged that. It was then run against the placeholder view written back in place: 4 of 5 failed. The one that passed only checks the fixture. The real view was restored after that run.

## Review (implement+review)

A reviewer subagent ran REVIEW.md's three passes. Fixed in c255069:
- A SCOPE.json that can't be read showed "Blocked by: nothing"; it now shows "unknown". This was Important.
- A hover lit an edge that skips the hovered package.
- Duplicate React keys in the panel lists.
- `aria-pressed` with no way to toggle it off.
- The no-packages message.

Not fixed: the unit test rebuilds the `/packages` shape from the fixture instead of calling `src/ui/model.js`. `model.js` is CommonJS behind the tracker and the `gh` stub. The E2E covers the real server path.

## Next

The coordinator reviews and merges into `u/integration`. Nothing is pending in this lane.

## Plan check

Package issue still matches: yes
