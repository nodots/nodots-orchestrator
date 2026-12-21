# HANDOFF: T0.2 — tests reap what they start; the suite fails on a leak

## Done

- `scripts/test.sh`: before the fixture stage it makes a per-run root
  `/tmp/fts.XXXXXX` (every run, nested or not, makes its own), prints
  `run root: <root>`, and exports `TMUX_TMPDIR=<root>/tmux` and
  `FLEET_TEST_PIDDIR=<root>/pids`. `leak_check` runs after every fixture test,
  every eval test and the ui stage: a registered pid (file `<pid>` holding
  `ps -o lstart=`, so a reused pid is not matched) still alive after a 2 s
  settle is named (`FAIL  <test> left process <pid> running: <command>`),
  SIGTERMed, SIGKILLed after 3 s, and fails the run; each file under
  `<root>/tmux` is named (`FAIL  <test> left tmux socket <path>`), its server
  killed with `tmux -S <path> kill-server`, removed, and fails the run. An EXIT
  trap reaps and removes the root.
- `plugins/fleet/tests/stubs/claude-stream.js`: registers itself when
  `FLEET_TEST_PIDDIR` is set; a hold in progress ends when stdin closes (the
  result is still written, then exit 0); SIGHUP in sigterm-record is recorded
  and exits 129; it exits 129 when its parent pid changes. Header lists it.
- The four tests (`worker-tty`, `launch-tmux`, `attach`, `gate-nv0`) register
  every relay, server, tmux server and pane pid they start; `cleanup` SIGTERMs
  every registered live pid, waits up to 5 s, SIGKILLs the rest, runs
  `kill-server`, and removes the socket file. Run alone, a test uses
  `$TMP/pids`. `worker-tty` gains section X for the stub's added exits.
- `scripts/tests/test-sh.test.sh`: a seeded leaking process, a seeded tmux
  socket (a real server when tmux is installed), an unregistered process outside
  the root left alive, the root removed, a nested run's own root, and two
  concurrent runs where one leaks and the other holds a registered process.

## Evidence so far

- `bash scripts/tests/test-sh.test.sh` before the runner change: 6 failed;
  after: `--- 134 checks, 0 failed`.
- Standalone: worker-tty 63/0, launch-tmux 55/0, attach 52/0, gate-nv0 103/0.
- Section X of worker-tty was written after the stub change, so it was not
  seen failing against the old stub. Ad-hoc shell commands were denied in this
  session, so the old stub could not be run against it.
- The full suite is CI's run (Standards checks workflow); see the VERIFIED stamp.

## Next

Wait for CI on the PR; stamp VERIFIED against that run.

## Plan check

Package issue still matches: yes
