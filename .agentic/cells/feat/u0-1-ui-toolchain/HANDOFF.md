# HANDOFF: U0.1 UI toolchain (#271)

Attempt 1 parked because the session could not run `npm`. #292 allowed it, and attempt 2 finished the package.

## Done in attempt 2

- `npm --prefix plugins/fleet/ui install` created `package-lock.json`. With the original ranges, `npm audit` reported 6 vulnerabilities (2 critical): tinypool in vitest 2, esbuild in vite 5, and @vitest/mocker. The issue does not pin vite or vitest majors, so I bumped `vite` to ^8.4.0, `vitest` to ^5.1.2 and `@vitejs/plugin-react` to ^6.3.0 (which needs vite 8), and set `engines.node` to >=22.12.0 (what vite 8 requires). After that, `found 0 vulnerabilities`. `eslint` stays on 9 because `eslint-plugin-react@7.37.5` declares peer `eslint ^9.7` at most.
- AC 1: `npm ci && npm test` reported `Tests  1 passed (1)`. With `main.jsx` changed to `createRoot(container).render(null)`, the same command reported `Tests  1 failed (1)` with `Unable to find an element with the text: Fleet`. Then I restored the file.
- The `vite.config.js` comment named a command, which tripped the sv0 text check (`sv0-standards-gate.test.sh`). I reworded it.
- Review (implement+review) found one Important issue: `scripts/tests/v0-gate.test.sh` runs `scripts/test.sh` in 4 copies of the tree, and each copy reran the whole UI pipeline. The fix: `scripts/test.sh` exports `FLEET_TEST_SH_NESTED=1`, a nested run prints `SKIP  ui: nested scripts/test.sh run` instead, and `test-sh.test.sh` clears the variable for its own UI checks. I wrote the tests first, and 3 failed before the fix. I also added a check that a failing `npm ci` runs no later step. Result: `--- 95 checks, 0 failed`.
- Local full-suite runs on darwin-arm64 fail only in the gitleaks tests (`check-secrets.test.sh`, `gate-h-hardening.test.sh`, and `v0-gate.test.sh`, which nests them), with `gitleaks exited 126: Exec format error`. `scripts/check-secrets.sh` only accepts the pinned Linux-x86_64 archive, and it is a forbidden path. The authoritative full run is CI.
- The CI `standards` job (`.github/workflows/standards-checks.yml`, an installed asset outside this lane) runs `bash scripts/test.sh` with no Playwright install, and it failed at `ui: e2e` with `Executable doesn't exist ... chrome-headless-shell`. The `ui` section now has a `browsers` step after `ci`: `npm --prefix plugins/fleet/ui exec -- playwright install chromium`, which does nothing when the browser is cached. I wrote the test first, and 3 failed before the fix. Result: `--- 99 checks, 0 failed`.
- The lint script is clean. `playwright install chromium` is done locally.

## Done in attempt 1 (committed on `feat/u0-1-ui-toolchain`)

- `scripts/tests/test-sh.test.sh`: written first, and it failed on the old tree. It covers the `ui` section with a stub `npm` on `PATH`. It checks that an absent `plugins/fleet/ui/` prints `SKIP` and exits 0, that the steps ci, lint, test, build and e2e all run, that the build gets a `FLEET_UI_OUT` outside the tree, and that each step failing exits non-zero with `FAIL  ui: <step>`. Result: `--- 87 checks, 0 failed`.
- `scripts/test.sh`: adds the `ui` section before the eval tests. If `npm ci` fails, the later steps do not run, and the failure still counts.
- `scripts/check-syntax.sh`: excludes `plugins/fleet/ui/dist/`. `node_modules/` was already excluded. The UI `.js` files pass `node --check` as ESM.
- `.gitignore`: ignores the UI's `node_modules/`, `dist/`, `test-results/`, `playwright-report/`, `blob-report/` and `coverage/`.
- `.github/workflows/ci.yml`: Node 22, an `~/.npm` cache keyed on the UI lockfile, and a step that runs `npm ci` and `playwright install --with-deps chromium` before `bash scripts/test.sh`.
- `plugins/fleet/ui/` contains:
  - `package.json`
  - `vite.config.js`, where the build goes to `$FLEET_UI_OUT` or `dist/`
  - `index.html`
  - `src/main.jsx`, which throws if there is no `#root`
  - `src/main.test.jsx`, which imports `main.jsx` itself and asserts that the text `Fleet` is inside `#root`
  - `eslint.config.js`, with `react/no-danger` set to error
  - `playwright.config.js`, which picks a free loopback port once and shares it with the workers through an env var
  - `e2e/server.js`, which builds to a temp dir and runs `vite preview` on 127.0.0.1
  - `e2e/smoke.spec.js`

## Next

1. In a session that can run npm: `npm --prefix plugins/fleet/ui install`. Commit `package-lock.json`. The version ranges in `package.json` were not checked against the registry, so resolve any peer conflicts first (`@testing-library/react@16` needs `@testing-library/dom`).
2. `npm --prefix plugins/fleet/ui test`. Then empty `main.jsx`'s render and confirm the test fails. Restore it and show both runs in the PR (AC 1).
3. `npx --prefix plugins/fleet/ui playwright install chromium`, then `bash scripts/test.sh` until it ends `ALL PASS`. Never commit `plugins/fleet/ui/dist/`.
4. Open a PR against `development` titled `[READY]: U0.1 …`, with `Closes #271` in the body. Post the `VERIFIED:` stamp for the head sha. Confirm CI `Fixture tests` runs the smoke test (AC 3).
5. Delete `BLOCKER.md`.

## Plan check

Package issue still matches: yes
