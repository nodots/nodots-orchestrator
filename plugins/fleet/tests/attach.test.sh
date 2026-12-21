#!/usr/bin/env bash
# `fleet attach <package-id | #issue | issue>` (N0.4): resolve a package to its
# live tmux worker's target and attach to it, or refuse with the reason.
#
# What is proved:
#   A. --print, by package id, by issue and by #issue, prints
#      `tmux -L <socket> attach -t <target>` for the live tmux record and runs
#      no tmux. Of two records for one id, the latest startedAt wins.
#   B. refusals, none of which runs tmux: an unknown id or issue exits 64; a
#      detached record (or one from before workerTerminal, with no terminal)
#      exits 65 with the message; a dead pid exits 66; a live pid whose
#      procStart does not match exits 66. Bad arguments exit 64.
#   C. without --print, tmux runs once as `-L <socket> attach -t <target>`, and
#      fleet exits with tmux's exit code.
#   D. `fleet --help` lists attach.
#   R. with tmux present: a real window on the test socket. The printed target
#      names that window's pane, whose pid is the record's (N-D6: SKIP without
#      tmux, a failure when CI is set).
#
# The live sleep, the tmux server and its pane are registered in
# $FLEET_TEST_PIDDIR; cleanup reaps them, kills the server and removes its
# socket (T0.2).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
FIX="$HERE/fixtures/attach"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="fleet-attach-test-$$"

# --- reaping (T0.2) ------------------------------------------------------------
# Every process this test starts (the live sleep, the tmux server, its pane) is
# registered in $FLEET_TEST_PIDDIR as a file <pid> holding its `ps -o lstart=`.
# scripts/test.sh sets the directory and fails the run on a registered process
# left alive or a socket left in TMUX_TMPDIR. Run alone, the test registers
# under its own $TMP.
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
register_pid() { # <pid>
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
# registered_live <pid file> — alive, not a zombie, and the process that registered.
registered_live() {
  local pid=${1##*/} st want
  st=$(ps -o stat= -p "$pid" 2> /dev/null); st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ] || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "$pid" 2> /dev/null)" = "$want" ]
}
# reap_registered — SIGTERM each registered process alive, wait up to 5 s, SIGKILL the rest.
reap_registered() {
  local f i=0 live=() still
  for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && live+=("$f"); done
  for f in ${live[@]+"${live[@]}"}; do kill -TERM "${f##*/}" 2> /dev/null; done
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 50 ]; do
    sleep 0.1; i=$((i + 1))
    still=()
    for f in "${live[@]}"; do registered_live "$f" && still+=("$f"); done
    live=(${still[@]+"${still[@]}"})
  done
  for f in ${live[@]+"${live[@]}"}; do kill -KILL "${f##*/}" 2> /dev/null; done
}
cleanup() {
  reap_registered
  if command -v tmux > /dev/null 2>&1; then
    env -u TMUX tmux -f /dev/null -L "$SOCK" kill-server 2> /dev/null
    rm -f "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/$SOCK"
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

# A detached config: loadConfig runs no tmux for it, so the stub's record
# holds only what attach runs.
cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/wt", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN"
}
JSON
export FLEET_CONFIG="$TMP/fleet.config.json"
# The stub runs from a copy, so its mode in git does not matter.
cp "$FIX/tmux-stub.sh" "$TMP/tmux-stub.sh" && chmod 0755 "$TMP/tmux-stub.sh"
export TMUX_BIN="$TMP/tmux-stub.sh"
export ATTACH_TMUX_REC="$TMP/tmux.rec"

sleep 300 > /dev/null 2>&1 & LIVE_PID=$!
register_pid "$LIVE_PID"
sleep 0 & DEAD_PID=$!; wait "$DEAD_PID" 2>/dev/null
start_of() { node -e "console.log(require('$FLEET_DIR/src/exec').processStart(Number(process.argv[1])))" "$1"; }
LIVE_START=$(start_of "$LIVE_PID")
assert_nonempty "$LIVE_START" "the live pid's start time is read"

write_state() { # <pid> <procStart> <socket> <target>
  mkdir -p "$TMP/state"
  sed -e "s|@LIVE_PID@|$1|g" -e "s|@LIVE_START@|$2|g" -e "s|@DEAD_PID@|$DEAD_PID|g" \
      -e "s|@SOCKET@|$3|g" -e "s|@TARGET@|$4|g" "$FIX/state.json.in" > "$TMP/state/state.json"
}
write_state "$LIVE_PID" "$LIVE_START" "fleet" "fleet-abc:2"

attach() { # <args...>; sets OUT, ERR, RC
  : > "$ATTACH_TMUX_REC"
  OUT=$(node "$FLEET" attach "$@" 2>"$TMP/err"); RC=$?
  ERR=$(cat "$TMP/err")
}
REC_EMPTY() { assert_empty "$(cat "$ATTACH_TMUX_REC")" "$1: tmux did not run"; }

