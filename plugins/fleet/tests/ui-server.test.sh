#!/usr/bin/env bash
# Fixture test for the fleet-ui server (U0.2): bin/fleet-ui.js and src/ui/server.js.
# Node and curl only, no browser. The server binds 127.0.0.1 on an ephemeral port;
# every request below is checked for the status the package issue names.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
BIN="$FLEET/bin/fleet-ui.js"
SERVER="$FLEET/src/ui/server.js"
assert_file "$BIN" "bin/fleet-ui.js exists"
assert_file "$SERVER" "src/ui/server.js exists"
assert_file "$FLEET/src/ui/routes/health.js" "src/ui/routes/health.js exists"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# A config the real loadConfig accepts; pluginRoot defaults to the repo-layout sibling.
CFG="$TMP/fleet.config.json"
printf '{"repo":"acme/host","epic":1,"targets":[{"repo":"api","localPath":"./api"}],"workers":{"a":{"mode":"local"}}}\n' > "$CFG"

# A dist root, and a secret beside it that traversal must not reach.
DIST="$TMP/www/dist"
mkdir -p "$DIST/assets"
printf '<!doctype html><title>fleet</title>\n' > "$DIST/index.html"
printf 'console.log(1)\n' > "$DIST/assets/app.js"
printf 'TOP-SECRET\n' > "$TMP/www/secret.txt"

