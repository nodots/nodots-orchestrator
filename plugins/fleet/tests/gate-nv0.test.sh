#!/usr/bin/env bash
# NV0 gate (#451): notices and tmux workers together, end to end through
# `fleet cycle --apply`, without breaking the detached path's refusals. Each
# package (N0.1-N0.5) proved its own unit; this gate proves the seams: cycle to
# notice, launch to tmux, relay to log to reap, and stop to the process group.
#
# The fleet: workerTerminal "tmux" on a private socket (FLEET_TMUX_SOCKET), a
# notify block with desktop, uiUrl, fleetId and ntfy (server, topic, tokenEnv),
# and two ready packages, T1.1 (#11) and T1.2 (#12). The stubs: tests/stubs/gh.js,
# tests/stubs/claude-stream.js as CLAUDE_BIN (run by the relay), the stub ntfy
# server, tests/stubs/notify-recorder.sh as curl and as the desktop notifier, and
# fixtures/nv0/tmux-recorder.sh as TMUX_BIN in front of the real tmux.
#
# What is proved:
#   D. a dry run sends no notice and creates no tmux server on the test socket.
#   L. launch, read, reply: one applied cycle launches both packages in windows
#      named for them; `fleet attach <id> --print` gives each target, the pane
#      whose pid is the record's. A reply sent with send-keys while T1.1's turn
#      runs is echoed in the log and joins that turn: one `result`, none of its
#      own (N-D7 c). The worker then exits 0, its window is gone, and the next
#      reap records the exit.
#   S. stop: `fleet stop --apply` on T1.2 ends relay and stub, groupAlive is
#      false, its window is gone, and the session is recorded stopped, 143.
#   P. parked, once per channel: T1.1's escalated relaunch (stub mode
#      blocker:human-decision) writes BLOCKER.md; the next cycle parks it, the
#      ntfy stub gets one POST whose Click ends #view=board&fleet=<fleetId> and
#      the notifier one call. Two more parked cycles send nothing.
#   T. latch, once: idle cycles reach noMovementLimit and give exactly one
#      latched notice, and no alarm:latched notice. After `fleet resume` and a
#      new latch, one more is sent.
#   F. ntfy answering 500 at that second latch raises notice-failed, leaves the
#      exit code and outcome as the first latch's, and the next cycle resends.
#   K. the token is in no recorded argv (curl, notifier, tmux, so the relay's
#      too, and the stub's), in no worker environment, and in no file under
#      stateDir or the worktrees.
#
# The ntfy server, each tmux server, each pane's relay and each stub are
# registered in $FLEET_TEST_PIDDIR; cleanup reaps them, kills the server and
# removes its socket (T0.2).
#
# Needs tmux. Without it: SKIP, and a failure when CI is set (N-D6).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP gate-nv0: tmux not found\n'
  finish
fi
REAL_TMUX=$(command -v tmux)
REAL_CURL=$(command -v curl)
assert_nonempty "$REAL_CURL" "curl is installed (the recorder runs the real one)"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="fleet-nv0-test-$$"
export FLEET_TMUX_SOCKET="$SOCK"

# --- reaping (T0.2) ------------------------------------------------------------
# Every process this test starts (the ntfy server, the tmux server, each pane's
# relay) is registered in $FLEET_TEST_PIDDIR as a file <pid> holding its
# `ps -o lstart=`; the stub registers itself. scripts/test.sh sets the
# directory and fails the run on a registered process left alive or a socket
# left in TMUX_TMPDIR. Run alone, the test registers under its own $TMP.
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
  env -u TMUX "$REAL_TMUX" -f /dev/null -L "$SOCK" kill-server 2> /dev/null
  rm -f "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/$SOCK"
  rm -rf "$TMP"
}
trap cleanup EXIT
tx() { env -u TMUX -u TMUX_PANE "$REAL_TMUX" -f /dev/null -L "$SOCK" "$@"; }

# --- the fixture fleet ---------------------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

