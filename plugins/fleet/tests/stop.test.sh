#!/usr/bin/env bash
# `fleet stop <issue>` (U2.2): stop one worker without the kill counting as
# the worker's failure.
#
# What is proved:
#   A. reap classifies a session with stopRequested as `stopped`, a relaunch
#      with reason `stopped`: not an escalation, and not `vanished` though the
#      group kill leaves no exit file. A PR on the branch still wins.
#   B. a stop while another process holds the cycle lock exits 79 and signals,
#      marks and writes nothing; a dry run signals, marks and writes nothing.
#   C. `fleet stop <issue> --apply` on a live stub worker that ignores SIGTERM:
#      SIGTERM to its process group, SIGKILL once killGraceSeconds has passed;
#      agent-ready removed, the issue commented, stopRequested recorded.
#      A second stop finds it not running.
#   D. the next cycle reaps it `stopped`, records no escalation and no new
#      dispatch, and holds it while agent-ready is absent, cycle after cycle.
#   E. once agent-ready is back, the next cycle launches it.
#   F. POST /api/fleets/:id/actions/stop on the ui fixture fleet: a bad body is
#      a 400 that runs nothing; a good one stops the fixture worker through the
#      action runner and is logged.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src/reap.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
# setsid(1) is util-linux; macOS has none. This one calls POSIX setsid and
# execs the command, so the command keeps the pid and leads its own group.
if ! command -v setsid > /dev/null 2>&1; then
  mkdir -p "$TMP/bin"
  printf '%s\n' '#!/usr/bin/perl' 'use POSIX (); POSIX::setsid() or die "setsid: $!\n"; exec { $ARGV[0] } @ARGV or die "exec $ARGV[0]: $!\n";' > "$TMP/bin/setsid"
  chmod +x "$TMP/bin/setsid"
  PATH="$TMP/bin:$PATH"
