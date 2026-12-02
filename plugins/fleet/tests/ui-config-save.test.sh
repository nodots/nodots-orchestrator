#!/usr/bin/env bash
# Fixture test for the fleet-ui config save (U2.4): src/ui/routes/config-save.js.
#   PUT /api/fleets/:id/config, body the config file's own JSON (GET's raw)
#     -> 422 with the validator's message for an invalid config, nothing written;
#        422 for a change to bins or pluginRoot, nothing written;
#        else, through the action runner (409 while an action runs, one line in
#        ui-actions.jsonl): the old file to <file>.bak-<timestamp>, the body
#        written as it was sent, then doctor, whose lines are returned.
# The server runs on the fixture fleet of U0.3 with a stub fleet command; no network.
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

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }
sum() { cksum < "$1"; }
mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
backups() { ls "$CFG".bak-* 2>/dev/null | wc -l | tr -d ' '; }

FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
CFG="$FX/fleet/fleet.config.json"
chmod 644 "$CFG"
STATE=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG').stateDir)")
LOG="$STATE/ui-actions.jsonl"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"

# A stub fleet command: records its argv, sleeps for the milliseconds in
# $STUB_SLEEP_FILE, and for doctor prints a WARN for a config without
# coordinators, an ok line naming them otherwise, as the real doctor does.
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
  if (argv[0] === 'doctor') {
    const c = JSON.parse(fs.readFileSync(argv[argv.indexOf('--config') + 1], 'utf8'));
    if (c.coordinators && c.coordinators.length) process.stdout.write(`ok    coordinators: ${c.coordinators.join(', ')}\n`);
    else process.stdout.write('WARN  coordinators: not set; fleet trusts agent-ready, cell:* and worker:* from any account\n');
    process.exit(0);
  }
  if (argv[0] === 'cycle') { process.stdout.write(JSON.stringify({ cycleId: '20261201T000000Z-ab12' }) + '\n'); process.exit(0); }
  process.exit(64);
}, wait);
EOF

