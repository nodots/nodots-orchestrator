# HANDOFF: UV1 — each view shows the fixture fleet in a browser

## Done
- `plugins/fleet/ui/e2e/gate-u1-views.spec.js`: sets up `tests/fixtures/ui/setup.sh` in a temp dir, builds the UI to a temp dir, starts `bin/fleet-ui.js` on the fixture config with the fixture's stub `gh` and `tests/fixtures/uv1/doctor-stub.js` as `FLEET_UI_FLEET_BIN`, opens the printed URL, and runs assertions 1-7 from #281.
- `plugins/fleet/tests/fixtures/uv1/`: `expected.json` and `critical-path.json` (fixed answers written out by hand from the fixture), `doctor-stub.js`.
- Attempt 2 fixed a deterministic red in assertion 7. The spec called `request.headerValue()` in the last test on requests whose pages had already closed ("Target page, context or browser has been closed"). The request listener now records the method, URL and `headers().authorization` when each request is sent.
- Mutation check: with `critical-path.json` changed to `P1.3 → P1.7 → P1.8`, assertion 2 failed. The file was then restored.
- `npm --prefix plugins/fleet/ui run e2e -- gate-u1-views`: 7 passed.

## Next
- Review and merge. Phase 2 (#282) is gated on this.
- A cold session needs `npm --prefix plugins/fleet/ui ci` before the e2e command; the worktree had no `node_modules`.

## Plan check

Package issue still matches: yes