# --- A. --print ---------------------------------------------------------------------
for arg in N9.1 11 '#11'; do
  attach "$arg" --print
  assert_eq 0 "$RC" "attach $arg --print exits 0"
  assert_eq "tmux -L fleet attach -t fleet-abc:2" "$OUT" "attach $arg --print prints the attach command of the latest record"
  REC_EMPTY "attach $arg --print"
done
attach --print N9.1 --config "$FLEET_CONFIG"
assert_eq "tmux -L fleet attach -t fleet-abc:2" "$OUT" "--print and --config before or after the package"

# --- B. refusals ----------------------------------------------------------------------
attach N9.9 --print
assert_eq 64 "$RC" "an unknown package id exits 64"
assert_contains "$ERR" "N9.9" "the unknown id is named"
REC_EMPTY "unknown id"
attach 99 --print
assert_eq 64 "$RC" "an unknown issue exits 64"
REC_EMPTY "unknown issue"

for args in "N9.2" "N9.2 --print" "#12"; do
  attach $args
  assert_eq 65 "$RC" "a detached record exits 65 ($args)"
  assert_contains "$ERR" 'N9.2 was launched detached; set workerTerminal: "tmux" for new launches' "a detached record names the reason ($args)"
  REC_EMPTY "detached ($args)"
done
attach N9.6
assert_eq 65 "$RC" "a record with no terminal (before workerTerminal) exits 65"
assert_contains "$ERR" 'N9.6 was launched detached' "a record with no terminal is detached"
REC_EMPTY "no terminal"

attach N9.3
assert_eq 66 "$RC" "a dead pid exits 66"
assert_contains "$ERR" "N9.3" "a dead pid names the package"
REC_EMPTY "dead pid"
attach 14 --print
assert_eq 66 "$RC" "a live pid whose procStart does not match exits 66"
REC_EMPTY "procStart mismatch"

attach
assert_eq 64 "$RC" "no package exits 64"
assert_contains "$ERR" "usage: fleet attach" "no package prints the usage"
attach N9.1 N9.2
assert_eq 64 "$RC" "two packages exit 64"
attach N9.1 --pritn
assert_eq 64 "$RC" "an unknown option exits 64"
assert_contains "$ERR" "--pritn" "the unknown option is named"
REC_EMPTY "bad arguments"

# --- C. attach runs tmux ----------------------------------------------------------------
attach '#11'
assert_eq 0 "$RC" "attach exits with tmux's code (0)"
assert_eq "-L fleet attach -t fleet-abc:2" "$(cat "$ATTACH_TMUX_REC")" "attach runs tmux -L <socket> attach -t <target>, once"
ATTACH_TMUX_EXIT=3 attach N9.1
assert_eq 3 "$RC" "attach exits with tmux's code (3)"
TMUX_BIN="$TMP/no-such-tmux" attach N9.1
assert_eq 69 "$RC" "a tmux that does not run exits 69"
assert_contains "$ERR" "$TMP/no-such-tmux" "the missing binary is named"

# --- D. usage -----------------------------------------------------------------------------
# Bare `fleet --help` is the usage with no command (64, unchanged); `fleet help` is 0.
HELP=$(node "$FLEET" --help 2>&1)
assert_contains "$HELP" "fleet attach <package-id | #issue | issue> [--config <file>] [--print]" "fleet --help lists attach"
HELP=$(node "$FLEET" help 2>&1); HELP_RC=$?
assert_eq 0 "$HELP_RC" "fleet help exits 0"
assert_contains "$HELP" "fleet attach <package-id | #issue | issue>" "fleet help lists attach"

# --- R. a real window ------------------------------------------------------------------------
if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP attach real window: tmux not found\n'
  finish
fi
tx() { env -u TMUX -u TMUX_PANE tmux -f /dev/null -L "$SOCK" "$@"; }
WIN=$(tx new-session -d -s attach-test -n N9.1 -P -F '#{pane_pid} #{session_name}:#{window_index}' -- sleep 300)
PANE_PID=${WIN%% *}; TARGET=${WIN#* }
register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
register_pid "$PANE_PID"
assert_nonempty "$PANE_PID" "a real window on the test socket"
write_state "$PANE_PID" "$(start_of "$PANE_PID")" "$SOCK" "$TARGET"
attach N9.1 --print
assert_eq 0 "$RC" "attach --print against a real window exits 0"
assert_eq "tmux -L $SOCK attach -t $TARGET" "$OUT" "the printed command names the test socket and the window"
assert_eq "$PANE_PID" "$(tx display-message -p -t "$TARGET" '#{pane_pid}')" "the printed target is the worker's pane"
REC_EMPTY "real window --print"

finish
