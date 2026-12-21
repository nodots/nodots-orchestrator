#!/usr/bin/env bash
# `workerTerminal: "tmux"` (N0.3): a cycle-launched local worker runs in a tmux
# window named for its package, through the fleet-worker-tty relay (N-D3, N-D5).
#
# What is proved:
#   K. config: workerTerminal defaults to "detached"; another value is refused;
#      "tmux" with no runnable tmux fails loadConfig, naming the binary (N-D6).
#      snapshot.js removes `terminal` from an export.
#   L. launch: window <package id> in the session fleet-<10 hex of
#      sha256(stateDir)> on the test socket, and no other window. pid is the
#      pane pid, procStart is set, terminal.socket is the test socket and
#      terminal.target matches list-windows. The stub's argv has stream-json in,
#      the budget, permission and session flags, and no prompt. Its environment
#      has FLEET_PACKAGE and no CLAUDECODE or ntfy token. The prompt file is
#      0600 and the env file is gone.
#   P. the worktree path holds `#(touch x)` and a space: the stub runs in that
#      directory and x is created nowhere.
#   E. two launches from processes with different values of a variable each
#      see their own value, not the tmux server's.
#   R. send-keys 'hello' Enter reaches the stub; send-keys C-c does not end it.
#   S. `fleet stop --apply` ends relay and stub, the group is gone, the window
#      is gone, and the next cycle's reap records the exit file's code.
#
# The tmux server, each pane's relay and each stub are registered in
# $FLEET_TEST_PIDDIR; cleanup reaps them, kills the server and removes its
# socket (T0.2).
#
# Needs tmux. Without it: SKIP, and a failure when CI is set (N-D6).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="fleet-test-$$"
export FLEET_TMUX_SOCKET="$SOCK"

# --- reaping (T0.2) ------------------------------------------------------------
# Every process this test starts (the tmux server, each pane's relay) is
# registered in $FLEET_TEST_PIDDIR as a file <pid> holding its `ps -o lstart=`;
# the stub registers itself. scripts/test.sh sets the directory and fails the
# run on a registered process left alive or a socket left in TMUX_TMPDIR. Run
# alone, the test registers under its own $TMP.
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

# --- K. config -------------------------------------------------------------------
base_config() { # <file> <extra json members>
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/wt", "stateDir": "$TMP/state0",
  "pluginRoot": "$PLUGIN"$2
}
JSON
}
cfgjs() { # <config file> <js over c>; prints the result or "ERR <message>"
  node -e "try { const c = require('$FLEET_DIR/src/config').loadConfig('$1'); console.log($2); } catch (e) { console.log('ERR ' + e.message); }"
}
base_config "$TMP/k1.json" ''
assert_eq "detached" "$(cfgjs "$TMP/k1.json" 'c.workerTerminal')" "workerTerminal defaults to detached"
assert_eq "undefined" "$(cfgjs "$TMP/k1.json" 'c.bins.tmux')" "a detached config names no tmux binary"
base_config "$TMP/k2.json" ', "workerTerminal": "screen"'
assert_contains "$(cfgjs "$TMP/k2.json" 'c.workerTerminal')" "ERR fleet config: workerTerminal [screen]" "another workerTerminal is refused"
base_config "$TMP/k3.json" ', "workerTerminal": "tmux"'
assert_contains "$(TMUX_BIN="$TMP/no-such-tmux" cfgjs "$TMP/k3.json" 'c.workerTerminal')" "ERR fleet config: workerTerminal is tmux, but $TMP/no-such-tmux" "tmux with no runnable tmux fails loadConfig, naming the binary"
base_config "$TMP/k4.json" ', "workerTerminal": "tmux", "bins": { "tmux": "/no/such/tmux-bin" }'
assert_contains "$(cfgjs "$TMP/k4.json" 'c.workerTerminal')" "/no/such/tmux-bin" "bins.tmux names the binary when TMUX_BIN is unset"
assert_contains "$(node -e "console.log(require('$FLEET_DIR/src/snapshot').REMOVED.join(','))")" "terminal" "snapshot removes terminal"
# buildArgs and workerEnv, both terminals. fleet claim passes no terminal and
# starts a detached worker, so the default is the detached argv.
L="require('$FLEET_DIR/src/launch')"
C="{workerTerminal:'tmux',permissionMode:'acceptEdits',permissionPrompts:'none',maxBudgetUsd:5,models:{default:null},isolateWorkers:false,notify:{ntfy:{tokenEnv:'FLEET_TEST_NTFY_TOKEN'}}}"
assert_eq "-p,PROMPT,--output-format,json,--permission-mode,acceptEdits,--permission-prompts,none,--max-budget-usd,5,--session-id,S" \
  "$(node -e "console.log($L.buildArgs($C,{prompt:'PROMPT',sessionId:'S'}).join(','))")" "buildArgs with no terminal is the detached argv, prompt included"
