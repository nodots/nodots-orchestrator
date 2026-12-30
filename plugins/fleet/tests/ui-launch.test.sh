#!/usr/bin/env bash
# Fixture test for the fleet-ui launch action (U2.3): src/ui/routes/launch.js.
#   POST /api/fleets/:id/actions/launch, body { issue } -> fleet launch <issue> --apply --config <file>
# through the action runner of U2.1 (one action per fleet, one log line per run).
# Refused with 409, running nothing and logging nothing, when the package is
# not launchable in the read model (src/ui/model.js). The server runs on the
# fixture fleet of U0.3 with a stub fleet command; no network.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
CFG="$FX/fleet/fleet.config.json"
STATE=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG').stateDir)")
LOG="$STATE/ui-actions.jsonl"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"

# A stub fleet command: records its argv, sleeps for the milliseconds in
# $STUB_SLEEP_FILE, and prints what `fleet launch <n> --apply` prints.
STUB="$TMP/fleet-stub.js"
export STUB_CALLS="$TMP/stub-calls.log" STUB_SLEEP_FILE="$TMP/sleep-ms" STUB_OUT_FILE="$TMP/stub-out" STUB_EXIT_FILE="$TMP/stub-exit"
: > "$STUB_CALLS"
echo 0 > "$STUB_SLEEP_FILE"
cat > "$STUB" <<'EOF'
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\n');
const wait = Number(fs.readFileSync(process.env.STUB_SLEEP_FILE, 'utf8').trim() || 0);
setTimeout(() => {
  // $STUB_OUT_FILE, when it exists: its text is the run's stdout, and the exit
  // is the number in $STUB_EXIT_FILE.
  if (fs.existsSync(process.env.STUB_OUT_FILE)) {
    process.stdout.write(fs.readFileSync(process.env.STUB_OUT_FILE, 'utf8'));
    process.exit(Number(fs.readFileSync(process.env.STUB_EXIT_FILE, 'utf8').trim()));
  }
  if (argv[0] === 'launch' || argv[0] === 'cycle') {
    const n = Number(argv[1]);
    process.stdout.write(JSON.stringify({ cycleId: '20261201T000000Z-cd34', launched: argv[0] === 'launch' ? [{ issue: n, id: 'P1.4' }] : [], alarms: [], dryRun: !argv.includes('--apply') }, null, 2) + '\n');
    process.exit(0);
  }
  process.exit(64);
}, wait);
EOF

