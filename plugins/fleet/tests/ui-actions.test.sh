#!/usr/bin/env bash
# Fixture test for the fleet-ui action runner (U2.1): src/ui/actions.js and
# src/ui/routes/actions.js.
#   POST /api/fleets/:id/actions/dry-run  -> fleet cycle --json --config <file>
#   POST /api/fleets/:id/actions/cycle    -> fleet cycle --apply --json --config <file>
#   POST /api/fleets/:id/actions/resume   -> fleet resume --reason <reason> --config <file>
# Each is an async child of $FLEET_UI_FLEET_BIN (argv array, no shell), one
# action per fleet at a time (409 naming the running one), and each run appends
# one line to <stateDir>/ui-actions.jsonl, mode 0600.
# The server runs on the fixture fleet of U0.3 with a stub fleet command; no network.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
BIN="$FLEET/bin/fleet-ui.js"
ACTIONS="$FLEET/src/ui/actions.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# mode <file> -- its permission bits, in octal.
mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
CFG="$FX/fleet/fleet.config.json"
STATE=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG').stateDir)")
LOG="$STATE/ui-actions.jsonl"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"

# A stub fleet command: records its argv, sleeps for the milliseconds in
# $STUB_SLEEP_FILE (read at each run), and prints what the real command would:
# a cycle report as JSON with a cycleId for `cycle --json`, a line for `resume`.
STUB="$TMP/fleet-stub.js"
export STUB_CALLS="$TMP/stub-calls.log" STUB_SLEEP_FILE="$TMP/sleep-ms"
: > "$STUB_CALLS"
echo 0 > "$STUB_SLEEP_FILE"
cat > "$STUB" <<'EOF'
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\n');
const wait = Number(fs.readFileSync(process.env.STUB_SLEEP_FILE, 'utf8').trim() || 0);
setTimeout(() => {
  if (argv[0] === 'cycle') {
    process.stdout.write(JSON.stringify({ cycleId: '20261201T000000Z-ab12', dryRun: !argv.includes('--apply'), alarms: [] }, null, 2) + '\n');
    process.stderr.write('cycle: 0 launched\n');
    process.exit(0);
  }
  if (argv[0] === 'resume') { process.stdout.write('latch cleared (was not latched); reason recorded.\n'); process.exit(0); }
  process.exit(64);
}, wait);
EOF