assert_eq "-p,--input-format,stream-json,--output-format,stream-json,--verbose,--permission-mode,acceptEdits,--permission-prompts,none,--max-budget-usd,5,--session-id,S" \
  "$(node -e "console.log($L.buildArgs($C,{prompt:'PROMPT',sessionId:'S',terminal:'tmux'}).join(','))")" "buildArgs for tmux: stream-json in and out, no prompt"
assert_eq "undefined T9.9" "$(FLEET_TEST_NTFY_TOKEN=sekrit node -e "const e=$L.workerEnv({workerId:'a',issue:{number:9},id:'T9.9'},$C); console.log(e.FLEET_TEST_NTFY_TOKEN, e.FLEET_PACKAGE)")" "workerEnv drops the ntfy token variable"
assert_eq "fleet-$(node -e "console.log(require('crypto').createHash('sha256').update('/s/x').digest('hex').slice(0,10))")" "$(node -e "console.log($L.tmuxSession('/s/x'))")" "the session is fleet-<10 hex of sha256(stateDir)>"
assert_eq "T1.3_a-b-c-d" "$(node -e "console.log(require('$FLEET_DIR/src/exec').tmuxName('T1.3_a b#c:d'))")" "a window name keeps [A-Za-z0-9._-] only"

if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP launch-tmux: tmux not found\n'
  finish
fi
tx() { tmux -f /dev/null -L "$SOCK" "$@"; }
assert_eq "tmux" "$(cfgjs "$TMP/k3.json" 'c.workerTerminal')" "workerTerminal tmux loads with tmux on PATH"
assert_eq "tmux" "$(cfgjs "$TMP/k3.json" 'c.bins.tmux')" "bins.tmux defaults to tmux"

# --- the fixture fleet -------------------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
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
export CLAUDE_STUB_MODES='{"T1.3":"sigterm-record","T1.4":"hold:600000"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"

body() { printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"; }
node - "$TMP/gh" "$(body feat/t1-3-tmux)" "$(body feat/t1-4-tmux)" <<'JS'
const fs = require('fs'); const [dir, b13, b14] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 12, title: 'T1.3 In tmux', body: b13, state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 13, title: 'T1.4 Also in tmux', body: b14, state: 'OPEN', labels: [] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

WT="$TMP/wt #(touch x) dir"
cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$WT", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 60,
  "killGraceSeconds": 2, "workerTerminal": "tmux",
  "notify": { "desktop": false, "ntfy": { "server": "http://127.0.0.1:9/", "topic": "fleet-test", "tokenEnv": "FLEET_TEST_NTFY_TOKEN" } },
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
fleet() { (cd "$TMP" && node "$FLEET" "$@" --config "$TMP/fleet.config.json"); }
session() { node -e "const s=require('$TMP/state/state.json').sessions[$1]; console.log($2)"; }
rec() { node -e "const r=JSON.parse(require('fs').readFileSync('$REC/$1.json','utf8')); console.log($2)"; }
SESSION="fleet-$(node -e "console.log(require('crypto').createHash('sha256').update('$TMP/state').digest('hex').slice(0,10))")"
HOME_X_BEFORE=$([ -e "$HOME/x" ] && echo yes || echo no)

# --- L. launch ---------------------------------------------------------------------
OUT=$(CLAUDECODE=1 FLEET_TEST_NTFY_TOKEN=sekrit FLEET_ENV_PROBE=one fleet cycle --apply --json 2>"$TMP/cycle1.err")
assert_contains "$OUT" '"attempt": 1' "the package is launched at attempt 1"
wait_for_file "$REC/T1.3.json" || _fail "the stub worker started" "no $REC/T1.3.json; $(cat "$TMP/cycle1.err")"
assert_eq "$SESSION" "$(tx list-sessions -F '#{session_name}' 2>&1)" "one session, named for the stateDir, on the test socket"
assert_eq "T1.3" "$(tx list-windows -t "$SESSION:" -F '#{window_name}' 2>&1)" "one window, named for the package"
WPID=$(session 12 's.pid')
register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
register_pid "$WPID"
assert_eq "$(tx list-panes -t "$SESSION:" -F '#{pane_pid}' 2>&1)" "$WPID" "pid is the pane pid"
assert_nonempty "$(session 12 's.procStart || ""')" "procStart is set"
assert_eq "tmux $SOCK" "$(session 12 's.terminal && s.terminal.kind+" "+s.terminal.socket')" "terminal records tmux and the test socket"
TARGET=$(session 12 's.terminal.target')
assert_eq "$(tx list-windows -t "$SESSION:" -F '#{session_name}:#{window_index}' 2>&1)" "$TARGET" "terminal.target matches list-windows"
ARGV=$(rec T1.3 'r.argv.join("\n")')
assert_contains "$ARGV" "--input-format
stream-json" "argv has --input-format stream-json"
assert_contains "$ARGV" "--output-format
stream-json" "argv has --output-format stream-json"
assert_contains "$ARGV" "--verbose" "argv has --verbose"
for f in -p --max-budget-usd --permission-mode --permission-prompts --session-id; do
  assert_contains "$ARGV" "$f" "argv has $f"
done
assert_contains "$ARGV" "$(session 12 's.sessionId')" "argv carries the recorded session id"
assert_not_contains "$ARGV" "You are worker" "argv carries no prompt"
assert_contains "$(rec T1.3 'r.messages[0] && JSON.stringify(r.messages[0])')" "You are worker a executing work package T1.3" "the prompt is the first user message"
assert_eq "T1.3" "$(rec T1.3 'r.env.FLEET_PACKAGE')" "the env has FLEET_PACKAGE"
assert_eq "undefined" "$(rec T1.3 'r.env.CLAUDECODE')" "the env has no CLAUDECODE"
assert_eq "undefined" "$(rec T1.3 'r.env.FLEET_TEST_NTFY_TOKEN')" "the env has no ntfy token variable"
PROMPT_FILE="$TMP/state/logs/12-1.prompt"
assert_file "$PROMPT_FILE" "the prompt file is written"
assert_eq "600" "$(node -e "console.log((require('fs').statSync('$PROMPT_FILE').mode & 0o777).toString(8))" 2>&1)" "the prompt file is 0600"
assert_eq "no" "$([ -e "$TMP/state/logs/12-1.env.json" ] && echo yes || echo no)" "the relay has deleted the env file"

# --- P. a worktree path tmux must not expand ---------------------------------------
assert_eq "$WT/api-t1-3" "$(rec T1.3 'r.cwd')" "the stub runs in the worktree whose path holds #(touch x) and a space"
sleep 0.5
X=$(find "$TMP" -name x 2>/dev/null)
assert_empty "$X" "x is not created under the fixture"
assert_eq "$HOME_X_BEFORE" "$([ -e "$HOME/x" ] && echo yes || echo no)" "x is not created in HOME"

# --- E. the environment is the launching process's ---------------------------------
# T1.4 is dispatched only now: cell:queued and worker:a are the first dispatch.
for l in agent-ready cell:queued worker:a; do "$STUB/gh" issue edit 13 --add-label "$l" > /dev/null; done
OUT=$(FLEET_ENV_PROBE=two fleet cycle --apply --json 2>"$TMP/cycle2.err")
wait_for_file "$REC/T1.4.json" || _fail "the second worker started" "no $REC/T1.4.json; $(cat "$TMP/cycle2.err")"
register_pid "$(session 13 's.pid')"
assert_eq "one" "$(rec T1.3 'r.env.FLEET_ENV_PROBE')" "the first launch sees its own value"
assert_eq "two" "$(rec T1.4 'r.env.FLEET_ENV_PROBE')" "the second launch sees its own value, not the tmux server's"
assert_eq "T1.3,T1.4" "$(tx list-windows -t "$SESSION:" -F '#{window_name}' 2>&1 | sort | paste -sd, -)" "the second launch adds a window to the same session"

# --- R. reply and keys -------------------------------------------------------------
tx send-keys -t "$TARGET" 'hello' Enter
for _ in $(seq 1 50); do [ "$(rec T1.3 'r.messages.length')" -ge 2 ] && break; sleep 0.1; done
assert_contains "$(rec T1.3 'JSON.stringify(r.messages[1] || null)')" '"text":"hello"' "send-keys hello Enter reaches the stub"
tx send-keys -t "$TARGET" C-c
sleep 0.5
kill -0 "$WPID" 2>/dev/null && _pass "C-c does not end the relay" || _fail "C-c does not end the relay"
kill -0 "$(rec T1.3 'r.pid')" 2>/dev/null && _pass "C-c does not end the stub" || _fail "C-c does not end the stub"
assert_contains "$(tx capture-pane -p -t "$TARGET" 2>&1)" "use fleet stop to end a worker" "C-c prints the notice"

# --- S. stop and reap --------------------------------------------------------------
SPID=$(rec T1.3 'r.pid')
OUT=$(fleet stop 12 --apply --reason 'tmux test' 2>&1); EXIT=$?
assert_eq 0 "$EXIT" "fleet stop --apply exits 0"
kill -0 "$WPID" 2>/dev/null && _fail "the relay has ended" "pid $WPID" || _pass "the relay has ended"
kill -0 "$SPID" 2>/dev/null && _fail "the stub has ended" "pid $SPID" || _pass "the stub has ended"
assert_eq "false" "$(node -e "console.log(require('$FLEET_DIR/src/reap').groupAlive($WPID))")" "groupAlive(pid) is false"
assert_file "$REC/T1.3.signal" "the stub got SIGTERM"
for _ in $(seq 1 30); do tx list-windows -t "$SESSION:" -F '#{window_name}' 2>/dev/null | command grep -qx T1.3 || break; sleep 0.1; done
assert_eq "T1.4" "$(tx list-windows -t "$SESSION:" -F '#{window_name}' 2>&1)" "the stopped worker's window is gone"
assert_eq "143" "$(tr -d '\n' < "$TMP/state/logs/12-1.exit")" "the relay wrote the exit file"
fleet cycle --apply --json > "$TMP/cycle3.out" 2>&1
assert_eq "stopped 143" "$(session 12 's.outcome+" "+s.exitCode')" "reap records the exit code from the exit file"

finish
