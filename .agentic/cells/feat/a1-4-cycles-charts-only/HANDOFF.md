# HANDOFF: A1.4 — The Cycles view shows the charts and nothing else

## Done
- `plugins/fleet/ui/src/views/Cycles.jsx`: kept the heading, the five charts (hover title: cycle id and count), loading, the failed-read error, `no cycle records yet`, and the drop note. Removed the outcome filter, the record list, the detail panel, `recordSections`, `countLines`, `SECTIONS`, `Detail`, `Section`, `PeerCycles`, `summaryLines`, and the `outcome` and `cycle` URL parameters (the view no longer imports `urlState.js`). A peer keeps one line: its cycle records are on its own machine.
- `GET /api/fleets/:id/cycles` and the record files are untouched.

## Tests
Added or rewritten:
- `ui/test/cycles.test.jsx`: five charts and no list, filter or detail; a failed read shows its error and no chart; empty says so.
- `ui/test/url-state-views.test.jsx`: an old link with `outcome` or `cycle` opens the charts, no error, URL unchanged; same in All fleets.
- `ui/e2e/url-state-views.spec.js`: the same old link, in the browser, survives a reload.

Removed or moved to the charts:
- `ui/test/cycles.test.jsx`: list, detail, sections and filter tests removed.
- `ui/test/url-state-views.test.jsx`: filter/selection tests replaced by the two above.
- `ui/test/fleet-of-fleets.test.jsx`: `summaryLines` test removed; the All fleets Cycles test asserts the peer's one-line note.
- `ui/test/drop.test.jsx`: a drop fleet shows its charts.
- `ui/e2e/cycles.spec.js`: list and detail tests removed; chart test asserts no list, filter or detail; layout test no longer checks for elements below the grid.
- `ui/e2e/gate-b0-polish.spec.js`, `gate-lv0-drop.spec.js`, `gate-u1-views.spec.js`, `gate-u3-fleets.spec.js`, `drop.spec.js`, `fleet-of-fleets.spec.js`: moved to the charts and the peer's note.

`bash scripts/test.sh --changed` ended `ALL PASS` (ui: ci, lint, test, build, e2e).

## Next
- #614 (one consolidated Cycles view for All fleets) edits the same file; it goes after this merges.

## Plan check

Package issue still matches: yes
