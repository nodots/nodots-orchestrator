# HANDOFF: B0.5 (#395) — Brand the UI as "Nodots Agent Fleet"

## Done
- Tests first: `App.test.jsx:50`, `main.test.jsx:34`, `e2e/smoke.spec.js:9` now expect the new name. Before the source change, `bash scripts/test.sh` was red on exactly these three (vitest assertions for the heading in App and main, Playwright `toHaveTitle` in smoke).
- `plugins/fleet/ui/src/App.jsx:214`: the app bar `h1` reads `Nodots Agent Fleet`.
- `plugins/fleet/ui/index.html:6`: `<title>Nodots Agent Fleet</title>`.
- The fleet picker keeps its `Fleet` label (`App.jsx:220`); combobox queries by name `Fleet` are unchanged.
- Smoke e2e also asserts the page title and the heading with `exact: true`.

## Verified
`bash scripts/test.sh` ends `ALL PASS` on the change (ui: ci, browsers, lint, test, build, e2e all PASS; evals all PASS).

## Next
- Commit, push, open the `[READY]: B0.5` PR against `development` with `Closes #395`.
- Stamp `VERIFIED:` on the PR for the final head sha.

## Not done / out of scope
- Logo, favicon, brand colors (per the issue).

## Plan check

Package issue still matches: yes
