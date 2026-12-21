#!/usr/bin/env bash
# fleet-worker-tty lifecycle (T0.1, T-D8): the relay exits within 10 s, with
# the exit file written, when its pane hangs up or it is signaled; Ctrl-D under
# a TTY does not end it.
#
# The child is a small inline node script ($TMP/child.js), not the stream-json
# stub: it must ignore SIGTERM or SIGHUP on demand, which no stub mode does. It
# writes its pid, prints an init event, records each stdin line, and never ends
# a turn, so the relay never closes its stdin.
#
# What is proved:
#   K. tmux kill-server under a running relay: relay and child are gone within
#      10 s; the exit file holds 129 (128 + SIGHUP, the child's death by the
#      hangup's SIGHUP, or the relay's SIGKILL after the grace period).
#   W. tmux kill-window, with the server and another window still up: the same.
#   I. kill-server with a child that ignores SIGHUP and SIGTERM: the child is
#      SIGKILLed after the grace period; gone within 10 s; exit file 129.
#   S. SIGTERM to a relay whose child ignores SIGTERM: the child is SIGKILLed
#      after the grace period (default 5000 ms); the relay exits 143; exit file
#      143; no process from the test remains.
#   D. Ctrl-D in a pty leaves the relay and its child running; a line typed
#      after it is still sent.
#
# Needs tmux and python3. Without either: SKIP, and a failure when CI is set.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
RELAY="$FLEET_DIR/bin/fleet-worker-tty.js"
NODE=$(command -v node)

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="relay-hangup-$$"
# The socket goes under $TMP, so the trap's rm removes it with the rest.
export TMUX_TMPDIR="$TMP"
unset TMUX
SOCKFILE="$TMP/tmux-$(id -u)/$SOCK"
tx() { tmux -f /dev/null -L "$SOCK" "$@"; }
cleanup() {
  command -v tmux > /dev/null 2>&1 && tx kill-server 2> /dev/null
  # every process this test started carries a path under $TMP in its argv
  pkill -9 -f "$TMP/" 2> /dev/null
  rm -f "$SOCKFILE"
  rm -rf "$TMP"
}
trap cleanup EXIT

for bin in tmux python3; do
  if ! command -v "$bin" > /dev/null 2>&1; then
    if [ -n "${CI:-}" ]; then _fail "$bin is installed" "CI is set and $bin is not found"; finish; fi
    printf 'SKIP relay-hangup: %s not found\n' "$bin"
    finish
  fi
done

cat > "$TMP/child.js" <<'EOF'
// child.js <dir> [signal to ignore...]
const fs = require('fs');
const [dir, ...ignore] = process.argv.slice(2);
for (const s of ignore) process.on(s, () => fs.appendFileSync(`${dir}/child.signals`, `${s}\n`));
fs.writeFileSync(`${dir}/child.pid`, String(process.pid));
process.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', model: 'm', cwd: process.cwd() })}\n`);
process.stdin.on('data', (d) => fs.appendFileSync(`${dir}/child.stdin`, d));
setInterval(() => {}, 1000);
EOF