fi
PIDS=()
GROUPS_TO_KILL=()
cleanup() {
  for g in ${GROUPS_TO_KILL[@]+"${GROUPS_TO_KILL[@]}"}; do kill -KILL -- "-$g" 2>/dev/null; done
  for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

js() { node -e "const r=require('$SRC'); $1"; }
# group_alive <pgid> -- 0 while any process of the group lives.
group_alive() { kill -0 -- "-$1" 2>/dev/null; }

# --- A. the reap outcome ---------------------------------------------------------
S="{issue:12,id:'T1.3',branch:'feat/t1-3-stop',status:'running',pid:999999,attempt:1,tier:'default',worktree:'$TMP/nowt',stopRequested:{at:'2026-12-01T00:00:00.000Z',reason:'wrong approach'}}"
assert_eq "stopped relaunch stopped" "$(js "const c=r.classify($S,{exitCode:null,logEmpty:false,livedMs:9000,logBytes:5}); console.log(c.outcome,c.next,c.reason)")" "a stopped session with no exit file is stopped, a relaunch, not vanished"
assert_eq "stopped relaunch stopped" "$(js "const c=r.classify($S,{exitCode:143,logEmpty:false}); console.log(c.outcome,c.next,c.reason)")" "a stopped session that exited 143 is stopped, not a timeout escalation"
assert_contains "$(js "console.log(r.classify($S,{exitCode:null}).detail)")" "wrong approach" "the reason is in the detail"
assert_eq "pr" "$(js "console.log(r.classify($S,{pr:{number:5,state:'OPEN'},exitCode:null}).outcome)")" "a PR on the branch still wins over the stop"
OUT=$(node - "$SRC" "$TMP" <<'JS'
const [src, T] = process.argv.slice(2);
const r = require(src);
const s = { issue: 12, id: 'T1.3', branch: 'feat/t1-3-stop', status: 'running', pid: 999999, attempt: 1, tier: 'default', worktree: T + '/nowt', logPath: T + '/none.log', exitPath: T + '/none.exit', startedAt: new Date(Date.now() - 60000).toISOString(), stopRequested: { at: new Date().toISOString(), reason: 'x' } };
const state = { sessions: { 12: s } };
const out = r.reap({ sessionTimeoutMinutes: 60, killGraceSeconds: 60 }, state, []);
console.log(out.reaped.map(x => `${x.outcome}/${x.next}/${x.reason}`).join(' '), out.requests.map(q => `${q.next}/${q.reason}`).join(' '), s.status, s.outcome, JSON.stringify(state.vanished || null));
JS
)
assert_eq "stopped/relaunch/stopped relaunch/stopped closed stopped null" "$OUT" "reap closes a stopped session, asks for a relaunch, records no vanishing"
# A group whose leader is gone and whose member lives on, as a worker that
# ignores the stop's SIGTERM leaves it until the SIGKILL.
setsid bash -c 'sleep 300 > /dev/null 2>&1 & echo $$ > "$1"' _ "$TMP/orphan.pgid" < /dev/null > /dev/null 2>&1
for _ in $(seq 1 50); do [ -s "$TMP/orphan.pgid" ] && break; sleep 0.1; done
OPG=$(cat "$TMP/orphan.pgid")
GROUPS_TO_KILL+=("$OPG")
sleep 0.2
OUT=$(node - "$SRC" "$TMP" "$OPG" <<'JS'
const [src, T, pg] = process.argv.slice(2);
const r = require(src);
const mk = stop => ({ issue: 12, id: 'T1.3', branch: 'b', status: 'running', pid: Number(pg), attempt: 1, tier: 'default', worktree: T + '/nowt', logPath: T + '/none.log', exitPath: T + '/none.exit', startedAt: new Date().toISOString(), ...(stop ? { stopRequested: { at: new Date().toISOString(), reason: 'x' } } : {}) });
const cfg = { sessionTimeoutMinutes: 60, killGraceSeconds: 60 };
const a = r.reap(cfg, { sessions: { 12: mk(true) } }, []);
const b = r.reap(cfg, { sessions: { 12: mk(false) } }, []);
console.log(a.live.length, a.reaped.length, b.live.length, b.reaped.length);
JS
)
assert_eq "1 0 0 1" "$OUT" "a stopped session whose leader is gone but whose group lives is still live; an unstopped one is judged by its leader, as before"

# --- the fixture fleet -------------------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

STUB="$TMP/stub"; LOG="$TMP/claude-log"; mkdir -p "$STUB" "$TMP/gh" "$LOG"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
# A worker that ignores SIGTERM: it records each SIGTERM it gets and keeps
# running until $LOG/release exists. Only SIGKILL ends it before that.
cat > "$STUB/claude" <<'SH'
#!/usr/bin/env bash
set -u
L="${CLAUDE_STUB_LOG:?}"; P="${FLEET_PACKAGE:-unknown}"
n=1; while [ -e "$L/$P.$n.argv" ]; do n=$((n + 1)); done
printf '%s\n' "$@" > "$L/$P.$n.argv"
trap 'echo TERM >> "$L/$P.$n.term"' TERM
echo "$$" > "$L/$P.$n.pid"
while [ ! -e "$L/release" ]; do sleep 0.1; done
printf '{"type":"result","is_error":false,"result":"released","session_id":"stub","total_cost_usd":0}\n'
SH
chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$LOG" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"

BODY=$(printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"feat/t1-3-stop","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n')
node - "$TMP/gh" "$BODY" <<'JS'
const fs = require('fs'); const [dir, body] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 12, title: 'T1.3 Stoppable one', body, state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 60,
  "killGraceSeconds": 2,
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
set_ready() { "$STUB/gh" issue edit 12 "--$1-label" agent-ready >/dev/null; } # add|remove
labels12() { "$STUB/gh" issue view 12 --repo acme/host 2>/dev/null | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).labels.map(l=>l.name).join(','))"; }
writes() { wc -l < "$TMP/gh/writes.log" | tr -d ' '; }
session() { node -e "const s=require('$TMP/state/state.json').sessions[12]; console.log($1)"; }

# Launch attempt 1 and wait for the stub to be up.
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_contains "$OUT" '"attempt": 1' "the package is launched at attempt 1"
wait_for_file "$LOG/T1.3.1.pid" || _fail "the stub worker started" "no $LOG/T1.3.1.pid"
WPID=$(session 's.pid')
GROUPS_TO_KILL+=("$WPID")
group_alive "$WPID" && _pass "the worker's process group is alive" || _fail "the worker's process group is alive" "pgid $WPID"
assert_contains "$(labels12)" "agent-ready" "agent-ready is on the issue"
W0=$(writes)

# --- B. the cycle lock is held: exit 79, nothing signalled -------------------------
node -e "
const os = require('os'); const { bootId } = require('$FLEET_DIR/src/store');
require('fs').writeFileSync('$TMP/state/cycle.lock', JSON.stringify({ pid: $$, host: os.hostname(), bootId: bootId(), startedAt: new Date().toISOString() }));"
fleet stop 12 --apply --reason 'held lock' > "$TMP/locked.out" 2> "$TMP/locked.err"; EXIT=$?
assert_eq 79 "$EXIT" "a stop while another process holds the cycle lock exits 79"
assert_contains "$(cat "$TMP/locked.err")" "fleet stop: cycle $$@" "the refusal names the lock holder"
assert_contains "$(cat "$TMP/locked.err")" "nothing signalled" "the refusal says nothing was signalled"
sleep 0.5
assert_eq "no" "$([ -e "$LOG/T1.3.1.term" ] && echo yes || echo no)" "no SIGTERM is sent while the lock is held"
group_alive "$WPID" && _pass "the worker still runs" || _fail "the worker still runs"
assert_eq "undefined" "$(session 's.stopRequested')" "no stopRequested is recorded"
assert_contains "$(labels12)" "agent-ready" "agent-ready is kept"
assert_eq "$W0" "$(writes)" "no tracker write is made"
rm -f "$TMP/state/cycle.lock"

# --- B'. a dry run -----------------------------------------------------------------
OUT=$(fleet stop 12 --reason 'just looking' 2>&1); EXIT=$?
assert_eq 0 "$EXIT" "a dry run exits 0"
assert_contains "$OUT" '"dryRun": true' "the dry run says so"
assert_contains "$OUT" "SIGTERM" "the dry run names the signal it would send"
sleep 0.5
assert_eq "no" "$([ -e "$LOG/T1.3.1.term" ] && echo yes || echo no)" "a dry run sends no signal"
assert_eq "undefined" "$(session 's.stopRequested')" "a dry run records nothing"
assert_eq "$W0" "$(writes)" "a dry run writes nothing to the tracker"

# --- B''. process identity: a reused pid is not running; a drifted legacy record is --
# set_proc_start <js expr over lstart, shift> -- rewrite the session's procStart.
set_proc_start() {
  node - "$TMP/state/state.json" "$1" <<'JS'
const fs = require('fs'); const [file, expr] = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(file, 'utf8')); const s = st.sessions[12];
const lstart = require('child_process').execFileSync('ps', ['-o', 'lstart=', '-p', String(s.pid)], { encoding: 'utf8' }).trim();
const D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = n => String(n).padStart(2, '0');
const shift = ms => { const d = new Date(Date.parse(lstart) + ms); return `${D[d.getDay()]} ${M[d.getMonth()]} ${String(d.getDate()).padStart(2, ' ')} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${d.getFullYear()}`; };
s.procStart = eval(expr);
fs.writeFileSync(file, JSON.stringify(st, null, 2));
JS
}
REAL_START=$(session 's.procStart')
set_proc_start "'jiffies:1'"
OUT=$(fleet stop 12 --reason 'reused pid' 2>&1)
assert_contains "$OUT" "not running" "a session whose recorded jiffies start differs (a reused pid) is not running"
sleep 0.5
assert_eq "no" "$([ -e "$LOG/T1.3.1.term" ] && echo yes || echo no)" "and it is not signalled"
# A record an earlier release wrote: ps lstart, drifted 5 s as btime moves on
# WSL2. Section C stops the worker through it.
set_proc_start "shift(5000)"
assert_ne "$REAL_START" "$(session 's.procStart')" "the session now carries a drifted legacy lstart record"

