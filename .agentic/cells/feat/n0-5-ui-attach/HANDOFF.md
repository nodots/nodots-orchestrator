# HANDOFF: N0.5 (#450): a tmux worker's attach command on the Workers view

## Done

- `plugins/fleet/ui/src/views/Workers.jsx`: `attachCommand(session, readOnly)`
  returns `fleet attach <id>` only when the session's `terminal.kind` is `tmux`,
  its status is launching or running, it is alive, and the fleet is not a drop
  fleet. `SessionBlock` renders `AttachLine` under the dispatch history:
  the command in monospace, an MUI `IconButton` that writes it with
  `navigator.clipboard.writeText` (shows `copied`, or `copy failed: <message>`),
  and the tmux target as secondary text. `WorkerCard` passes `readOnly` down.
- No copy-to-clipboard control existed under `ui/src/components/`
  (`grep -rniE "clipboard|ContentCopy" plugins/fleet/ui/src` found nothing),
  so `AttachLine` is local. The copy glyph is an inline `SvgIcon`, because the UI
  depends on `@mui/material` only and `package.json` is out of the lane.
- `plugins/fleet/ui/e2e/server.js`: `FLEET_E2E_SETUP` names the setup script;
  unset, it runs `tests/fixtures/ui/setup.sh` as before.
- `plugins/fleet/tests/fixtures/ui-tmux/setup.sh`: runs `../ui/setup.sh`, then
  adds a tmux `terminal` record to sessions 12 (running) and 13 (closed).
  `fleet.config.json` keeps `workerTerminal: detached`, since a tmux config makes
  `src/config.js` run `tmux -V` at load.
- Tests: `ui/test/workers-tmux.test.jsx` (9 cases), `ui/e2e/workers-tmux.spec.js`
  (3 cases).

## Evidence

- Failing first: a `bash scripts/test.sh` run on commit "N0.5: workers-tmux tests,
  failing first", before the view change: vitest `3 failed | 254 passed`, all
  three in `workers-tmux.test.jsx` on the missing `fleet attach P1.2`;
  Playwright `2 failed, 101 passed`, both in `workers-tmux.spec.js`. Everything
  else passed.
- After the change: vitest on workers-tmux, workers, drop and stop: 40 passed;
  Playwright workers-tmux, workers and drop specs: 13 passed; `eslint .` clean.
- The full `bash scripts/test.sh` runs in CI (Standards checks workflow); the
  `VERIFIED` stamp on the PR cites that run.

## Next

Nothing in this package. `fleet attach` itself is another package's work: no
such subcommand exists in `plugins/fleet/bin` yet; this view only shows it.

## Plan check

Package issue still matches: yes