# start_ui <dist> <out file> -- start the bin, wait for its URL line, set URL/PORT/TOKEN.
start_ui() {
  FLEET_UI_DIST="$1" node "$BIN" --config "$CFG" --port 0 > "$2" 2> "$2.err" &
  PIDS+=("$!")
  local i=0
  until grep -q '^http://' "$2" 2>/dev/null; do
    [ "$i" -ge 100 ] && { echo "fleet-ui did not start: $(cat "$2.err")"; return 1; }
    sleep 0.1; i=$((i + 1))
  done
  URL=$(grep '^http://' "$2" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
  TOKEN=${URL##*#token=}
}

# code <curl args...> -- the status code only.
code() { curl -s --path-as-is -o /dev/null -w '%{http_code}' "$@"; }

start_ui "$DIST" "$TMP/ui.out" || { finish; }
BASE="http://127.0.0.1:$PORT"
AUTH="Authorization: Bearer $TOKEN"

# --- startup line ------------------------------------------------------------
assert_eq "1" "$(grep -c '^http://' "$TMP/ui.out")" "the URL is printed once"
assert_contains "$URL" "http://127.0.0.1:$PORT/#token=" "the URL is loopback with the token in the fragment"
assert_eq "64" "${#TOKEN}" "the token is 32 random bytes, hex"

# --- token -------------------------------------------------------------------
assert_eq "401" "$(code "$BASE/api/health")" "/api/health without a token: 401"
assert_eq "401" "$(code -H "Authorization: Bearer ${TOKEN%?}0" "$BASE/api/health")" "/api/health with a wrong token: 401"
assert_eq "401" "$(code -H "Authorization: Bearer short" "$BASE/api/health")" "/api/health with a short token: 401"
assert_eq "401" "$(code -H "Authorization: $TOKEN" "$BASE/api/health")" "/api/health with the token but no Bearer scheme: 401"
assert_eq "200" "$(code -H "$AUTH" "$BASE/api/health")" "/api/health with the token: 200"
BODY=$(curl -s -H "$AUTH" "$BASE/api/health")
assert_eq "true $CFG" "$(node -e "const b=JSON.parse(process.argv[1]); console.log(b.ok, b.fleets.join(','))" "$BODY")" "/api/health body: { ok: true, fleets: [<config file>] }"
assert_eq "200" "$(code -H "$AUTH" -H "Host: localhost:$PORT" "$BASE/api/health")" "Host localhost:<port> is accepted"
assert_eq "404" "$(code -H "$AUTH" "$BASE/api/nope")" "an unknown /api route with the token: 404"

# --- Host ----------------------------------------------------------------------
assert_eq "421" "$(code -H "$AUTH" -H "Host: evil.example:$PORT" "$BASE/api/health")" "Host evil.example:<port> with the token: 421"
assert_eq "421" "$(code -H "Host: evil.example:$PORT" "$BASE/")" "Host evil.example:<port> on a static path: 421"
assert_eq "421" "$(code -H "$AUTH" -H "Host: 127.0.0.1:1" "$BASE/api/health")" "Host on the wrong port: 421"

# --- Origin and Content-Type on non-GET -------------------------------------------
JSON="Content-Type: application/json"
assert_eq "403" "$(code -X POST -H "$AUTH" -H "$JSON" -H "Origin: http://evil.example" --data '{}' "$BASE/api/health")" "POST with a foreign Origin: 403"
assert_eq "403" "$(code -X POST -H "$AUTH" -H "$JSON" --data '{}' "$BASE/api/health")" "POST without an Origin: 403"
assert_eq "403" "$(code -X POST -H "$AUTH" -H "Origin: $BASE" -H "Content-Type: text/plain" --data '{}' "$BASE/api/health")" "POST with Content-Type text/plain: 403"
assert_eq "403" "$(code -X POST -H "$AUTH" -H "Origin: $BASE" --data '{}' "$BASE/api/health")" "POST without Content-Type application/json: 403"
assert_eq "405" "$(code -X POST -H "$AUTH" -H "Origin: $BASE" -H "$JSON" --data '{}' "$BASE/api/health")" "POST with the right Origin and Content-Type passes the checks (405: health is GET only)"
assert_eq "405" "$(code -X POST -H "$AUTH" -H "Origin: http://localhost:$PORT" -H "Content-Type: application/json; charset=utf-8" --data '{}' "$BASE/api/health")" "Origin http://localhost:<port> and a charset parameter are accepted"

# --- body size -------------------------------------------------------------------
head -c 66560 /dev/zero | tr '\0' 'a' > "$TMP/big.json"     # 65 KB
head -c 65536 /dev/zero | tr '\0' 'a' > "$TMP/limit.json"   # exactly 64 KB
assert_eq "413" "$(code -X POST -H "$AUTH" -H "Origin: $BASE" -H "$JSON" --data-binary "@$TMP/big.json" "$BASE/api/health")" "a 65 KB POST body: 413"
assert_eq "413" "$(code -X POST -H "$AUTH" -H "Origin: $BASE" -H "$JSON" -H "Transfer-Encoding: chunked" --data-binary "@$TMP/big.json" "$BASE/api/health")" "a 65 KB chunked POST body (no Content-Length): 413"
assert_eq "405" "$(code -X POST -H "$AUTH" -H "Origin: $BASE" -H "$JSON" --data-binary "@$TMP/limit.json" "$BASE/api/health")" "a 64 KB POST body is within the limit"

# --- response headers --------------------------------------------------------------
HDRS=$(curl -s -D - -o /dev/null "$BASE/")
assert_contains "$HDRS" "frame-ancestors 'none'" "a response to / carries frame-ancestors 'none'"
assert_contains "$HDRS" "Content-Security-Policy: default-src 'self'; frame-ancestors 'none'" "the CSP is default-src 'self'; frame-ancestors 'none'"
assert_contains "$HDRS" "Cache-Control: no-store" "a response to / carries Cache-Control: no-store"
assert_contains "$HDRS" "X-Content-Type-Options: nosniff" "a response to / carries nosniff"
HDRS=$(curl -s -D - -o /dev/null "$BASE/api/health")
assert_contains "$HDRS" "frame-ancestors 'none'" "a 401 carries the CSP too"

# --- static files and traversal ------------------------------------------------------
assert_eq "200" "$(code "$BASE/")" "GET / serves index.html: 200"
assert_contains "$(curl -s "$BASE/")" "<title>fleet</title>" "GET / is the dist index.html"
assert_contains "$(curl -s -D - -o /dev/null "$BASE/assets/app.js")" "Content-Type: text/javascript" "a .js asset is served as JavaScript"
assert_eq "200" "$(code -I "$BASE/")" "HEAD / without Origin or Content-Type: 200 (HEAD is a safe method)"
assert_eq "404" "$(code "$BASE/missing.js")" "a missing static file: 404"
assert_eq "404" "$(code "$BASE/../../etc/passwd")" "GET /../../etc/passwd (--path-as-is): 404"
assert_eq "404" "$(code "$BASE/%2e%2e/%2e%2e/etc/passwd")" "GET /%2e%2e/%2e%2e/etc/passwd (--path-as-is): 404"
assert_eq "404" "$(code "$BASE/../secret.txt")" "GET /../secret.txt, a file that exists beside dist: 404"
assert_eq "404" "$(code "$BASE/%2e%2e/secret.txt")" "GET /%2e%2e/secret.txt: 404"
assert_eq "404" "$(code "$BASE/%2e%2e%2fsecret.txt")" "GET /%2e%2e%2fsecret.txt (encoded slash): 404"
assert_eq "404" "$(code "$BASE/assets/..%2f..%2fsecret.txt")" "GET /assets/..%2f..%2fsecret.txt: 404"
# The two paths above stop at $TMP/etc/passwd, which does not exist. These climb to the real /etc/passwd.
DEEP=$(printf '../%.0s' $(seq 1 30)); DEEP_ENC=$(printf '%%2e%%2e/%.0s' $(seq 1 30))
assert_file /etc/passwd "/etc/passwd exists, so the deep traversal below has a real target"
assert_eq "404" "$(code "$BASE/${DEEP}etc/passwd")" "GET /../(x30)etc/passwd, which resolves to the real /etc/passwd: 404"
assert_eq "404" "$(code "$BASE/${DEEP_ENC}etc/passwd")" "GET /%2e%2e/(x30)etc/passwd: 404"
assert_not_contains "$(curl -s --path-as-is "$BASE/${DEEP}etc/passwd")$(curl -s --path-as-is "$BASE/${DEEP_ENC}etc/passwd")" "root:" "no deep traversal response carries /etc/passwd"
assert_not_contains "$(curl -s --path-as-is "$BASE/../secret.txt")$(curl -s --path-as-is "$BASE/%2e%2e/secret.txt")" "TOP-SECRET" "no traversal response carries the secret"
ln -s "$TMP/www/secret.txt" "$DIST/link.txt"
assert_eq "404" "$(code "$BASE/link.txt")" "a symlink in dist that points outside it: 404"

# --- no dist ------------------------------------------------------------------------
start_ui "$TMP/no-such-dist" "$TMP/ui2.out" || { finish; }
assert_eq "503" "$(code "http://127.0.0.1:$PORT/")" "no dist directory: GET / is 503"
assert_contains "$(curl -s "http://127.0.0.1:$PORT/")" "npm --prefix plugins/fleet/ui run build" "the 503 names the build command"

# --- bind address and flags ------------------------------------------------------------
OUT=$(node "$BIN" --config "$CFG" --host 0.0.0.0 2>&1); RC=$?
assert_eq "64" "$RC" "--host 0.0.0.0 exits 64"
assert_contains "$OUT" "127.0.0.1" "the refusal says the server binds 127.0.0.1 only"
node "$BIN" --config "$CFG" --host=0.0.0.0 > /dev/null 2>&1; assert_eq "64" "$?" "--host=0.0.0.0 exits 64"
node "$BIN" --config "$CFG" --port nope > /dev/null 2>&1; assert_eq "64" "$?" "--port nope exits 64"
node "$BIN" --config "$CFG" --bogus > /dev/null 2>&1; assert_eq "64" "$?" "an unknown flag exits 64"
node "$BIN" --config "$TMP/missing.json" --port 0 > /dev/null 2>&1; assert_eq "64" "$?" "a config that does not load exits 64"
ADDR=$(node -e "
  const { startServer } = require('$SERVER');
  startServer({ port: 0, fleets: [] }).then(({ server }) => {
    const a = server.address(); console.log(a.address, a.family, a.port > 0); server.close();
  }).catch(e => { console.error(e); process.exit(1); });")
assert_eq "127.0.0.1 IPv4 true" "$ADDR" "the listening socket is 127.0.0.1 (server.address())"

finish
