# HANDOFF: U1.1 — app shell, view registry, summary and Board

## Done

- `plugins/fleet/ui/src/api.js`: the token moves from `location.hash` to
  `sessionStorage` (key `fleet-ui.token`) once, when the module loads, and leaves
  the address bar (other fragment parameters stay). `get(path)`, and
  `send(method, path, body)` with a JSON body and `Content-Type: application/json`.
  Every call sends `Authorization: Bearer`. One fetch per call, no retry. A 401,
  or no stored token, rejects with `EXPIRED` ("session expired: open the URL
  fleet-ui printed"). A path that does not start with `/api/` is refused, so the
  token goes nowhere else.
- `src/App.jsx`: MUI theme, app bar (title, native fleet picker, Dry run and Run
  cycle disabled until U2.1), left nav (`<nav aria-label="Views">`), summary
  tiles counted from `/api/fleets/:id/packages`. Views render as
  `<Component fleet packages />`.
- `src/views/index.js`: the registry of six views. Dependencies, Workers,
  Alarms, Cycles and Config are `placeholder(label)` from `views/Placeholder.jsx`.
  A view package replaces its own entry.
- `src/views/Board.jsx`: the columns Queued, Active, Awaiting review and Merged,
  mapped by `src/columns.js` (`cell:blocked` goes in Active with a `blocked`
  chip; `cell:awaiting-reviewer` and `cell:awaiting-lab` go in Awaiting review
  with their label shown). A package with no known `cell:` label goes in a
  "No column" section, so it is never dropped. Tier and attempt come from the
  newest `dispatches[id]` of `/api/fleets/:id/sessions`.
- `src/styleCache.js`: the server CSP (`default-src 'self'`,
  `plugins/fleet/src/ui/server.js:15-17`) blocks every `<style>` emotion
  injects, so MUI rendered unstyled with console CSP errors. Emotion now writes
  to constructable stylesheets (`document.adoptedStyleSheets`), which CSP does
  not govern. It imports `@emotion/cache`, a dependency of `@emotion/react`
  pinned by the lockfile. `package.json` is outside the lane, so it is not
  declared directly. A browser without constructable stylesheets gets an error
  thrown, never unstyled output.
- Tests: `src/api.test.js`, `src/views/Board.test.jsx`, `src/App.test.jsx`,
  `src/styleCache.test.js`, and `src/main.test.jsx` (updated). E2E:
  `e2e/board.spec.js` starts its own `e2e/server.js`, because Playwright's
  webServer does not pass the printed token URL to a test.

## Next

- U2.1: enable Dry run and Run cycle with `send()`.
- Each view package (Dependencies, Workers, Alarms, Cycles, Config) replaces its
  placeholder in `src/views/index.js` and adds its own file.
- When `package.json` next opens to a package, declare `@emotion/cache` directly.

## Resume notes

- `npm --prefix plugins/fleet/ui ci`, then `test`, `lint` and `e2e` run in seconds.
- Locally on Darwin, `check-secrets.test.sh` and `gate-h-hardening.test.sh` fail
  because the pinned linux_x64 gitleaks exits 126. U-B1 on #270 excuses them
  (see the comment on #275).

## Plan check

Package issue still matches: yes