STUB="$TMP/stub"; REC="$TMP/rec"; NREC="$TMP/nrec"; NTFY="$TMP/ntfy"
mkdir -p "$STUB" "$TMP/gh" "$REC" "$NREC" "$NTFY"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"
printf '#!/usr/bin/env bash\nexec node "%s/stubs/claude-stream.js" "$@"\n' "$HERE" > "$STUB/claude"
cp "$HERE/stubs/notify-recorder.sh" "$STUB/curl"; cp "$HERE/stubs/notify-recorder.sh" "$STUB/notifier"
cp "$HERE/fixtures/nv0/tmux-recorder.sh" "$STUB/tmux"
chmod +x "$STUB/gh" "$STUB/claude" "$STUB/curl" "$STUB/notifier" "$STUB/tmux"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" CURL_BIN="$STUB/curl" FLEET_NOTIFIER_BIN="$STUB/notifier" TMUX_BIN="$STUB/tmux"
export CLAUDE_STUB_RECORD_DIR="$REC" NOTIFY_RECORDER_DIR="$NREC" NOTIFY_RECORDER_CURL="$REAL_CURL"
export NV0_TMUX_REC="$TMP/tmux.jsonl" NV0_REAL_TMUX="$REAL_TMUX"
: > "$NV0_TMUX_REC"
# T1.1 holds its first turn long enough for a reply to join it; T1.2 holds until stopped.
export CLAUDE_STUB_MODES='{"T1.1":"hold:8000","T1.2":"hold:600000"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
# A fixture token, built at run time so no literal in the tree reads as a secret.
# The suffix is fixed: `-$$` matched the tmux socket fleet-nv0-test-$$ in
# the ${TOKEN: -8} check below when the PID had 7 digits (#478).
TOKEN=$(printf '%s_%s.%s-%s' tk nv0 notreal qz7kw4xv)
export FLEET_NV0_TOKEN="$TOKEN"

node "$HERE/stubs/ntfy-server.js" "$NTFY" & SERVER_PID=$!
register_pid "$SERVER_PID"
wait_for_file "$NTFY/port" 10 || _fail "the stub ntfy server listens" "no port file"
PORT=$(cat "$NTFY/port")

body() { printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"; }
node - "$TMP/gh" "$(body feat/t1-1-reply)" "$(body feat/t1-2-stop)" <<'JS'
const fs = require('fs'); const [dir, b11, b12] = process.argv.slice(2);
const ready = ['agent-ready', 'cell:queued', 'worker:a'];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 11, title: 'T1.1 Read and reply', body: b11, state: 'OPEN', labels: ready },
  { number: 12, title: 'T1.2 Stopped', body: b12, state: 'OPEN', labels: ready },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

ST="$TMP/state"; WT="$TMP/wt"; CFG="$TMP/fleet.config.json"
cat > "$CFG" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$WT", "stateDir": "$ST",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 4, "sessionTimeoutMinutes": 60,
  "killGraceSeconds": 2, "workerTerminal": "tmux",
  "notify": { "desktop": true, "uiUrl": "http://127.0.0.1:4310/", "fleetId": "nv0",
    "ntfy": { "server": "http://127.0.0.1:$PORT", "topic": "fleet-nv0", "tokenEnv": "FLEET_NV0_TOKEN" } },
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
SESSION="fleet-$(node -e "console.log(require('crypto').createHash('sha256').update('$ST').digest('hex').slice(0,10))")"