# --- C. stop --apply: SIGTERM, then SIGKILL after the grace -------------------------
T0=$(date +%s)
OUT=$(fleet stop 12 --apply --reason 'wrong approach' 2> "$TMP/stop.err"); EXIT=$?
T1=$(date +%s)
assert_eq 0 "$EXIT" "fleet stop --apply exits 0"
assert_file "$LOG/T1.3.1.term" "the worker got SIGTERM"
group_alive "$WPID" && _fail "the worker's process group is gone" "pgid $WPID still has a process" || _pass "the worker's process group is gone"
[ $((T1 - T0)) -ge 2 ] && _pass "SIGKILL came only after killGraceSeconds" || _fail "SIGKILL came only after killGraceSeconds" "stop took $((T1 - T0)) s, killGraceSeconds is 2"
assert_contains "$OUT" '"SIGKILL"' "the report names the SIGKILL"
assert_eq "wrong approach" "$(session 's.stopRequested.reason')" "stopRequested records the reason"
assert_nonempty "$(session 's.stopRequested.at')" "stopRequested records the time"
assert_not_contains "$(labels12)" "agent-ready" "agent-ready is removed from the issue"
assert_contains "$(cat "$TMP/gh/comments.json")" "Stopped by the coordinator: wrong approach" "the issue is commented with the reason"

OUT=$(fleet stop 12 --apply --reason again 2>&1); EXIT=$?
assert_eq 0 "$EXIT" "a stop of a session that is not live exits 0"
assert_contains "$OUT" "not running" "and says it is not running"
assert_eq 1 "$(grep -c '^comment acme/host 12$' "$TMP/gh/writes.log")" "and comments nothing more"