# setup <case dir> — prompt and env file
setup() {
  mkdir -p "$1"
  printf 'hello' > "$1/prompt"
  printf '{}' > "$1/env.json"
}
relay_argv() { # <case dir> [ignore...]
  local d=$1; shift
  printf '%s\0' "$NODE" "$RELAY" --log "$d/log" --exit "$d/exit" --prompt-file "$d/prompt" \
    --env-file "$d/env.json" --cwd "$TMP" -- "$NODE" "$TMP/child.js" "$d" "$@"
}
alive() { kill -0 "$1" 2> /dev/null && [ "$(ps -o stat= -p "$1" | cut -c1)" != Z ]; }
# wait_gone <pid> <timeout s> — 0 when the pid is gone (or a zombie) in time
wait_gone() {
  local i=0 limit=$(($2 * 10))
  while alive "$1"; do
    [ "$i" -ge "$limit" ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}
json() { node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(eval(process.argv[2]))' "$1" "$2"; }
leftovers() { pgrep -f "$1/" | tr '\n' ' '; }

# tmux_case <label> <case dir> <kill command> [ignore...]
tmux_case() {
  local label=$1 d=$2 kill=$3; shift 3
  setup "$d"
  local argv=()
  while IFS= read -r -d '' a; do argv+=("$a"); done < <(relay_argv "$d" "$@")
  # A relay that dies of an uncaught exception has no terminal left to print
  # it on; a report in the case dir keeps its stack for the failure output.
  local diag="NODE_OPTIONS=--report-uncaught-exception --report-directory=$d"
  if [ "$kill" = kill-window ]; then
    tx new-session -d -s keep -x 80 -y 24 cat
    tx new-window -d -t keep: -n relay -e "$diag" "${argv[@]}"
    local target=keep:relay
  else
    tx new-session -d -s relay -x 80 -y 24 -e "$diag" "${argv[@]}"
    local target=relay:
  fi
  wait_for_file "$d/child.pid" 10
  local rpid cpid
  rpid=$(tx display -p -t "$target" '#{pane_pid}')
  cpid=$(cat "$d/child.pid" 2> /dev/null)
  assert_nonempty "$cpid" "$label: the child started"
  assert_eq "$rpid" "$(ps -o ppid= -p "$cpid" | tr -d ' ')" "$label: the pane runs the relay, the relay runs the child"
  wait_for_file "$d/child.stdin" 5
  if [ "$kill" = kill-window ]; then tx kill-window -t "$target"; else tx kill-server; fi
  if wait_gone "$rpid" 10; then _pass "$label: the relay is gone within 10 s"; else
    _fail "$label: the relay is gone within 10 s" "$(ps -o pid,stat,tty,command -p "$rpid" | cut -c1-120)"; fi
  if wait_gone "$cpid" 1; then _pass "$label: the child is gone"; else
    _fail "$label: the child is gone" "$(ps -o pid,stat,command -p "$cpid" | cut -c1-120)"; fi
  local code; code=$(cat "$d/exit" 2> /dev/null)
  if [ "$code" = 129 ]; then _pass "$label: the exit file holds 129"; else
    local why="expected [129], got [$code]; relay log: $(tr '\n' '|' < "$d/log" 2> /dev/null)" r
    for r in "$d"/report.*.json; do
      [ -f "$r" ] && why="$why; uncaught: $(json "$r" 'r.javascriptStack.message + " | " + r.javascriptStack.stack.join(" | ")')"
    done
    _fail "$label: the exit file holds 129" "$why"
  fi
  if [ "$kill" = kill-window ]; then
    assert_eq "keep" "$(tx list-sessions -F '#{session_name}' 2> /dev/null)" "$label: the server and the other window are still up"
    tx kill-server
  fi
  kill -9 "$rpid" "$cpid" 2> /dev/null
  assert_empty "$(leftovers "$d")" "$label: no process from the case remains"
}

echo "K. tmux kill-server under a running relay"
tmux_case K "$TMP/k" kill-server

echo "W. tmux kill-window under a running relay"
tmux_case W "$TMP/w" kill-window

echo "I. kill-server with a child that ignores SIGHUP and SIGTERM"
tmux_case I "$TMP/i" kill-server SIGHUP SIGTERM

echo "S. SIGTERM to a relay whose child ignores SIGTERM"
d="$TMP/s"
setup "$d"
argv=()
while IFS= read -r -d '' a; do argv+=("$a"); done < <(relay_argv "$d" SIGTERM)
( exec "${argv[@]}" < /dev/null > "$d/out" 2>&1 ) &
rpid=$!
wait_for_file "$d/child.stdin" 10
cpid=$(cat "$d/child.pid" 2> /dev/null)
assert_nonempty "$cpid" "S: the child started"
t0=$(date +%s)
kill -TERM "$rpid"
sleep 2
if alive "$cpid"; then _pass "S: the child outlives SIGTERM for the grace period"; else _fail "S: the child outlives SIGTERM for the grace period"; fi
if wait_gone "$rpid" 10; then _pass "S: the relay is gone within 10 s"; else
  _fail "S: the relay is gone within 10 s" "$(ps -o pid,stat,command -p "$rpid" | cut -c1-120)"
  kill -9 "$rpid" "$cpid" 2> /dev/null
fi
wait "$rpid"; rc=$?
elapsed=$(($(date +%s) - t0))
assert_eq 143 "$rc" "S: the relay exits 143"
assert_eq 143 "$(cat "$d/exit" 2> /dev/null)" "S: the exit file holds 143"
assert_eq SIGTERM "$(cat "$d/child.signals" 2> /dev/null)" "S: the child got SIGTERM"
if [ "$elapsed" -ge 4 ] && [ "$elapsed" -le 10 ]; then _pass "S: the relay ended after the 5 s grace period (${elapsed} s)"; else
  _fail "S: the relay ended after the 5 s grace period" "elapsed ${elapsed} s"; fi
if wait_gone "$cpid" 2; then _pass "S: the child was killed"; else _fail "S: the child was killed" "$(ps -o pid,stat,command -p "$cpid" | cut -c1-120)"; fi
assert_empty "$(leftovers "$d")" "S: no process from the test remains"

echo "D. Ctrl-D under a TTY does not end the worker"
cat > "$TMP/drive_ctrl_d.py" <<'EOF'
import os, pty, select, signal, sys, time
stdin_rec = sys.argv[1]
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])
buf = b''
def pump(pred, t):
    global buf
    end = time.time() + t
    while not pred() and time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                d = os.read(fd, 4096)
            except OSError:
                return
            if not d:
                return
            buf += d
def rec():
    try:
        with open(stdin_rec, 'rb') as f:
            return f.read()
    except OSError:
        return b''
pump(lambda: b'> ' in buf and b'hello' in rec(), 10)
os.write(fd, b'\x04')
pump(lambda: False, 1.5)
alive = os.waitpid(pid, os.WNOHANG)[0] == 0
os.write(fd, b'after ctrl-d\r')
pump(lambda: b'after ctrl-d' in rec(), 5)
sent = b'after ctrl-d' in rec()
if alive:
    os.kill(pid, signal.SIGTERM)
pump(lambda: False, 8)
_, st = os.waitpid(pid, 0)
print('alive_after_ctrl_d=%s sent_after_ctrl_d=%s exit=%d' % (alive, sent, os.waitstatus_to_exitcode(st)))
EOF
d="$TMP/d"
setup "$d"
argv=()
while IFS= read -r -d '' a; do argv+=("$a"); done < <(relay_argv "$d")
out=$(python3 -I "$TMP/drive_ctrl_d.py" "$d/child.stdin" "${argv[@]}" 2>&1)
assert_contains "$out" "alive_after_ctrl_d=True" "D: the relay is still running after Ctrl-D"
assert_contains "$out" "sent_after_ctrl_d=True" "D: a line typed after Ctrl-D is sent"
assert_contains "$out" "exit=143" "D: SIGTERM then ends it with 143"
cpid=$(cat "$d/child.pid" 2> /dev/null)
if [ -n "$cpid" ] && wait_gone "$cpid" 2; then _pass "D: the child is gone after the relay"; else _fail "D: the child is gone after the relay"; fi
assert_empty "$(leftovers "$d")" "D: no process from the case remains"

finish
