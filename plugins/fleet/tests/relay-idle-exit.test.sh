#!/usr/bin/env bash
# fleet-worker-tty idle exit (F0.3, F-D5): a claude that has ended its last turn
# but stays up (a background task or a scheduled wakeup pending) is ended
# FLEET_RELAY_IDLE_EXIT_MS after its last event, and the exit file says how the
# last turn ended, never 128 + signal. `fleet status` shows the last result.
#
# The relay cases run tests/fixtures/relay-idle-exit/child.js, which answers
# the prompt with one result and then does what its scenario says.
#
# What is proved:
#   A. success result, child stays up: ended after the idle time; exit file 0;
#      the relay exits 0; the log names the idle end; <exit>.result holds an
#      ISO time.
#   B. error result, child stays up: exit file 1.
#   G. success result, child ignores SIGTERM: SIGKILLed after the grace; exit
#      file 0, not 137.
#   X. child exits 7 by itself 300 ms after its result: exit file 7; no idle
#      line in the log.
#   T. child emits an event every 300 ms after its result for 1.8 s, then a
#      second result: still up at 1.5 s; ended after; exit file 0.
#   M. an assistant event after the last result, then nothing: exit file 1.
#   U. FLEET_RELAY_IDLE_EXIT_MS that is not a number: exit 64, no child.
#   C. through `fleet cycle --apply` with workerTerminal tmux: a stub that
#      pushes BLOCKER.md, ends its turn and stays up is reaped parked by the
#      cycle after the idle time. `fleet status` prints `last result <time>`
#      and --json carries lastResultAt.
#
# C needs tmux. Without it: C is SKIPped, and fails when CI is set.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
RELAY="$FLEET_DIR/bin/fleet-worker-tty.js"
FLEET="$FLEET_DIR/bin/fleet.js"
CHILD="$HERE/fixtures/relay-idle-exit/child.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
NODE=$(command -v node)

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="relay-idle-$$"
export FLEET_TMUX_SOCKET="$SOCK"
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
register_pid() {
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
cleanup() {
  if command -v tmux > /dev/null 2>&1; then
    env -u TMUX tmux -f /dev/null -L "$SOCK" kill-server 2> /dev/null
    rm -f "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/$SOCK"
  fi
  # every process the relay cases started carries a path under $TMP in its argv
  pkill -9 -f "$TMP/" 2> /dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

alive() { kill -0 "$1" 2> /dev/null && [ "$(ps -o stat= -p "$1" | cut -c1)" != Z ]; }
wait_gone() { # <pid> <timeout s>
  local i=0 limit=$(($2 * 10))
  while alive "$1"; do
    [ "$i" -ge "$limit" ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}

# start <case dir> <scenario> — runs the relay in the background; sets RPID
start() {
  local d=$1
  mkdir -p "$d"
  printf 'hello' > "$d/prompt"
  printf '{}' > "$d/env.json"
  ( exec "$NODE" "$RELAY" --log "$d/log" --exit "$d/exit" --prompt-file "$d/prompt" \
      --env-file "$d/env.json" --cwd "$TMP" -- "$NODE" "$CHILD" "$d" "$2" < /dev/null > "$d/out" 2>&1 ) &
  RPID=$!
}
# end <label> <case dir> <timeout s> — waits for the relay; sets RC
end() {
  if wait_gone "$RPID" "$3"; then _pass "$1: the relay has ended within $3 s"; else
    _fail "$1: the relay has ended within $3 s" "log: $(tr '\n' '|' < "$2/log" 2> /dev/null)"
    kill -9 "$RPID" 2> /dev/null
  fi
  wait "$RPID"; RC=$?
  local cpid; cpid=$(cat "$2/child.pid" 2> /dev/null)
  if [ -n "$cpid" ] && wait_gone "$cpid" 2; then _pass "$1: the child is gone"; else _fail "$1: the child is gone" "pid [$cpid]"; fi
}
IDLE_LINE='fleet-worker-tty: claude idle 500 ms after its last event; ending it'

export FLEET_RELAY_IDLE_EXIT_MS=500 FLEET_RELAY_KILL_GRACE_MS=300

echo "A. success result, then the child stays up"
d="$TMP/a"; start "$d" success; end A "$d" 8
assert_eq 0 "$RC" "A: the relay exits 0"
assert_eq 0 "$(cat "$d/exit" 2> /dev/null)" "A: the exit file holds 0"
assert_contains "$(cat "$d/log" 2> /dev/null)" "$IDLE_LINE" "A: the log names the idle end"
assert_file "$d/child.pid" "A: the child ran"
[ -f "$d/stdin.closed" ] && _pass "A: the relay closed the child's stdin on the result" || _fail "A: the relay closed the child's stdin on the result"
R=$(cat "$d/exit.result" 2> /dev/null)
if [[ "$R" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$ ]]; then _pass "A: <exit>.result holds an ISO time"; else _fail "A: <exit>.result holds an ISO time" "got [$R]"; fi
assert_eq 1 "$(wc -l < "$d/exit.result" 2> /dev/null | tr -d ' ')" "A: <exit>.result is one line"
assert_eq "no" "$([ -e "$d/exit.result.tmp" ] && echo yes || echo no)" "A: no <exit>.result.tmp is left"

echo "B. error result, then the child stays up"
d="$TMP/b"; start "$d" error; end B "$d" 8
assert_eq 1 "$(cat "$d/exit" 2> /dev/null)" "B: the exit file holds 1"
assert_eq 1 "$RC" "B: the relay exits 1"

echo "G. success result, the child ignores SIGTERM"
d="$TMP/g"; start "$d" ignore-term; end G "$d" 8
assert_eq 0 "$(cat "$d/exit" 2> /dev/null)" "G: the exit file holds 0, not 137"
assert_eq SIGTERM "$(cat "$d/child.signals" 2> /dev/null)" "G: the child got SIGTERM first"
assert_contains "$(cat "$d/log" 2> /dev/null)" "sending SIGKILL" "G: the relay SIGKILLed it after the grace"

echo "X. the child exits by itself after its result"
d="$TMP/x"; start "$d" exit-after:7; end X "$d" 8
assert_eq 7 "$(cat "$d/exit" 2> /dev/null)" "X: the exit file holds the child's own code"
assert_eq 7 "$RC" "X: the relay exits 7"
assert_not_contains "$(cat "$d/log" 2> /dev/null)" "idle" "X: the idle timer did not fire"

echo "T. events every 300 ms after the result"
d="$TMP/t"; t0=$(node -e 'console.log(Date.now())'); start "$d" tick
sleep 1.5
if alive "$RPID"; then _pass "T: the relay is up while the child emits"; else _fail "T: the relay is up while the child emits" "log: $(tr '\n' '|' < "$d/log" 2> /dev/null)"; fi
end T "$d" 8
assert_file "$d/ticks.done" "T: the child emitted all its events"
assert_eq 0 "$(cat "$d/exit" 2> /dev/null)" "T: the exit file holds 0 (the last event is a success result)"
el=$(( $(node -e 'console.log(Date.now())') - t0 ))
if [ "$el" -ge 2300 ] && [ "$el" -le 6000 ]; then _pass "T: ended after the last event plus the idle time (${el} ms)"; else _fail "T: ended after the last event plus the idle time, within 6 s" "${el} ms"; fi

echo "M. an assistant event after the last result"
d="$TMP/m"; start "$d" assistant-after; end M "$d" 8
assert_eq 1 "$(cat "$d/exit" 2> /dev/null)" "M: the exit file holds 1 (killed mid-turn)"

echo "U. a FLEET_RELAY_IDLE_EXIT_MS that is not a number"
d="$TMP/u"; mkdir -p "$d"; printf 'hello' > "$d/prompt"; printf '{}' > "$d/env.json"
# In the background: a relay that ignores the variable would run the child
# for good, and the case must fail, not hang.
( FLEET_RELAY_IDLE_EXIT_MS=soon exec "$NODE" "$RELAY" --log "$d/log" --exit "$d/exit" --prompt-file "$d/prompt" \
  --env-file "$d/env.json" --cwd "$TMP" -- "$NODE" "$CHILD" "$d" success < /dev/null > "$d/out" 2>&1 ) &
RPID=$!
wait_gone "$RPID" 5 || kill -9 "$RPID" 2> /dev/null
wait "$RPID"; rc=$?
assert_eq 64 "$rc" "U: exit 64"
assert_contains "$(cat "$d/out")" "FLEET_RELAY_IDLE_EXIT_MS" "U: the usage line names the variable"
assert_eq "no no" "$([ -e "$d/child.pid" ] && echo yes || echo no) $([ -e "$d/log" ] && echo yes || echo no)" "U: no child started and no log written"

# --- C. through fleet cycle ------------------------------------------------------
echo "C. a tmux worker that parks and stays up is reaped parked"
if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found"; finish; fi
  printf 'SKIP relay-idle-exit C: tmux not found\n'
  finish
fi
unset FLEET_RELAY_KILL_GRACE_MS
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2> /dev/null
git -C "$TMP/clone" checkout -q -b main 2> /dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

STUB="$TMP/stub"; REC="$TMP/rec"; mkdir -p "$STUB" "$TMP/gh" "$REC"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
printf '#!/usr/bin/env bash\nexec node "%s/stubs/claude-stream.js" "$@"\n' "$HERE" > "$STUB/claude"; chmod +x "$STUB/claude"
printf '#!/bin/sh\nexit 0\n' > "$STUB/curl"; chmod +x "$STUB/curl"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" CURL_BIN="$STUB/curl"
export CLAUDE_STUB_RECORD_DIR="$REC"
export CLAUDE_STUB_MODES='{"F9.1":"linger-blocker:human-decision"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"

BODY=$(printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"feat/f9-1-linger","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n')
node - "$TMP/gh" "$BODY" <<'JS'
const fs = require('fs'); const [dir, body] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program F9', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 21, title: 'F9.1 Lingers', body, state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$TMP/wt", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 60,
  "killGraceSeconds": 2, "workerTerminal": "tmux",
  "notify": { "desktop": false, "ntfy": { "server": "http://127.0.0.1:9/", "topic": "fleet-test" } },
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
fleet() { (cd "$TMP" && node "$FLEET" "$@" --config "$TMP/fleet.config.json"); }
session() { node -e "const s=require('$TMP/state/state.json').sessions[21]; console.log($1)"; }

fleet cycle --apply --json > "$TMP/cycle1.out" 2> "$TMP/cycle1.err"
wait_for_file "$REC/F9.1.json" || _fail "C: the stub worker started" "$(cat "$TMP/cycle1.err")"
register_pid "$(env -u TMUX tmux -f /dev/null -L "$SOCK" display-message -p '#{pid}' 2> /dev/null)"
WPID=$(session 's.pid'); register_pid "$WPID"
EXIT="$TMP/state/logs/21-1.exit"
wait_for_file "$EXIT" 15 || _fail "C: the relay wrote the exit file after the idle time" "log: $(tail -c 400 "$TMP/state/logs/21-1.log" 2> /dev/null | tr '\n' '|')"
assert_eq 0 "$(tr -d '\n' < "$EXIT" 2> /dev/null)" "C: the exit file holds 0"
assert_file "$REC/F9.1.signal" "C: the stub got SIGTERM from the relay"
assert_contains "$(git --git-dir="$TMP/remote.git" log --format=%s feat/f9-1-linger 2> /dev/null)" "F9.1: blocker" "C: the stub pushed BLOCKER.md"
if wait_gone "$WPID" 5; then _pass "C: the relay has ended"; else _fail "C: the relay has ended" "pid $WPID"; fi
fleet cycle --apply --json > "$TMP/cycle2.out" 2> "$TMP/cycle2.err"
assert_eq "parked parked 0" "$(session 's.status+" "+s.outcome+" "+s.exitCode')" "C: the next cycle reaps it parked"
RESULT_AT=$(tr -d '\n' < "$EXIT.result" 2> /dev/null)
assert_nonempty "$RESULT_AT" "C: <exit>.result is written"
assert_contains "$(fleet status 2>&1)" "last result $RESULT_AT" "C: fleet status prints the last result time"
assert_eq "$RESULT_AT" "$(fleet status --json | node -e 'const v=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(v.sessions.find(s=>s.issue===21).lastResultAt)')" "C: fleet status --json carries lastResultAt"

finish
