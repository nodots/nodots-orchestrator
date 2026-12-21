# HANDOFF: N0.1 — notices to the desktop and ntfy, once per event

## Done

- `plugins/fleet/src/notify.js` (new): `eventsOf(report, state)`, `afterCycle(cfg, store, report, state, { full })`,
  `sendNtfy`, `sendDesktop`, `link`. Keys and exclusions as N-D2; the record is `<stateDir>/notified.json`
  (`atomicWrite`, 0600), one flag per configured channel; pruning only when `full`. ntfy as N-D1: argv only via
  `exec.run`, token on stdin as a `--config -` header line, `--data-raw`, CR/LF stripped from header values, a token
  outside `^[A-Za-z0-9_.-]+$` (or an unset `tokenEnv` variable) is refused as `ok:false` and runs no curl.
  Desktop: `osascript -e 'on run argv' …` on darwin, `notify-send -- <title> <body>` elsewhere; `bins.notifier`
  (`FLEET_NOTIFIER_BIN`) replaces both.
- `plugins/fleet/src/cycle.js`: a `notices(full)` helper and `early(out)` wrapper. Every return after the lock goes
  through `early` (`full: false`) except `locked`; the full cycle calls `notices(true)` after `store.save` and
  `r.streak/r.latched`, before `writeCycle`. Dry runs never call it. A throw inside raises `notice-failed`.
- `plugins/fleet/src/config.js`: `validateNotify` (unknown keys fail; `desktop` bool, default false; `uiUrl` and
  `ntfy.server` http(s) without credentials; `fleetId` non-empty; `topic` `/^[A-Za-z0-9_-]{1,64}$/`; `tokenEnv`
  `/^[A-Z_][A-Z0-9_]*$/`; a block with no channel fails). `c.notify` is absent when the block is.
- `ui/src/alarm-codes.js`: `notice-failed`. Example config, README §Notices, SKILL.md §Notices.
- Tests: `tests/notify.test.sh`, `tests/stubs/ntfy-server.js`, `tests/stubs/notify-recorder.sh`. Early returns
  are driven by a gh wrapper (written in the test) that fails the cycle's own `issue list`.

## Decisions a reviewer should know

- `bins.curl` and `bins.notifier` are added **only when `notify` is configured** (and `notifier` only when
  named). `fleet doctor` (`bin/fleet.js:438`, outside this lane) runs every bin with `--version`; an
  unconditional `notifier: null` broke 9 doctor suites in a local run, and an unconditional `curl` would change
  doctor's output for a config without `notify`.
- `notify.desktop` defaults to `false`: channels are opt-in, so a headless server with only ntfy configured
  does not raise `notice-failed` every cycle.
- The failing test was run first: 67 of 104 checks failed on the pre-change tree.

## Next

- N0.3 removes the `tokenEnv` variable from `workerEnv` (N-D1); not in this lane.
- N0.4 owns the next edit of README/SKILL.md.

## Plan check

Package issue still matches: yes