fleet() { (cd "$TMP" && node "$FLEET" "$@" --config "$CFG"); }
N=0
cycle() { N=$((N + 1)); OUT=$(fleet cycle --apply --json 2>"$TMP/cycle-$N.err"); EXIT=$?; }
out() { printf '%s' "$OUT" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(eval(process.argv[1]))' "$1"; }
session() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sessions[process.argv[2]];console.log(eval(process.argv[3]))' "$ST/state.json" "$1" "$2"; }
rec() { node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(eval(process.argv[2]))' "$REC/$1.json" "$2"; }
jsonl_count() { # <file> <js predicate over x>
  [ -f "$1" ] || { echo 0; return; }
  node -e 'console.log(require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).filter(x=>eval(process.argv[2])).length)' "$1" "$2"
}
posts() { jsonl_count "$NTFY/requests.jsonl" "${1:-true}"; }
calls() { jsonl_count "$NREC/calls.jsonl" "x.name===\"$1\" && (${2:-true})"; }
wins() { tx list-windows -a -F '#{window_name}' 2>/dev/null | sort | paste -sd, -; }
wait_window_gone() { # <name>
  local i=0
  while printf ',%s,' "$(wins)" | command grep -q ",$1,"; do
    [ "$i" -ge 50 ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}
PARKED_POST='x.headers.click && x.headers.click.endsWith("#view=board&fleet=nv0")'
LATCH_POST='x.body.includes("consecutive cycles without movement")'
PARKED_CALL='x.argv.join(" ").includes("parked T1.1")'
LATCH_CALL='x.argv.join(" ").includes("fleet latched")'

# --- D. a dry run sends nothing and starts no tmux server ------------------------------
OUT=$(fleet cycle --json 2>"$TMP/dry.err"); EXIT=$?
assert_eq 0 "$EXIT" "the dry run exits 0"
assert_contains "$(out 'r.launched.map(l=>l.id).join(",")')" "T1.1" "the dry run describes the launch"
assert_eq 0 "$(posts)" "a dry run makes no POST"
assert_eq 0 "$(calls curl)" "a dry run runs no curl"
assert_eq 0 "$(calls notifier)" "a dry run runs no notifier"
[ -e "$ST/notified.json" ] && _fail "a dry run writes no notified.json" || _pass "a dry run writes no notified.json"
tx list-sessions > /dev/null 2>&1 && _fail "a dry run creates no tmux server on the test socket" "$(tx list-sessions 2>&1)" || _pass "a dry run creates no tmux server on the test socket"
assert_eq 0 "$(jsonl_count "$NV0_TMUX_REC" 'x.argv.some(a=>a==="new-session"||a==="new-window"||a==="has-session")')" "a dry run asks tmux for no session or window"

# --- L. launch, read, reply ----------------------------------------------------------------
cycle
assert_eq 0 "$EXIT" "the first applied cycle exits 0"
assert_eq "T1.1:1,T1.2:1" "$(out 'r.launched.map(l=>l.id+":"+l.attempt).sort().join(",")')" "the cycle launches both packages at attempt 1"
wait_for_file "$REC/T1.1.json" || _fail "T1.1's stub started" "$(cat "$TMP/cycle-$N.err")"
wait_for_file "$REC/T1.2.json" || _fail "T1.2's stub started" "$(cat "$TMP/cycle-$N.err")"
assert_eq "T1.1,T1.2" "$(wins)" "one window per package, named for it, on the test socket"
assert_eq "$SESSION" "$(tx list-sessions -F '#{session_name}' 2>&1)" "one session, named for the stateDir"
T11=$(session 11 's.terminal.target'); T12=$(session 12 's.terminal.target')
register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
register_pid "$(session 11 's.pid')"; register_pid "$(session 12 's.pid')"
for p in "11 T1.1 $T11" "12 T1.2 $T12"; do
  set -- $p
  A=$(fleet attach "$2" --print 2>&1); RC=$?
  assert_eq 0 "$RC" "fleet attach $2 --print exits 0"
  assert_eq "tmux -L $SOCK attach -t $3" "$A" "fleet attach $2 --print gives its target"
  assert_eq "$(session "$1" 's.pid')" "$(tx display-message -p -t "$3" '#{pane_pid}' 2>&1)" "$2's target is the pane whose pid is the record's"
  assert_eq "$2" "$(tx display-message -p -t "$3" '#{window_name}' 2>&1)" "$2's target is its own window"
done
assert_eq 0 "$(jsonl_count "$NV0_TMUX_REC" 'x.argv.includes("attach")')" "attach --print runs no tmux attach"

# The reply goes in while T1.1's first turn holds.
assert_eq 0 "$(command grep -c '"type":"result"' "$REC/T1.1.stdout")" "T1.1's first turn is still running when the reply is sent"
tx send-keys -t "$T11" 'hello' Enter
LOG11=$(session 11 's.logPath'); EXIT11="$ST/logs/11-1.exit"
wait_for_file "$EXIT11" 40 || _fail "T1.1 exits when its last turn ends" "no $EXIT11"
assert_contains "$(rec T1.1 'JSON.stringify(r.messages[1] || null)')" '"text":"hello"' "the reply reaches the stub as a user message"
assert_contains "$(cat "$LOG11")" "echo: hello" "the reply is echoed in the log"
assert_eq 1 "$(command grep -c '"type":"result"' "$LOG11")" "the reply joins the running turn: one result, none of its own (N-D7 c)"
assert_eq 0 "$(tr -d '\n' < "$EXIT11")" "the relay writes exit 0"
wait_window_gone T1.1 || true
assert_eq "T1.2" "$(wins)" "T1.1's window is gone; T1.2's is not"
cp "$REC/T1.1.json" "$REC/T1.1-attempt1.json"

# --- S. stop ---------------------------------------------------------------------------------
WPID=$(session 12 's.pid'); SPID=$(rec T1.2 'r.pid')
OUT=$(fleet stop 12 --apply --reason 'nv0 gate' 2>&1); EXIT=$?
assert_eq 0 "$EXIT" "fleet stop --apply exits 0"
kill -0 "$WPID" 2>/dev/null && _fail "the relay has ended" "pid $WPID" || _pass "the relay has ended"
kill -0 "$SPID" 2>/dev/null && _fail "the stub has ended" "pid $SPID" || _pass "the stub has ended"
assert_eq "false" "$(node -e "console.log(require('$FLEET_DIR/src/reap').groupAlive($WPID))")" "groupAlive(pid) is false"
wait_window_gone T1.2 || true
assert_eq "" "$(wins)" "T1.2's window is gone"
assert_eq "nv0 gate" "$(session 12 's.stopRequested && s.stopRequested.reason')" "the stop is recorded on the session"

# --- reap; T1.1 relaunched into a BLOCKER.md --------------------------------------------------
export CLAUDE_STUB_MODES='{"T1.1":"blocker:human-decision"}'
cycle
assert_eq "11:1:escalate:exit 0 with no PR and no BLOCKER.md" "$(out 'r.reaped.filter(x=>x.issue===11).map(x=>x.issue+":"+x.attempt+":"+x.outcome+":"+x.detail).join()')" "reap records T1.1's exit 0"
assert_eq "stopped 143" "$(session 12 's.outcome+" "+s.exitCode')" "reap records T1.2 stopped, with the exit file's 143"
assert_eq "T1.1:2" "$(out 'r.launched.map(l=>l.id+":"+l.attempt).join(",")')" "T1.1 is relaunched at attempt 2; the stopped T1.2 is not"
register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
register_pid "$(session 11 's.pid')"
wait_for_file "$ST/logs/11-2.exit" 30 || _fail "T1.1's second attempt exits" "$(cat "$TMP/cycle-$N.err")"
assert_file "$(session 11 's.worktree')/BLOCKER.md" "the second attempt writes BLOCKER.md"
assert_eq 0 "$(posts)" "no notice before anything is parked"

# --- P. parked, once per channel ----------------------------------------------------------------
cycle
assert_eq "parked" "$(session 11 's.status')" "the next cycle parks T1.1"
assert_eq "T1.1" "$(out 'r.parked.map(p=>p.id).join(",")')" "the report lists T1.1 as parked"
assert_eq 1 "$(posts)" "the ntfy stub receives one POST"
assert_eq 1 "$(posts "$PARKED_POST")" "the POST's Click ends #view=board&fleet=nv0"
assert_contains "$(node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse);console.log(l[0].body)' "$NTFY/requests.jsonl")" "T1.1" "the POST names the package"
assert_eq 1 "$(calls notifier)" "the notifier records one call"
assert_eq 1 "$(calls notifier "$PARKED_CALL")" "the desktop notice is the parked one"
for k in 1 2; do
  cycle
  assert_eq "parked" "$(session 11 's.status')" "T1.1 is still parked (cycle $k after)"
  assert_eq 1 "$(posts)" "a parked cycle after sends no POST ($k)"
  assert_eq 1 "$(calls notifier)" "a parked cycle after runs no notifier ($k)"
done

# --- T. latch, once -----------------------------------------------------------------------------
cycle
LATCH_EXIT=$EXIT; LATCH_OUTCOME=$(out r.outcome)
assert_eq 78 "$EXIT" "the fourth idle cycle reaches noMovementLimit and latches (exit 78)"
assert_nonempty "$(node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(s.latched ? s.latched.at : "")' "$ST/state.json")" "state records the latch"
assert_eq 1 "$(posts "$LATCH_POST")" "the latch gives one ntfy notice"
assert_eq 1 "$(posts "x.headers.click && x.headers.click.endsWith('#view=alarms&fleet=nv0') && $LATCH_POST")" "the latch notice links to the alarms view"
assert_eq 1 "$(calls notifier "$LATCH_CALL")" "the latch gives one desktop notice"
cycle
assert_eq 78 "$EXIT" "the latched fleet refuses the next cycle"
assert_contains "$OUT" '"code": "latched"' "the refusal raises the latched alarm"
assert_eq 1 "$(posts "$LATCH_POST")" "the refused cycle sends no second latch notice"
assert_eq 0 "$(posts 'x.headers.title.includes("alarm latched")')" "no POST is an alarm:latched notice"
assert_eq 0 "$(calls notifier 'x.argv.join(" ").includes("alarm latched")')" "no desktop notice is an alarm:latched notice"
assert_not_contains "$(cat "$ST/notified.json")" "alarm:latched" "alarm:latched is never a notice key"
assert_eq 2 "$(posts)" "two POSTs in all: parked and latched"

R=$(fleet resume --reason 'nv0 gate' 2>&1); RC=$?
assert_eq 0 "$RC" "fleet resume exits 0"
assert_contains "$R" "latch cleared" "fleet resume clears the latch"
for k in 1 2 3; do
  cycle
  assert_ne 78 "$EXIT" "idle cycle $k after resume is not latched"
done
assert_eq 2 "$(posts)" "idle cycles below the limit send nothing"
assert_not_contains "$(cat "$ST/notified.json")" '"latched"' "the first full cycle after resume prunes the old latch key"

# --- F. the new latch, with ntfy answering 500 ----------------------------------------------------
touch "$NTFY/fail"
cycle
rm -f "$NTFY/fail"
assert_eq "$LATCH_EXIT" "$EXIT" "the new latch, its ntfy send answered 500, exits as the first latch did"
assert_eq "$LATCH_OUTCOME" "$(out r.outcome)" "notice-failed leaves the outcome as the first latch's"
assert_contains "$OUT" '"code": "notice-failed"' "ntfy answering 500 raises notice-failed"
assert_eq "latched/ntfy:false" "$(out 'r.notices.filter(n=>!n.ok).map(n=>n.key+"/"+n.channel+":"+n.ok).join(",")')" "r.notices has the ntfy send as ok:false"
assert_eq 2 "$(posts "$LATCH_POST")" "the new latch's ntfy notice is sent (answered 500)"
assert_eq 2 "$(calls notifier "$LATCH_CALL")" "after resume and a new latch, one more desktop notice is sent"
cycle
assert_eq 78 "$EXIT" "the latched fleet refuses the next cycle"
assert_eq 3 "$(posts "$LATCH_POST")" "the next cycle resends the failed ntfy notice"
assert_eq 2 "$(calls notifier "$LATCH_CALL")" "the resend does not repeat the desktop notice"
assert_not_contains "$OUT" '"code": "notice-failed"' "the resend succeeds"
cycle
assert_eq 3 "$(posts "$LATCH_POST")" "a later latched cycle sends nothing"
assert_eq 2 "$(calls notifier "$LATCH_CALL")" "a later latched cycle runs no notifier"
assert_eq 1 "$(posts "$PARKED_POST")" "the parked package was noticed once in all"
assert_eq 1 "$(calls notifier "$PARKED_CALL")" "the parked package's desktop notice was sent once in all"
for k in $(seq 1 "$(posts)"); do
  assert_not_contains "$(node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse);const r=l[Number(process.argv[2])-1];console.log(r.headers.title+" "+r.body)' "$NTFY/requests.jsonl" "$k")" "notice-failed" "POST $k is not a notice for notice-failed"
done

# --- K. the token ---------------------------------------------------------------------------------
ARGV_ALL=$(node -e '
  const fs = require("fs");
  const lines = f => fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map(JSON.parse) : [];
  const [calls, tmux, ...recs] = process.argv.slice(1);
  const out = [...lines(calls), ...lines(tmux)].map(c => c.argv.join(" "));
  for (const r of recs) out.push(JSON.parse(fs.readFileSync(r, "utf8")).argv.join(" "));
  console.log(out.join("\n"));
' "$NREC/calls.jsonl" "$NV0_TMUX_REC" "$REC/T1.1-attempt1.json" "$REC/T1.1.json" "$REC/T1.2.json")
assert_contains "$ARGV_ALL" "fleet-worker-tty.js" "the recorded tmux argv carries the relay's argv"
assert_contains "$ARGV_ALL" "stream-json" "the recorded argv include the stub's"
for part in "$TOKEN" "${TOKEN:0:8}" "${TOKEN: -8}" "notreal"; do
  assert_not_contains "$ARGV_ALL" "$part" "no recorded argv (curl, notifier, tmux, relay, stub) contains [$part]"
done
assert_contains "$(node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).filter(c=>c.name==="curl");console.log(l[l.length-1].stdin)' "$NREC/calls.jsonl")" "Bearer $TOKEN" "the token reaches curl on stdin only"
for r in T1.1-attempt1 T1.1 T1.2; do
  assert_not_contains "$(rec "$r" 'JSON.stringify(r.env)')" "${TOKEN:0:8}" "worker $r's environment holds no part of the token"
  assert_eq "undefined" "$(rec "$r" 'r.env.FLEET_NV0_TOKEN')" "worker $r's environment has no token variable"
done
assert_empty "$(grep -rl "${TOKEN:0:8}" "$ST" "$WT" 2>/dev/null)" "no file under stateDir or the worktrees contains part of the token"

finish