# --- the server ------------------------------------------------------------------------
FLEET_UI_FLEET_BIN="$STUB" FLEET_UI_DIST="$TMP/no-dist" node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
# req <method> <path> [body] -- prints the response body, a newline, then the status.
req() {
  local args=(-s -w '\n%{http_code}' -X "$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE")
  [ $# -ge 3 ] && args+=(--data-binary "$3")
  curl "${args[@]}" "$BASE$2"
}
put() { req PUT /api/fleets/fleet/config "$1"; }
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
# edit <expression over c> -- the fixture config, as the file holds it now, changed by the expression.
edit() { node -e "const c = JSON.parse(require('fs').readFileSync('$CFG', 'utf8')); $1; console.log(JSON.stringify(c));"; }

ORIG=$(cat "$CFG")
SUM0=$(sum "$CFG")

# --- an invalid config: 422 with the validator's message, the file byte-unchanged --------
R=$(put "$(edit 'c.epic = -1')")
assert_eq "422" "$(status "$R")" "invalid: 422"
assert_eq "fleet config: epic must be a positive issue number" "$(body "$R" | js 'b.error')" "invalid: the validator's message"
R=$(put "$(edit 'c.workers.a.mode = "remote"')")
assert_eq "422 fleet config: workers.a.mode must be one of local, cloud, external" "$(status "$R") $(body "$R" | js 'b.error')" "invalid worker mode: 422 with the validator's message"
R=$(put "$(edit 'c.coordinators = ["octo", "OCTO"]')")
assert_eq "422" "$(status "$R")" "a login listed twice: 422"
assert_contains "$(body "$R" | js 'b.error')" "is listed twice" "a login listed twice: the validator's message"
for case in "an array|[]" "a string|\"x\"" "null|null" "a number|1"; do
  name=${case%%|*}; data=${case#*|}
  assert_eq "400" "$(status "$(put "$data")")" "a body that is $name: 400"
done
assert_eq "400" "$(status "$(req PUT /api/fleets/fleet/config)")" "no body: 400"
assert_eq "$SUM0" "$(sum "$CFG")" "invalid: the file is byte-unchanged"
assert_eq "0" "$(backups)" "invalid: no backup"
assert_eq "0 0" "$(lines "$STUB_CALLS") $(lines "$LOG")" "invalid: no doctor, no log line"

# --- bins and pluginRoot name the code fleet runs: 422, nothing written -------------------
for case in "bins added|c.bins = { gh: '/tmp/evil-gh' }" "pluginRoot added|c.pluginRoot = '/tmp/evil'" \
            "bins null|c.bins = null"; do
  name=${case%%|*}; expr=${case#*|}
  R=$(put "$(edit "$expr")")
  assert_eq "422" "$(status "$R")" "$name: 422"
done
assert_contains "$(body "$R" | js 'b.error')" "bins" "a bins change: the message names bins"
assert_eq "$SUM0" "$(sum "$CFG")" "bins or pluginRoot: the file is byte-unchanged"
assert_eq "0 0 0" "$(backups) $(lines "$STUB_CALLS") $(lines "$LOG")" "bins or pluginRoot: no backup, no doctor, no log line"

# --- a valid save -------------------------------------------------------------------------
NEW=$(edit 'c.coordinators = ["octo"]')
R=$(put "$NEW")
assert_eq "200" "$(status "$R")" "valid: 200"
assert_eq "1" "$(backups)" "valid: one backup"
BAK=$(ls "$CFG".bak-* 2>/dev/null | head -n 1)
assert_eq "$ORIG" "$(cat "$BAK" 2>/dev/null)" "valid: the backup is the old file, byte for byte"
assert_eq "$BAK" "$(body "$R" | js 'b.backup')" "valid: the response names the backup"
assert_eq "$(printf '%s' "$NEW" | js 'JSON.stringify(b)')" "$(js 'JSON.stringify(b)' < "$CFG")" "valid: the new file holds the body"
assert_eq "$(printf '%s' "$NEW" | js 'Object.keys(b).join(",")')" "$(js 'Object.keys(b).join(",")' < "$CFG")" "valid: the saved file holds no default the body lacked"
assert_eq "false false" "$(js '["wipCap" in b, "pluginRoot" in b].join(" ")' < "$CFG")" "valid: no default written (wipCap, pluginRoot)"
assert_eq "644" "$(mode "$CFG")" "valid: the file keeps its mode"
assert_eq "no" "$([ -e "$CFG.tmp" ] && echo yes || echo no)" "valid: no temp file left"
assert_eq "[\"doctor\",\"--config\",\"$CFG\"]" "$(tail -n 1 "$STUB_CALLS")" "valid: doctor runs on the saved file"
assert_eq "ok coordinators: octo" "$(body "$R" | js 'b.doctor.lines.map(l => l.level + " " + l.text).join("|")')" "valid: doctor's lines are returned"
assert_eq "true" "$(body "$R" | js 'b.doctor.passed')" "valid: doctor's verdict is returned"
assert_eq "1" "$(lines "$LOG")" "valid: one line in ui-actions.jsonl"
assert_eq "config-save 0" "$(tail -n 1 "$LOG" | js '[b.action, b.exit].join(" ")')" "valid: the log line names the action and doctor's exit"
R=$(req GET /api/fleets/fleet/config)
assert_eq "[\"octo\"]" "$(body "$R" | js 'JSON.stringify(b.loaded.coordinators)')" "valid: GET config reads the saved file"

# An unchanged bins or pluginRoot is not a change: a file that has none, sent with none, saves.
NEW2=$(edit 'c.coordinators = ["octo", "hubot"]')
R=$(put "$NEW2")
assert_eq "200 2 2" "$(status "$R") $(backups) $(lines "$LOG")" "a second save: 200, a second backup, a second log line"

# The server runs on what was saved, not on the config it started with.
R=$(put "$(edit 'c.epic = 2')")
assert_eq "200" "$(status "$R")" "a save of epic 2: 200"
assert_eq "2" "$(body "$(req GET /api/fleets)" | js '(b.fleets || b)[0].epic')" "after a save, the server's fleet is the saved config (epic 2)"
R=$(put "$(edit 'c.epic = 1')")
assert_eq "200 4 4" "$(status "$R") $(backups) $(lines "$LOG")" "epic back to 1: 200, a fourth backup, a fourth log line"

# --- a save while a cycle runs: 409, nothing written --------------------------------------
SUM1=$(sum "$CFG")
echo 2000 > "$STUB_SLEEP_FILE"
req POST /api/fleets/fleet/actions/cycle > "$TMP/c1" & C1=$!
for _ in $(seq 1 50); do grep -q '"cycle"' "$STUB_CALLS" && break; sleep 0.1; done
R=$(put "$(edit 'c.coordinators = ["someone-else"]')")
assert_eq "409" "$(status "$R")" "while a cycle runs: 409"
assert_contains "$(body "$R" | js 'b.error')" "cycle is running" "while a cycle runs: the 409 names the cycle"
wait "$C1"
echo 0 > "$STUB_SLEEP_FILE"
assert_eq "200" "$(tail -n 1 "$TMP/c1")" "the cycle itself: 200"
assert_eq "$SUM1" "$(sum "$CFG")" "while a cycle runs: the file is byte-unchanged"
assert_eq "4" "$(backups)" "while a cycle runs: no backup"
assert_eq "5" "$(lines "$LOG")" "while a cycle runs: the save logs nothing (the cycle's line only)"

R=$(req PUT /api/fleets/nope/config "$NEW")
assert_eq "404" "$(status "$R")" "an unknown fleet: 404"

finish
