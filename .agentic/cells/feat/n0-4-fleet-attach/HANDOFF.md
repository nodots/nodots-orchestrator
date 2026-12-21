# HANDOFF: N0.4 — `fleet attach <package>` and the docs for tmux workers

Package: #449 · branch `feat/n0-4-fleet-attach` · base `development`

## Done

- `plugins/fleet/bin/fleet.js`: `attach(pos, flags)` and the `attach` branch in
  `main()`; the usage header lists `fleet attach <package-id | #issue | issue>
  [--config <file>] [--print]`. It loads state (`Store.load`, `src/store.js:70`),
  matches by `id` or by issue (`449` or `#449`), takes the latest `startedAt`,
  requires `terminal.kind === 'tmux'` (a record with no `terminal` predates
  N0.3 and counts as detached) and `isAlive(pid) && sameProcess(pid, procStart)`
  (`src/exec.js:99,128`), then runs `tmux -L <socket> attach -t <target>` with
  inherited stdio and exits with tmux's code. `--print` prints the command.
  Exits: 64 usage or unknown package, 65 detached (the message from the issue),
  66 not alive, 69 tmux does not run, 70 a tmux record with no socket/target.
  The binary is `cfg.bins.tmux`, else `TMUX_BIN`, else `tmux`.
- `plugins/fleet/tests/attach.test.sh` (52 checks), committed first: 30 of 51
  failed before the change (commit 7882180). Fixtures in
  `tests/fixtures/attach/`: `state.json.in` (live tmux record plus an older
  dead one for the same id, a detached record, a record with no terminal, a
  dead pid, a procStart mismatch) and `tmux-stub.sh`, a recording `TMUX_BIN`
  stub. The test copies the stub to its temp dir and chmods it there, so its
  mode in git does not matter. With tmux present, section R makes a real window
  on the test socket and checks the printed target names its pane.
- README.md and SKILL.md: a "Workers in tmux" section (workerTerminal, the
  `fleet` socket, `fleet attach` and its exits, read and reply, the worker
  exits when its last turn ends, `C-b d` detach).

Ran locally: `attach.test.sh` 52/0, `ui-alias.test.sh` 21/0,
`install.test.sh` 106/0. The full `bash scripts/test.sh` is CI's run on the PR.

## Notes

- Bare `fleet --help` exits 64 (no command), unchanged; `fleet help` exits 0.
  Both list `attach`.
- The `attach` usage entry sits last in the header, after `export`:
  `doctor-provenance.test.sh:165` reads the doctor entry as line 12 of
  fleet.js. The first CI run failed on that (and `v0-gate.test.sh` with it,
  since it runs the suite on a copy) when the entry sat after `status`.
- `fleet attach` does not unset `TMUX`, so from inside another tmux, tmux
  refuses the nested attach. The README says so.

## Next

Nothing in scope. A cold session: read the PR's CI run, then stamp.

## Plan check

Package issue still matches: yes
