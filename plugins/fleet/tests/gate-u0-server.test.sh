#!/usr/bin/env bash
# UV0 gate (#274): the fleet-ui server and the read model, together, on the ui
# fixture fleet with its stub gh, on a free port, driven with curl.
#
#   1. The printed URL is http://127.0.0.1:<port>/#token=<64 hex>; lsof and
#      server.address() show the listening socket on 127.0.0.1 only.
#   2. /api/health, /api/fleets/:id/packages and /api/fleets/:id/alarms are 401
#      without the token, 421 with Host: attacker.test, 200 with both right.
#   3. /api/fleets/:id/packages is byte-equal to fixtures/uv0/packages.expected.json,
#      with fetchedAt and the Node 22 " (line <n> column <n>)" suffix of a
#      problems[] string normalized.
#   4. With FLEET_UI_DIST at a `npm --prefix plugins/fleet/ui run build` output in
#      a temp directory, GET / is 200 and HTML.
#
# UV0_ACTUAL_OUT=<file> copies the packages body there, to inspect a mismatch.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
UI="$FLEET/ui"
BIN="$FLEET/bin/fleet-ui.js"
FIX="$FLEET/tests/fixtures/ui"
EXPECTED="$FLEET/tests/fixtures/uv0/packages.expected.json"
assert_file "$BIN" "bin/fleet-ui.js exists"
assert_file "$FIX/setup.sh" "fixtures/ui/setup.sh exists"
assert_file "$EXPECTED" "fixtures/uv0/packages.expected.json exists"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# --- the fixture fleet, with the stub gh ------------------------------------------
SETUP_OUT=$(bash "$FIX/setup.sh" "$TMP/fx" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture fleet up ${SETUP_OUT:+($SETUP_OUT)}"
CFG="$TMP/fx/fleet/fleet.config.json"
export GH_BIN="$TMP/fx/bin/gh" GH_STUB_ROOT="$TMP/fx/gh-root"

# start_ui <dist> <out file> -- start fleet-ui --config on the fixture, on a free
# port (--port 0), wait for the URL line; set PID, URL, PORT, TOKEN, BASE.
# Returns 1 if the bin exits or never prints a URL.
start_ui() {
  FLEET_UI_DIST="$1" node "$BIN" --config "$CFG" --port 0 > "$2" 2> "$2.err" &
  PID=$!
  PIDS+=("$PID")
  local i=0
  until grep -q '^http://' "$2" 2>/dev/null; do
    if [ "$i" -ge 100 ] || ! kill -0 "$PID" 2>/dev/null; then
      sleep 0.1; grep -q '^http://' "$2" 2>/dev/null && break
      echo "fleet-ui did not start: $(cat "$2.err")"; return 1
    fi
    sleep 0.1; i=$((i + 1))
  done
  URL=$(grep '^http://' "$2" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -nE 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#p')
  TOKEN=${URL##*#token=}
  BASE="http://127.0.0.1:$PORT"
}
must_start() {
  start_ui "$@" || { _fail "fleet-ui starts on the fixture config (dist $1)" "the server did not start; nothing after this can be checked"; finish; }
}

# code <curl args...> -- the status code only.
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

must_start "$TMP/no-dist" "$TMP/ui.out"

# --- 1. the URL and the bind address -------------------------------------------------
if printf '%s\n' "$URL" | grep -Eq '^http://127\.0\.0\.1:[0-9]+/#token=[0-9a-f]{64}$'; then
  _pass "1: the printed URL is http://127.0.0.1:<port>/#token=<64 hex>"
else
  _fail "1: the printed URL is http://127.0.0.1:<port>/#token=<64 hex>" "got [$URL]"
fi
assert_eq "1" "$(grep -c '^http://' "$TMP/ui.out")" "1: the URL is printed once"
assert_nonempty "$PORT" "1: the port is read from the URL"
if command -v lsof > /dev/null 2>&1; then
  LISTEN=$(lsof -nP -a -p "$PID" -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n//p' | sort -u | tr '\n' ' ')
  assert_eq "127.0.0.1:$PORT " "$LISTEN" "1: lsof shows the server listening on 127.0.0.1:<port> and nothing else"
else
  _fail "1: lsof shows the server listening on 127.0.0.1:<port> and nothing else" "lsof is not installed"
fi
ADDR=$(node -e "
  const { startServer } = require('$FLEET/src/ui/server.js');
  startServer({ port: 0, fleets: [] }).then(({ server }) => {
    const a = server.address(); console.log(a.address, a.family, a.port > 0); server.close();
  }).catch(e => { console.log('threw ' + e.message); });" 2>&1)
assert_eq "127.0.0.1 IPv4 true" "$ADDR" "1: server.address() is 127.0.0.1"

# --- 2. token and Host on each route --------------------------------------------------
ID=fleet
for r in /api/health "/api/fleets/$ID/packages" "/api/fleets/$ID/alarms"; do
  assert_eq "401" "$(code "$BASE$r")" "2: $r without the token: 401"
  assert_eq "421" "$(code -H "Authorization: Bearer $TOKEN" -H "Host: attacker.test" "$BASE$r")" "2: $r with the token and Host: attacker.test: 421"
  assert_eq "421" "$(code -H "Host: attacker.test" "$BASE$r")" "2: $r with Host: attacker.test and no token: 421"
  assert_eq "200" "$(code -H "Authorization: Bearer $TOKEN" "$BASE$r")" "2: $r with the token and the right Host: 200"
done

# --- 3. the packages body, byte for byte -------------------------------------------------
curl -s -H "Authorization: Bearer $TOKEN" -o "$TMP/packages.raw" "$BASE/api/fleets/$ID/packages?refresh=1"
# fetchedAt is the read's wall-clock time, the one field that differs per run. It is
# checked to be an ISO time, then its value alone is replaced by @FETCHED_AT@; every
# other byte of the body is compared as served.
FETCHED_RE='"fetchedAt":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z"'
assert_eq "1" "$(grep -Eo "$FETCHED_RE" "$TMP/packages.raw" | wc -l | tr -d ' ')" "3: the body carries one fetchedAt, an ISO time"
# node, not sed: BSD sed appends a newline to a last line that has none, GNU sed does not.
node -e "const fs = require('fs'); fs.writeFileSync(process.argv[2], fs.readFileSync(process.argv[1], 'latin1').replace(new RegExp(process.argv[3]), '\"fetchedAt\":\"@FETCHED_AT@\"'), 'latin1');" \
  "$TMP/packages.raw" "$TMP/packages.json" "$FETCHED_RE"
assert_eq "$(($(wc -c < "$TMP/packages.raw") - 24 + 12))" "$(wc -c < "$TMP/packages.json" | tr -d ' ')" "3: only the fetchedAt value is replaced (24 bytes for 12)"
assert_not_contains "$(cat "$TMP/packages.json")" "$TMP" "3: the body holds no path of this run's temp directory"
# A problems[] string carries the JSON.parse error text as thrown. Node 22 appends
# " (line <n> column <n>)" to it and Node 20 does not, so that suffix is stripped
# from problems[] strings, and only there; the expected file holds the text without
# it. Each changed string is re-serialized and swapped in place, so every other byte
# is still compared as served. Prints how many strings it changed.
LINECOL_N=$(node -e "
  const fs = require('fs');
  const raw = fs.readFileSync(process.argv[1], 'utf8');
  const re = / \(line [0-9]+ column [0-9]+\)$/;
  let out = raw, n = 0;
  for (const p of JSON.parse(raw).packages || []) for (const s of p.problems || []) {
    if (!re.test(s)) continue;
    const from = JSON.stringify(s), to = JSON.stringify(s.replace(re, ''));
    if (!out.includes(from)) throw new Error('problems string not found in the body: ' + from);
    out = out.replace(from, () => to); n++;
  }
  fs.writeFileSync(process.argv[1], out, 'utf8');
  console.log(n);" "$TMP/packages.json" 2>&1)
case "$LINECOL_N" in
  0|1) _pass "3: the problems[] (line <n> column <n>) suffix is normalized ($LINECOL_N string)" ;;
  *) _fail "3: the problems[] (line <n> column <n>) suffix is normalized" "expected 0 (Node 20) or 1 (Node 22) strings, got [$LINECOL_N]" ;;
esac
[ -n "${UV0_ACTUAL_OUT:-}" ] && cp "$TMP/packages.json" "$UV0_ACTUAL_OUT"
if cmp -s "$EXPECTED" "$TMP/packages.json"; then
  _pass "3: /api/fleets/$ID/packages is byte-equal to fixtures/uv0/packages.expected.json"
else
  _fail "3: /api/fleets/$ID/packages is byte-equal to fixtures/uv0/packages.expected.json" \
    "$(diff <(node -e 'try{console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),null,1))}catch(e){console.log(require("fs").readFileSync(process.argv[1],"utf8"))}' "$EXPECTED") \
            <(node -e 'try{console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),null,1))}catch(e){console.log(require("fs").readFileSync(process.argv[1],"utf8"))}' "$TMP/packages.json") | head -n 40)
        served ($(wc -c < "$TMP/packages.json" | tr -d ' ') bytes): $(cat "$TMP/packages.json")"
fi
# The expected file is the fixture's packages: its statuses, PR numbers and edges.
SUMMARY=$(node -e "
  const b = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(b.packages.map(p => p.id + '=' + p.status + '#' + (p.pr ? p.pr.number : '-')).join(' '));
  console.log(b.edges.map(e => e.from + '>' + e.to).sort().join(','));" "$EXPECTED" 2>&1)
assert_eq "P1.1=cell:merged#101 P1.2=cell:active#- P1.3=cell:awaiting-review#201 P1.4=cell:queued#- P1.5=cell:queued#- P1.6=cell:queued#- P1.7=cell:queued#- P1.8=cell:blocked#202 P1.9=cell:queued#- P1.10=cell:queued#- P1.11=cell:queued#- P1.12=cell:blocked#-" \
  "$(printf '%s\n' "$SUMMARY" | sed -n 1p)" "3: the expected file lists the fixture's packages with their statuses and PR numbers"
assert_eq "P1.1>P1.10,P1.1>P1.11,P1.1>P1.12,P1.1>P1.2,P1.1>P1.3,P1.1>P1.4,P1.1>P1.6,P1.2>P1.5,P1.3>P1.7,P1.5>P1.7,P1.7>P1.8" \
  "$(printf '%s\n' "$SUMMARY" | sed -n 2p)" "3: the expected file holds the fixture's dependency edges"

# --- 4. a real UI build is served --------------------------------------------------------
# The build needs the UI's node_modules. CI installs them before scripts/test.sh; a
# tree without them (a fresh checkout, or the v0 gate's copy) installs them here.
if [ ! -d "$UI/node_modules" ]; then
  NPM_OUT=$(npm --prefix "$UI" ci --prefer-offline --no-audit --no-fund 2>&1); RC=$?
  assert_eq "0" "$RC" "4: npm --prefix plugins/fleet/ui ci installs the UI's dependencies $([ "$RC" -eq 0 ] || printf '%s' "$NPM_OUT" | tail -n 5)"
fi
DIST="$TMP/ui-dist"
BUILD_OUT=$(FLEET_UI_OUT="$DIST" npm --prefix "$UI" run build 2>&1); RC=$?
assert_eq "0" "$RC" "4: npm --prefix plugins/fleet/ui run build into a temp directory exits 0 $([ "$RC" -eq 0 ] || printf '%s' "$BUILD_OUT" | tail -n 5)"
assert_file "$DIST/index.html" "4: the build wrote index.html to the temp directory"
must_start "$DIST" "$TMP/ui-built.out"
HDRS=$(curl -s -D - -o "$TMP/index.out" "$BASE/")
assert_contains "$HDRS" "HTTP/1.1 200" "4: GET / with FLEET_UI_DIST at the build: 200"
assert_contains "$(printf '%s' "$HDRS" | tr 'A-Z' 'a-z')" "content-type: text/html" "4: GET / is served as text/html"
if cmp -s "$DIST/index.html" "$TMP/index.out"; then _pass "4: GET / is the built index.html"; else _fail "4: GET / is the built index.html" "the body differs from $DIST/index.html"; fi
assert_contains "$(tr 'A-Z' 'a-z' < "$TMP/index.out")" "<!doctype html>" "4: the body is an HTML document"

finish