# --- the server, under umask 000 so the log's 0600 is the runner's own -------------------
( umask 000; FLEET_UI_FLEET_BIN="$STUB" FLEET_UI_DIST="$TMP/no-dist" exec node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" ) &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
# post <path> [body] -- prints the response body, a newline, then the status.
post() {
  local args=(-s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE")
  [ $# -ge 2 ] && args+=(--data-binary "$2")
  curl "${args[@]}" "$BASE$1"
}
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
A=/api/fleets/fleet/actions

# --- each action: the stub once, with the expected argv, no shell -------------------------
R=$(post "$A/dry-run")
assert_eq "200" "$(status "$R")" "dry-run: 200"
assert_eq "[\"cycle\",\"--json\",\"--config\",\"$CFG\"]" "$(tail -n 1 "$STUB_CALLS")" "dry-run: runs cycle --json --config <file>"
assert_eq "0 20261201T000000Z-ab12 true" "$(body "$R" | js '[b.exit, b.cycleId, b.report.dryRun].join(" ")')" "dry-run: the exit, the cycleId and the parsed report"
assert_eq "1" "$(lines "$STUB_CALLS")" "dry-run: one child"

R=$(post "$A/cycle")
assert_eq "200" "$(status "$R")" "cycle: 200"
assert_eq "[\"cycle\",\"--apply\",\"--json\",\"--config\",\"$CFG\"]" "$(tail -n 1 "$STUB_CALLS")" "cycle: runs cycle --apply --json --config <file>"
assert_eq "0 20261201T000000Z-ab12 false" "$(body "$R" | js '[b.exit, b.cycleId, b.report.dryRun].join(" ")')" "cycle: the exit, the cycleId and the parsed report"
assert_eq "2" "$(lines "$STUB_CALLS")" "cycle: one child"

# A reason a shell would expand: it reaches the command verbatim, and nothing runs.
REASON='latch checked; $(touch '"$TMP"'/pwned) `touch '"$TMP"'/pwned2` "quoted" & done'
R=$(post "$A/resume" "$(node -e 'console.log(JSON.stringify({ reason: process.argv[1] }))' "$REASON")")
assert_eq "200" "$(status "$R")" "resume: 200"
assert_eq "$(node -e 'console.log(JSON.stringify(["resume", "--reason", process.argv[1], "--config", process.argv[2]]))' "$REASON" "$CFG")" \
  "$(tail -n 1 "$STUB_CALLS")" "resume: runs resume --reason <reason> --config <file>, the reason as one argument"
assert_eq "no no" "$([ -e "$TMP/pwned" ] && echo yes || echo no) $([ -e "$TMP/pwned2" ] && echo yes || echo no)" "resume: no shell; the reason's \$( ) and backticks never run"
assert_eq "0" "$(body "$R" | js 'b.exit')" "resume: the exit"
assert_contains "$(body "$R" | js 'b.stdoutTail')" "latch cleared" "resume: the stdout tail"
assert_eq "3" "$(lines "$STUB_CALLS")" "resume: one child"

# --- the audit log -----------------------------------------------------------------------
assert_eq "3" "$(lines "$LOG")" "log: one line per run"
assert_eq "600" "$(mode "$LOG")" "log: mode 0600, under a umask of 000"
assert_eq "dry-run,cycle,resume" "$(node -e "console.log(require('fs').readFileSync('$LOG','utf8').trim().split('\n').map(l => JSON.parse(l).action).join(','))")" "log: the action of each run, in order"
L1=$(sed -n 1p "$LOG")
assert_eq "true [\"cycle\",\"--json\",\"--config\",\"$CFG\"] 0 20261201T000000Z-ab12 true" \
  "$(printf '%s' "$L1" | js '[!Number.isNaN(Date.parse(b.at)), JSON.stringify(b.args), b.exit, b.cycleId, b.stdoutTail.includes("cycleId")].join(" ")')" \
  "log: a line is { at, action, args, exit, cycleId, stdoutTail }"
assert_eq "false" "$(sed -n 3p "$LOG" | js '"cycleId" in b')" "log: a resume has no cycleId"

# --- resume without a reason: 400, nothing runs, nothing logged ---------------------------
for case in "no body|" "no reason|{}" "empty|{\"reason\":\"\"}" "blank|{\"reason\":\"   \"}" "not a string|{\"reason\":42}" \
            "501 chars|{\"reason\":\"$(printf 'x%.0s' $(seq 1 501))\"}" "a NUL|{\"reason\":\"a\\u0000b\"}"; do
  name=${case%%|*}; data=${case#*|}
  if [ -z "$data" ]; then R=$(post "$A/resume"); else R=$(post "$A/resume" "$data"); fi
  assert_eq "400" "$(status "$R")" "resume, $name: 400"
done
assert_eq "3" "$(lines "$STUB_CALLS")" "resume without a valid reason: runs nothing"
assert_eq "3" "$(lines "$LOG")" "resume without a valid reason: logs nothing"
R=$(post "$A/resume" "{\"reason\":\"$(printf 'x%.0s' $(seq 1 500))\"}")
assert_eq "200" "$(status "$R")" "resume, 500 chars: 200"
assert_eq "4 4" "$(lines "$STUB_CALLS") $(lines "$LOG")" "resume, 500 chars: one run, one line"

assert_eq "404" "$(status "$(post /api/fleets/nope/actions/cycle)")" "an unknown fleet is a 404"
assert_eq "4" "$(lines "$STUB_CALLS")" "an unknown fleet runs nothing"
assert_eq "405" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$A/cycle")" "a GET on an action is a 405"

# --- single-flight: two cycles at once, one 200 and one 409; reads still answer -----------
echo 2000 > "$STUB_SLEEP_FILE"
post "$A/cycle" > "$TMP/c1" & C1=$!
sleep 0.3
post "$A/cycle" > "$TMP/c2" & C2=$!
post "$A/dry-run" > "$TMP/c3" & C3=$!
sleep 0.3
T0=$(node -e 'console.log(Date.now())')
RC=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Authorization: Bearer $TOKEN" "$BASE/api/fleets")
T1=$(node -e 'console.log(Date.now())')
assert_eq "200" "$RC" "single-flight: a read during the run answers"
assert_eq "true" "$([ $((T1 - T0)) -lt 1000 ] && echo true || echo "false ($((T1 - T0)) ms)")" "single-flight: the read answers within 1 s"
wait "$C1" "$C2" "$C3"
assert_eq "200 409 409" "$(status "$(cat "$TMP/c1")") $(status "$(cat "$TMP/c2")") $(status "$(cat "$TMP/c3")")" "single-flight: the first cycle 200, a second cycle and a dry run 409"
assert_contains "$(body "$(cat "$TMP/c2")" | js 'b.error')" "cycle" "single-flight: the 409 names the running action"
assert_eq "5 5" "$(lines "$STUB_CALLS") $(lines "$LOG")" "single-flight: one child, one line"
echo 0 > "$STUB_SLEEP_FILE"
assert_eq "200" "$(status "$(post "$A/dry-run")")" "single-flight: the next action runs once the first is done"

# --- the runner: timeout, a failing action, and the lock released ------------------------
OUT=$(FLEET_UI_FLEET_BIN="$STUB" node -e "
  const fs = require('fs');
  fs.writeFileSync(process.env.STUB_SLEEP_FILE, '10000');
  const { createActionRunner } = require('$ACTIONS');
  const { loadConfig } = require('$FLEET/src/config');
  const fleet = { id: 'fleet', file: '$CFG', config: loadConfig('$CFG') };
  const r = createActionRunner({ timeoutMs: () => 300 });
  const t0 = Date.now();
  r.runExclusive(fleet, 'cycle', () => r.runFleet(fleet, ['cycle', '--apply', '--json']))
    .then(x => console.log([x.timedOut, String(x.exit), x.signal, Date.now() - t0 < 5000].join(' ')), e => console.log('error: ' + e.message));
" 2>&1)
echo 0 > "$STUB_SLEEP_FILE"
assert_eq "true null SIGKILL true" "$OUT" "runner: a run past maxCycleMinutes is killed and reported as timed out"
assert_eq "true" "$(tail -n 1 "$LOG" | js 'b.timedOut === true && b.exit === null')" "runner: the timed-out run is logged"

N=$(lines "$LOG")
OUT=$(node -e "
  const { createActionRunner } = require('$ACTIONS');
  const { loadConfig } = require('$FLEET/src/config');
  const fleet = { id: 'fleet', file: '$CFG', config: loadConfig('$CFG') };
  const r = createActionRunner();
  (async () => {
    const out = [];
    try { await r.runExclusive(fleet, 'config-save', async () => { throw new Error('disk full'); }); } catch (e) { out.push(e.message); }
    out.push(await r.runExclusive(fleet, 'config-save', async () => ({ args: ['doctor'], exit: 0, stdoutTail: 'ok' })).then(x => x.exit));
    console.log(out.join(' '));
  })().catch(e => console.log('error: ' + e.message));
" 2>&1)
assert_eq "disk full 0" "$OUT" "runner: an action that throws rethrows and frees the fleet for the next"
assert_eq "$((N + 2))" "$(lines "$LOG")" "runner: a throwing action is logged too"
assert_eq "config-save null disk full" "$(tail -n 2 "$LOG" | head -n 1 | js '[b.action, String(b.exit), b.error].join(" ")')" "runner: its line carries the error"

# A log that cannot be written: the run's own result (or error) still answers,
# with the log failure beside it, and the fleet is free for the next action.
mkdir -p "$TMP/bad-state/ui-actions.jsonl"
OUT=$(FLEET_UI_FLEET_BIN="$STUB" node -e "
  const { createActionRunner } = require('$ACTIONS');
  const { loadConfig } = require('$FLEET/src/config');
  const cfg = { ...loadConfig('$CFG'), stateDir: '$TMP/bad-state' };
  const fleet = { id: 'fleet', file: '$CFG', config: cfg };
  const r = createActionRunner();
  (async () => {
    const out = [];
    const x = await r.runExclusive(fleet, 'cycle', () => r.runFleet(fleet, ['cycle', '--apply', '--json']));
    out.push(x.exit, x.cycleId, /ui-actions.jsonl/.test(x.logError));
    try { await r.runExclusive(fleet, 'cycle', async () => { const e = new Error('could not be started'); e.status = 502; throw e; }); }
    catch (e) { out.push(e.status, e.message, /ui-actions.jsonl/.test(e.logError)); }
    out.push(r.running(fleet));
    console.log(out.join(' '));
  })().catch(e => console.log('error: ' + e.message));
" 2>/dev/null)
assert_eq "0 20261201T000000Z-ab12 true 502 could not be started true " "$OUT" "runner: a log that cannot be written keeps the run's result or error, names the log failure, frees the fleet"

OUT=$(FLEET_UI_FLEET_BIN="$TMP/no-such-fleet.js" node -e "
  const { createActionRunner } = require('$ACTIONS');
  const { loadConfig } = require('$FLEET/src/config');
  const fleet = { id: 'fleet', file: '$CFG', config: loadConfig('$CFG') };
  const r = createActionRunner();
  r.runFleet(fleet, ['cycle', '--json']).then(x => console.log([x.exit, x.cycleId === undefined, /no-such-fleet/.test(x.stderrTail)].join(' ')), e => console.log('error: ' + e.message));
" 2>&1)
assert_eq "1 true true" "$OUT" "runner: a fleet command that cannot load exits 1, no cycleId, its stderr shown"

finish