# --- D. the next cycle: stopped, no escalation, held -------------------------------
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "the reaping cycle exits 0"
assert_eq "stopped relaunch stopped" "$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); const x=r.reaped.find(x=>x.issue===12)||{}; console.log(x.outcome,x.next,x.reason)" <<<"$OUT")" "the reap records outcome stopped"
assert_eq "0" "$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(r.escalations.length)" <<<"$OUT")" "no escalation is recorded"
assert_not_contains "$OUT" "worker-vanished" "the stop is not a vanishing"
assert_contains "$OUT" 'held: no agent-ready label' "the relaunch is held without agent-ready"
assert_eq "retry stopped" "$(session 's.status + " " + s.outcome')" "the session is kept for retry"
assert_eq "1" "$(node -e "console.log(require('$TMP/state/state.json').dispatches['T1.3'].length)")" "no new dispatch is recorded"
assert_eq "1" "$(ls "$LOG" | grep -c '\.argv$')" "no worker is launched"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_contains "$OUT" 'held: no agent-ready label' "the next cycle holds it again"
assert_eq "1" "$(ls "$LOG" | grep -c '\.argv$')" "still no worker is launched"

# --- E. agent-ready is back: the next cycle launches it ----------------------------
touch "$LOG/release"
set_ready add
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "the cycle after the label is back exits 0"
assert_eq "1 1" "$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); const l=r.launched.filter(l=>l.issue===12); console.log(l.length, (l[0]||{}).attempt)" <<<"$OUT")" "the package is launched again, at the same attempt"
assert_eq "0" "$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(r.escalations.length)" <<<"$OUT")" "still no escalation"
assert_eq "1" "$(node -e "console.log(require('$TMP/state/state.json').dispatches['T1.3'].length)")" "the relaunch adds no dispatch, so it counts toward no cap"
wait_for_file "$LOG/T1.3.2.argv" && _pass "the relaunched worker runs" || _fail "the relaunched worker runs" "no $LOG/T1.3.2.argv"
assert_eq "undefined" "$(session 's.stopRequested')" "the new session carries no stopRequested"
GROUPS_TO_KILL+=("$(session 's.pid')")

# --- F. the UI action --------------------------------------------------------------
FIX="$FLEET_DIR/tests/fixtures/ui"
# A worker that leads its own process group, as a launched one does, so a stop
# of the group signals nothing of this shell's.
setsid sleep 300 > /dev/null 2>&1 < /dev/null &
LPID=$!
PIDS+=("$LPID")
GROUPS_TO_KILL+=("$LPID")
sleep 0.2
assert_eq "$LPID" "$(ps -o pgid= -p "$LPID" | tr -d ' ')" "the fixture worker leads its own process group"
FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$LPID" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
CFG="$FX/fleet/fleet.config.json"
USTATE=$(node -e "console.log(require('$FLEET_DIR/src/config').loadConfig('$CFG').stateDir)")
( GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root" FLEET_UI_DIST="$TMP/no-dist" exec node "$FLEET_DIR/bin/fleet-ui.js" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" ) &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
post() { curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data-binary "$2" "$BASE$1"; }
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
A=/api/fleets/fleet/actions/stop
ulines() { if [ -f "$USTATE/ui-actions.jsonl" ]; then wc -l < "$USTATE/ui-actions.jsonl" | tr -d ' '; else echo 0; fi; }

assert_eq 400 "$(status "$(post $A '{"reason":"x"}')")" "a stop with no issue is a 400"
assert_eq 400 "$(status "$(post $A '{"issue":"12","reason":"x"}')")" "an issue that is not a number is a 400"
assert_eq 400 "$(status "$(post $A '{"issue":-3,"reason":"x"}')")" "an issue that is not a positive integer is a 400"
assert_eq 400 "$(status "$(post $A '{"issue":12}')")" "a stop with no reason is a 400"
assert_eq 400 "$(status "$(post $A '{"issue":12,"reason":"   "}')")" "a blank reason is a 400"
assert_eq 0 "$(ulines)" "a refused stop runs and logs nothing"
group_alive "$LPID" && _pass "the fixture worker still runs after the refusals" || _fail "the fixture worker still runs after the refusals"

R=$(post $A '{"issue":12,"reason":"from the ui"}')
assert_eq 200 "$(status "$R")" "a stop with an issue and a reason is a 200"
assert_eq '["stop","12","--apply","--reason","from the ui","--config","'"$CFG"'"] 0' "$(body "$R" | node -e "const b=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify(b.args), b.exit)")" "it runs fleet stop <issue> --apply --reason <reason> and exits 0"
sleep 0.2
group_alive "$LPID" && _fail "the fixture worker is stopped" "pgid $LPID still has a process" || _pass "the fixture worker is stopped"
assert_eq "from the ui" "$(node -e "console.log(require('$USTATE/state.json').sessions[12].stopRequested.reason)")" "stopRequested is recorded on the fixture session"
assert_eq "stop" "$(tail -n 1 "$USTATE/ui-actions.jsonl" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).action)")" "the stop is logged to ui-actions.jsonl"
assert_contains "$(cat "$FX/gh-root/acme__host/comments.json")" "Stopped by the coordinator: from the ui" "the fixture issue is commented"

finish
