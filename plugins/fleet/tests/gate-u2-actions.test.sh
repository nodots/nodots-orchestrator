#!/usr/bin/env bash
# UV2 gate, server half: the action surface of Phase 2 as a whole, over HTTP.
# The six actions are listed in fixtures/uv2/actions.json, in order:
#   dry-run, cycle, resume (U2.1), launch (U2.3), stop (U2.2), config save (U2.4).
# The server runs on the fixture fleet of U0.3 with fixtures/uv2/fleet-stub.cjs
# as the fleet command; it records each argv it is run with. No network.
#
#   1. Each action, with the token: 200, and the stub records exactly one argv,
#      equal to fixtures/uv2/argv.expected.json for it (@CONFIG@ the config file).
#   2. Each action without the token, or with a wrong one: 401; with a foreign
#      Origin and the token: 403. The stub records nothing, nothing is logged.
#   3. ui-actions.jsonl has one line per accepted action, in order, each with
#      the action's name and the argv it ran.
#   4. A cross-site form POST to /actions/cycle (a CORS-simple Content-Type)
#      with a valid token: 403, nothing recorded.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
UV2="$FLEET/tests/fixtures/uv2"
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
export STUB_CALLS="$TMP/stub-calls.log"
: > "$STUB_CALLS"

FLEET_UI_FLEET_BIN="$UV2/fleet-stub.cjs" FLEET_UI_DIST="$TMP/no-dist" node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
FOREIGN="http://evil.example"
WRONG=$(printf '0%.0s' $(seq 1 64))

# The six actions, from the fixture: name, method, path and body of each.
mapfile -t NAMES < <(node -e "for (const a of require('$UV2/actions.json')) console.log(a.action)")
assert_eq "dry-run cycle resume launch stop config-save" "${NAMES[*]}" "fixture: the six actions, in order"
# field <action> <method|path|body> -- the body as JSON, @CONFIG_RAW@ the config file as it is now.
field() {
  node -e "
    const a = require('$UV2/actions.json').find(x => x.action === process.argv[1]);
    if (process.argv[2] !== 'body') { console.log(a[process.argv[2]]); process.exit(0); }
    const b = a.body === '@CONFIG_RAW@' ? JSON.parse(require('fs').readFileSync('$CFG', 'utf8')) : a.body;
    console.log(b === undefined ? '' : JSON.stringify(b));
  " "$1" "$2"
}
# expected <action> -- its argv from argv.expected.json, @CONFIG@ the config file, as one JSON line.
expected() {
  node -e "console.log(JSON.stringify(require('$UV2/argv.expected.json')[process.argv[1]].map(s => s === '@CONFIG@' ? process.argv[2] : s)))" "$1" "$CFG"
}
# call <action> <token> <origin> [content-type] -- the response body, a newline, then the status.
# An empty token sends no Authorization header.
call() {
  local m p b args
  m=$(field "$1" method); p=$(field "$1" path); b=$(field "$1" body)
  args=(-s -w '\n%{http_code}' -X "$m" -H "Content-Type: ${4:-application/json}" -H "Origin: $3")
  [ -n "$2" ] && args+=(-H "Authorization: Bearer $2")
  [ -n "$b" ] && args+=(--data-binary "$b")
  curl "${args[@]}" "$BASE$p"
}
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
backups() { find "$(dirname "$CFG")" -maxdepth 1 -name 'fleet.config.json.bak-*' | wc -l | tr -d ' '; }
SUM0=$(sum "$CFG")

# --- 2. refused: no token, a wrong token, a foreign Origin; nothing runs ---------------------
for a in "${NAMES[@]}"; do
  assert_eq "401" "$(status "$(call "$a" "" "$BASE")")" "$a without the token: 401"
  assert_eq "401" "$(status "$(call "$a" "$WRONG" "$BASE")")" "$a with a wrong token: 401"
  assert_eq "403" "$(status "$(call "$a" "$TOKEN" "$FOREIGN")")" "$a with a foreign Origin and the token: 403"
done
assert_eq "0" "$(lines "$STUB_CALLS")" "refused: the stub records nothing"
assert_eq "0" "$(lines "$LOG")" "refused: nothing is logged"
assert_eq "$SUM0 0" "$(sum "$CFG") $(backups)" "refused: the config file is unchanged, no backup"

# --- 4. a cross-site form POST to /actions/cycle, with a valid token: 403 --------------------
P=$(field cycle path)
for ct in "application/x-www-form-urlencoded" "multipart/form-data; boundary=x" "text/plain"; do
  for origin in "$FOREIGN" "$BASE"; do
    R=$(curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: $ct" -H "Origin: $origin" --data-binary 'apply=1' "$BASE$P")
    assert_eq "403" "$(status "$R")" "form POST to /actions/cycle, $ct, Origin $origin, valid token: 403"
  done
done
assert_eq "0 0" "$(lines "$STUB_CALLS") $(lines "$LOG")" "form POST: the stub records nothing, nothing is logged"

# --- 1. each action with the token: one run of the stub, the expected argv -------------------
n=0
for a in "${NAMES[@]}"; do
  R=$(call "$a" "$TOKEN" "$BASE")
  assert_eq "200" "$(status "$R")" "$a with the token: 200"
  assert_eq "0" "$(body "$R" | js 'b.exit')" "$a: the run exits 0"
  n=$((n + 1))
  assert_eq "$n" "$(lines "$STUB_CALLS")" "$a: the stub records exactly one argv"
  assert_eq "$(expected "$a")" "$(tail -n 1 "$STUB_CALLS")" "$a: the argv is argv.expected.json's"
  assert_eq "$n" "$(lines "$LOG")" "$a: one line in ui-actions.jsonl"
  assert_eq "$a $(expected "$a")" "$(tail -n 1 "$LOG" | js 'b.action + " " + JSON.stringify(b.args)')" "$a: its line names it and the argv it ran"
done
assert_eq "1" "$(backups)" "config save: one backup"

# --- 3. the log: one line per accepted action, in order ---------------------------------------
assert_eq "${NAMES[*]}" "$(node -e "console.log(require('fs').readFileSync('$LOG', 'utf8').trim().split('\n').map(l => JSON.parse(l).action).join(' '))")" \
  "ui-actions.jsonl: one line per accepted action, in order"
assert_eq "true" "$(node -e "
  const ls = require('fs').readFileSync('$LOG', 'utf8').trim().split('\n').map(l => JSON.parse(l));
  console.log(ls.every(l => l.exit === 0 && !Number.isNaN(Date.parse(l.at))) && ls.every((l, i) => i === 0 || l.at >= ls[i - 1].at));
")" "ui-actions.jsonl: each line exit 0, its at a time, in time order"

finish