( FLEET_UI_FLEET_BIN="$STUB" FLEET_UI_DIST="$TMP/no-dist" exec node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" ) &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
post() {
  local args=(-s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE")
  [ $# -ge 2 ] && args+=(--data-binary "$2")
  curl "${args[@]}" "$BASE$1"
}
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
L=/api/fleets/fleet/actions/launch

# --- the read model agrees with this test: P1.4 (#14) is the one launchable package -------
PK=$(curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/fleets/fleet/packages")
assert_eq "14" "$(printf '%s' "$PK" | js 'b.packages.filter(p => p.launchable).map(p => p.issue).join(",")')" "fixture: #14 is the one launchable package"

# --- a package that is not launchable: 409, runs nothing, logs nothing ---------------------
# 15: dependency unmerged; 17: no worker: label; 16: worker jack is external;
# 12: has a session; 13: has a PR; 19: SCOPE.json unreadable; 21: closed;
# 22: cell:blocked; 11: merged.
for case in "15|not merged" "17|worker" "16|jack" "12|session" "13|PR" "19|SCOPE.json" "21|CLOSED" "22|cell:blocked" "11|CLOSED"; do
  n=${case%%|*}; why=${case#*|}
  R=$(post "$L" "{\"issue\":$n}")
  assert_eq "409" "$(status "$R")" "#$n not launchable: 409"
  assert_contains "$(body "$R" | js 'b.error')" "$why" "#$n: the 409 says why ($why)"
done
assert_eq "0" "$(lines "$STUB_CALLS")" "a package that is not launchable runs nothing"
assert_eq "0" "$(lines "$LOG")" "a package that is not launchable logs nothing"

# --- a body that names no issue: 400; an issue outside the epic: 404 ----------------------
for case in "no body|" "no issue|{}" "a string|{\"issue\":\"14\"}" "a fraction|{\"issue\":14.5}" "zero|{\"issue\":0}" "negative|{\"issue\":-14}" "an array|[14]"; do
  name=${case%%|*}; data=${case#*|}
  if [ -z "$data" ]; then R=$(post "$L"); else R=$(post "$L" "$data"); fi
  assert_eq "400" "$(status "$R")" "launch, $name: 400"
done
assert_eq "404" "$(status "$(post "$L" '{"issue":30}')")" "an issue of another epic: 404"
assert_eq "404" "$(status "$(post "$L" '{"issue":999}')")" "an issue the tracker does not list: 404"
assert_eq "404" "$(status "$(post /api/fleets/nope/actions/launch '{"issue":14}')")" "an unknown fleet: 404"
assert_eq "0 0" "$(lines "$STUB_CALLS") $(lines "$LOG")" "a refused body runs nothing and logs nothing"

# --- a launchable package: fleet launch <issue> --apply, once ------------------------------
R=$(post "$L" '{"issue":14}')
assert_eq "200" "$(status "$R")" "launch #14: 200"
assert_eq "[\"launch\",\"14\",\"--apply\",\"--config\",\"$CFG\"]" "$(tail -n 1 "$STUB_CALLS")" "launch #14: runs launch 14 --apply --config <file>"
assert_eq "1" "$(lines "$STUB_CALLS")" "launch #14: one child"
assert_eq "0 20261201T000000Z-cd34 14" "$(body "$R" | js '[b.exit, b.cycleId, b.report.launched[0].issue].join(" ")')" "launch #14: the exit, the cycleId and the report"
assert_eq "false" "$(body "$R" | js '"reason" in b')" "launch #14: a run that launched answers no reason"
assert_eq "1" "$(lines "$LOG")" "launch #14: one log line"
assert_eq "launch [\"launch\",\"14\",\"--apply\",\"--config\",\"$CFG\"] 0" "$(tail -n 1 "$LOG" | js '[b.action, JSON.stringify(b.args), b.exit].join(" ")')" "launch #14: the line names the launch"

# --- single-flight with the other actions: a launch while a cycle runs is 409 --------------
echo 2000 > "$STUB_SLEEP_FILE"
post /api/fleets/fleet/actions/cycle > "$TMP/c1" & C1=$!
sleep 0.5
R=$(post "$L" '{"issue":14}')
# Busy is checked before the read model: a package that is not launchable gets
# the busy 409 too, with no tracker read while the cycle runs.
R2=$(post "$L" '{"issue":15}')
wait "$C1"
echo 0 > "$STUB_SLEEP_FILE"
assert_eq "200 409" "$(status "$(cat "$TMP/c1")") $(status "$R")" "single-flight: a launch while a cycle runs is 409"
assert_contains "$(body "$R" | js 'b.error')" "cycle is running" "single-flight: the 409 names the running action"
assert_contains "$(body "$R2" | js 'b.error')" "cycle is running" "single-flight: busy is checked before the read model"
assert_eq "2 2" "$(lines "$STUB_CALLS") $(lines "$LOG")" "single-flight: the refused launch runs nothing"

# --- a run with no launch answers its reason (J0.4) ----------------------------------------
# What `fleet launch` printed decides it: the first alarm with no issue, else
# the first alarm for the issue, else null. The result is otherwise the run's.
stub_run() { # <exit> <stdout>
  printf '%s\n' "$2" > "$STUB_OUT_FILE"; echo "$1" > "$STUB_EXIT_FILE"
  R=$(post "$L" '{"issue":14}')
  rm -f "$STUB_OUT_FILE" "$STUB_EXIT_FILE"
}
stub_run 70 '{"cycleId":"c-r1","launched":[],"alarms":[{"code":"launch-trust","detail":"the workspace is not trusted","issue":14},{"code":"pulls-failed","detail":"HTTP 502: Bad Gateway"}],"dryRun":false}'
assert_eq "200 70 c-r1" "$(status "$R") $(body "$R" | js '[b.exit, b.cycleId].join(" ")')" "no launch: the run's exit and cycleId are answered as before"
assert_eq "HTTP 502: Bad Gateway" "$(body "$R" | js 'b.reason')" "no launch: reason is the first alarm with no issue, before the issue's"
assert_eq "2" "$(body "$R" | js 'b.report.alarms.length')" "no launch: the report is unchanged"
stub_run 70 '{"cycleId":"c-r2","launched":[],"alarms":[{"code":"launch-trust","detail":"the workspace is not trusted","issue":14}],"dryRun":false}'
assert_eq "the workspace is not trusted" "$(body "$R" | js 'b.reason')" "no launch: with no fleet-wide alarm, reason is the issue's alarm"
stub_run 0 '{"cycleId":"c-r3","launched":[],"alarms":[],"dryRun":false}'
assert_eq "true null" "$(body "$R" | js '("reason" in b) + " " + b.reason')" "no launch and no alarm: reason is null"
stub_run 70 'not json'
assert_eq "200 70 true null" "$(status "$R") $(body "$R" | js '[b.exit, "reason" in b, JSON.stringify(b.reason)].join(" ")')" "no report: reason is null beside the exit"
assert_eq "6 6" "$(lines "$STUB_CALLS") $(lines "$LOG")" "each of those runs is one child and one log line"

# --- the latched fleet, through the real fleet command -------------------------------------
# A second copy of the fixture, latched, served with bin/fleet.js itself:
# `fleet launch 14 --apply` exits 78 and the answer's reason is the latch detail.
FX2="$TMP/fx2"
bash "$FIX/setup.sh" "$FX2" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the latched fixture up"; finish; }
CFG2="$FX2/fleet/fleet.config.json"
STATE2=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG2').stateDir)")
node -e "const fs = require('fs'); const f = '$STATE2/state.json'; const s = JSON.parse(fs.readFileSync(f, 'utf8')); s.latched = { at: '2026-12-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' }; s.streak = 3; fs.writeFileSync(f, JSON.stringify(s, null, 2));"
( export GH_BIN="$FX2/bin/gh" GH_STUB_ROOT="$FX2/gh-root" FLEET_UI_DIST="$TMP/no-dist"; unset FLEET_UI_FLEET_BIN; exec node "$BIN" --config "$CFG2" --port 0 > "$TMP/ui2.out" 2> "$TMP/ui2.err" ) &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui2.out" 2>/dev/null && break; sleep 0.1; done
URL2=$(grep '^http://' "$TMP/ui2.out" | head -n 1)
if [ -z "$URL2" ]; then _fail "fleet-ui starts on the latched fixture" "$(cat "$TMP/ui2.err")"; finish; fi
PORT2=$(printf '%s' "$URL2" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
BASE2="http://127.0.0.1:$PORT2"
R=$(curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer ${URL2##*#token=}" -H 'Content-Type: application/json' -H "Origin: $BASE2" --data-binary '{"issue":14}' "$BASE2$L")
assert_eq "200 78" "$(status "$R") $(body "$R" | js 'b.exit')" "latched fleet: the launch runs and exits 78"
assert_eq "latched" "$(body "$R" | js 'b.report.alarms.map(a => a.code).join(",")')" "latched fleet: the report lists the latched alarm"
assert_eq 'stop condition fired at 2026-12-28T08:00:00.000Z after 3 cycles without movement; run `fleet resume --reason <text>`' "$(body "$R" | js 'b.reason')" "latched fleet: reason holds the latch detail"
assert_eq "[]" "$(body "$R" | js 'b.report.launched')" "latched fleet: nothing was launched"

assert_eq "405" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$L")" "a GET on launch is a 405"

finish
