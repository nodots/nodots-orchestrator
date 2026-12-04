#!/usr/bin/env bash
# Fixture test for the fleet-ui server (U0.2): bin/fleet-ui.js and src/ui/server.js.
# Node and curl only, no browser. The server binds 127.0.0.1 on an ephemeral port;
# every request below is checked for the status the package issue names.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
# UI_TEST_BIN swaps the bin, so the suite can run itself against one that never starts.
BIN="${UI_TEST_BIN:-$FLEET/bin/fleet-ui.js}"
SERVER="$FLEET/src/ui/server.js"
assert_file "$BIN" "bin/fleet-ui.js exists"
assert_file "$SERVER" "src/ui/server.js exists"
assert_file "$FLEET/src/ui/routes/health.js" "src/ui/routes/health.js exists"
if [ -x "$BIN" ]; then _pass "bin/fleet-ui.js is executable"; else _fail "bin/fleet-ui.js is executable" "no exec bit: $BIN"; fi

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# A config the real loadConfig accepts; pluginRoot defaults to the repo-layout sibling.
CFG="$TMP/fleet.config.json"
printf '{"repo":"acme/host","epic":1,"targets":[{"repo":"api","localPath":"./api"}],"workers":{"a":{"mode":"local"}}}\n' > "$CFG"
CFG2="$TMP/second.config.json"
printf '{"repo":"acme/other","epic":2,"targets":[{"repo":"web","localPath":"./web"}],"workers":{"b":{"mode":"local"}}}\n' > "$CFG2"

# A dist root, and a secret beside it that traversal must not reach.
DIST="$TMP/www/dist"
mkdir -p "$DIST/assets"
printf '<!doctype html><title>fleet</title>\n' > "$DIST/index.html"
printf 'console.log(1)\n' > "$DIST/assets/app.js"
printf 'TOP-SECRET\n' > "$TMP/www/secret.txt"

# start_ui <dist> <out file> [config ...] -- start the bin (default config: $CFG),
# wait for its URL line, set URL/PORT/TOKEN. Returns 1 if the bin exits or never prints it.
start_ui() {
  local dist=$1 out=$2; shift 2
  local args=() c
  for c in "${@:-$CFG}"; do args+=(--config "$c"); done
  FLEET_UI_DIST="$dist" node "$BIN" "${args[@]}" --port 0 > "$out" 2> "$out.err" &
  local pid=$!
  PIDS+=("$pid")
  local i=0
  until grep -q '^http://' "$out" 2>/dev/null; do
    if [ "$i" -ge 100 ] || ! kill -0 "$pid" 2>/dev/null; then
      sleep 0.1; grep -q '^http://' "$out" 2>/dev/null && break
      echo "fleet-ui did not start: $(cat "$out.err")"; return 1
    fi
    sleep 0.1; i=$((i + 1))
  done
  URL=$(grep '^http://' "$out" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
  TOKEN=${URL##*#token=}
}

# must_start <dist> <out file> [config ...] -- start_ui, or record a failure and stop the suite non-zero.
must_start() {
  start_ui "$@" || { _fail "fleet-ui starts (dist $1)" "the server did not start; nothing after this can be checked"; finish; }
}

# wrong_token <token> -- a token of the same length that differs from <token> by construction:
# the last character is replaced by one it is not.
wrong_token() { case "${1: -1}" in 0) printf '%s1' "${1%?}" ;; *) printf '%s0' "${1%?}" ;; esac; }

# raw <request bytes> -- send bytes on a socket to $PORT, print the whole response.
raw() {
  node -e '
    const s = require("net").connect(+process.argv[1], "127.0.0.1", () => s.write(process.argv[2]));
    let d = ""; s.on("data", c => d += c); s.on("close", () => process.stdout.write(d));
    s.on("error", e => process.stdout.write("socket error " + e.code));' "$PORT" "$1"
}

# code <curl args...> -- the status code only.
code() { curl -s --path-as-is -o /dev/null -w '%{http_code}' "$@"; }

must_start "$DIST" "$TMP/ui.out"
BASE="http://127.0.0.1:$PORT"
AUTH="Authorization: Bearer $TOKEN"

# --- startup line ------------------------------------------------------------
assert_eq "1" "$(grep -c '^http://' "$TMP/ui.out")" "the URL is printed once"
assert_contains "$URL" "http://127.0.0.1:$PORT/#token=" "the URL is loopback with the token in the fragment"
assert_eq "64" "${#TOKEN}" "the token is 32 random bytes, hex"

# --- token -------------------------------------------------------------------
assert_eq "401" "$(code "$BASE/api/health")" "/api/health without a token: 401"
# wrong_token must differ for any token, including the ones that end in the digit it writes.
for T in "$(printf '%064d' 0)" "$(printf '%063d1' 0)" "$TOKEN"; do
  assert_ne "$T" "$(wrong_token "$T")" "wrong_token differs from the token ...${T: -4}"
  W=$(wrong_token "$T"); assert_eq "${#T}" "${#W}" "wrong_token keeps the length of the token ...${T: -4}"
done
assert_eq "401" "$(code -H "Authorization: Bearer $(wrong_token "$TOKEN")" "$BASE/api/health")" "/api/health with a wrong token: 401"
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
assert_eq "200" "$(code -H "$AUTH" -H "Host: LOCALHOST:$PORT" "$BASE/api/health")" "Host LOCALHOST:<port> (upper case) is accepted"
assert_eq "200" "$(code -H "$AUTH" -H "Host: LocalHost:$PORT" "$BASE/api/health")" "Host LocalHost:<port> (mixed case) is accepted"
assert_eq "421" "$(code -H "$AUTH" -H "Host: EVIL.EXAMPLE:$PORT" "$BASE/api/health")" "Host EVIL.EXAMPLE:<port> (upper case): 421"
CRLF=$'\r\n'
NOHOST=$(raw "GET /api/health HTTP/1.1${CRLF}Authorization: Bearer $TOKEN${CRLF}Connection: close${CRLF}${CRLF}")
assert_contains "$NOHOST" "HTTP/1.1 421" "HTTP/1.1 with no Host header, with the token: 421"
assert_contains "$NOHOST" "frame-ancestors 'none'" "the no-Host 421 carries the CSP"
NOHOST10=$(raw "GET / HTTP/1.0${CRLF}${CRLF}")
assert_contains "$NOHOST10" " 421 " "HTTP/1.0 with no Host header: 421"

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
# A request Node's parser rejects never reaches the handler; the clientError handler answers it.
GARBAGE=$(raw "GARBAGE${CRLF}${CRLF}")
assert_contains "$GARBAGE" "HTTP/1.1 400" "an unparsable request (GARBAGE): 400"
assert_contains "$GARBAGE" "Content-Security-Policy: default-src 'self'; frame-ancestors 'none'" "the parser-error 400 carries the CSP"
assert_contains "$GARBAGE" "Cache-Control: no-store" "the parser-error 400 carries Cache-Control: no-store"
assert_contains "$GARBAGE" "X-Content-Type-Options: nosniff" "the parser-error 400 carries nosniff"
BIG=$(head -c 20000 /dev/zero | tr '\0' 'a')
BIGHDR=$(raw "GET / HTTP/1.1${CRLF}Host: 127.0.0.1:$PORT${CRLF}X-Big: $BIG${CRLF}${CRLF}")
assert_contains "$BIGHDR" "HTTP/1.1 431" "a header block over Node's limit: 431"
assert_contains "$BIGHDR" "frame-ancestors 'none'" "the 431 carries the CSP"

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
must_start "$TMP/no-such-dist" "$TMP/ui2.out"
assert_eq "503" "$(code "http://127.0.0.1:$PORT/")" "no dist directory: GET / is 503"
assert_contains "$(curl -s "http://127.0.0.1:$PORT/")" "npm --prefix $FLEET/ui ci && npm --prefix $FLEET/ui run build" "the 503 names the build command, with the plugin's own ui folder"

# --- bind address and flags ------------------------------------------------------------
OUT=$(node "$BIN" --config "$CFG" --host 0.0.0.0 2>&1); RC=$?
assert_eq "64" "$RC" "--host 0.0.0.0 exits 64"
assert_contains "$OUT" "127.0.0.1" "the refusal says the server binds 127.0.0.1 only"
node "$BIN" --config "$CFG" --host=0.0.0.0 > /dev/null 2>&1; assert_eq "64" "$?" "--host=0.0.0.0 exits 64"
node "$BIN" --config "$CFG" --port nope > /dev/null 2>&1; assert_eq "64" "$?" "--port nope exits 64"
node "$BIN" --config "$CFG" --bogus > /dev/null 2>&1; assert_eq "64" "$?" "an unknown flag exits 64"
node "$BIN" --config "$TMP/missing.json" --port 0 > /dev/null 2>&1; assert_eq "64" "$?" "a config that does not load exits 64"

# --- --config twice --------------------------------------------------------------------
must_start "$DIST" "$TMP/ui3.out" "$CFG" "$CFG2"
BODY=$(curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT/api/health")
assert_eq "$CFG,$CFG2" "$(node -e "console.log(JSON.parse(process.argv[1]).fleets.join(','))" "$BODY")" "--config twice: /api/health lists both config files, in order"
node "$BIN" --config "$CFG" --config "$TMP/missing.json" --port 0 > /dev/null 2>&1; assert_eq "64" "$?" "--config twice, the second does not load: exits 64"

# --- route loader ------------------------------------------------------------------------
# route_dir <name> <file> <contents> [<file> <contents> ...] -- a routes directory under $TMP; prints its path.
route_dir() {
  local d="$TMP/routes-$1"; shift; mkdir -p "$d"
  while [ "$#" -ge 2 ]; do printf '%s\n' "$2" > "$d/$1"; shift 2; done
  printf '%s' "$d"
}
# load_routes <dir> -- "loaded <METHOD path>,..." or "threw <message>".
load_routes() {
  node -e "
    try { const r = require('$SERVER').loadRoutes(process.argv[1]); console.log('loaded ' + r.map(x => x.method + ' ' + x.path).join(',')); }
    catch (e) { console.log('threw ' + e.message); }" "$1"
}
R_A="{method:'GET',path:'/api/a',handler:()=>({})}"
assert_eq "loaded GET /api/a,POST /api/a" "$(load_routes "$(route_dir ok a.js "module.exports=[$R_A,{method:'POST',path:'/api/a',handler:()=>({})}]" readme.txt 'not a route')")" "loadRoutes loads every route in *.js and skips other files"
assert_contains "$(load_routes "$(route_dir notarray a.js "module.exports=$R_A")")" "must export an array" "loadRoutes: a file that does not export an array throws"
assert_contains "$(load_routes "$(route_dir lower a.js "module.exports=[{method:'get',path:'/api/a',handler:()=>({})}]")")" "method must be" "loadRoutes: a lower-case method throws"
assert_contains "$(load_routes "$(route_dir nomethod a.js "module.exports=[{path:'/api/a',handler:()=>({})}]")")" "method must be" "loadRoutes: a missing method throws"
assert_contains "$(load_routes "$(route_dir nullroute a.js "module.exports=[null]")")" "method must be" "loadRoutes: a null route throws"
assert_contains "$(load_routes "$(route_dir badpath a.js "module.exports=[{method:'GET',path:'/health',handler:()=>({})}]")")" "path must start with /api/" "loadRoutes: a path outside /api/ throws"
assert_contains "$(load_routes "$(route_dir nohandler a.js "module.exports=[{method:'GET',path:'/api/a',handler:'x'}]")")" "handler must be a function" "loadRoutes: a handler that is not a function throws"
assert_contains "$(load_routes "$(route_dir dupsame a.js "module.exports=[$R_A,$R_A]")")" "GET /api/a is defined twice" "loadRoutes: a route defined twice in one file throws"
assert_contains "$(load_routes "$(route_dir dupacross a.js "module.exports=[$R_A]" b.js "module.exports=[$R_A]")")" "GET /api/a is defined twice" "loadRoutes: a route defined in two files throws"
assert_contains "$(load_routes "$FLEET/src/ui/routes")" "loaded " "loadRoutes: the shipped routes load"
assert_contains "$(load_routes "$FLEET/src/ui/routes")" "GET /api/health" "loadRoutes: the shipped routes include GET /api/health"

# --- path parameters (U0.3-D1 on #270) ------------------------------------------------------
R_P="{method:'GET',path:'/api/f/:id/x',handler:()=>({})}"
assert_eq "loaded GET /api/f/:id/x" "$(load_routes "$(route_dir param a.js "module.exports=[$R_P]")")" "loadRoutes: a path with a :name segment loads"
assert_contains "$(load_routes "$(route_dir dupparam a.js "module.exports=[$R_P,{method:'GET',path:'/api/f/:other/x',handler:()=>({})}]")")" "is defined twice" "loadRoutes: two patterns that differ only in a parameter's name are a duplicate"
assert_contains "$(load_routes "$(route_dir badparam a.js "module.exports=[{method:'GET',path:'/api/f/:/x',handler:()=>({})}]")")" "parameter" "loadRoutes: a ':' segment with no name throws"
assert_contains "$(load_routes "$(route_dir twiceparam a.js "module.exports=[{method:'GET',path:'/api/f/:id/:id',handler:()=>({})}]")")" "parameter" "loadRoutes: a parameter name used twice in one path throws"
# route_probe <request path> ... -- start a server on routes that echo what they were given;
# print "<status> <body>" per request, one per line.
route_probe() {
  node -e "
    const http = require('http');
    const { startServer } = require('$SERVER');
    const echo = tag => ({ params, query }) => ({ tag, params, query: query ? Object.fromEntries(query) : null });
    const routes = [
      { method: 'GET', path: '/api/f/:id/x', handler: echo('pattern') },
      { method: 'POST', path: '/api/f/:id/x', handler: echo('pattern-post') },
      { method: 'GET', path: '/api/f/new/x', handler: echo('exact') },
      { method: 'GET', path: '/api/plain', handler: echo('plain') },
      { method: 'GET', path: '/api/a/:one/b/:two', handler: echo('two') },
    ];
    startServer({ port: 0, fleets: [], routes, token: 't'.repeat(64) }).then(async ({ server, port }) => {
      for (const p of process.argv.slice(1)) {
        const out = await new Promise(res => http.get({ host: '127.0.0.1', port, path: p, headers: { Authorization: 'Bearer ' + 't'.repeat(64) } }, r => {
          let d = ''; r.on('data', c => d += c); r.on('end', () => res(r.statusCode + ' ' + d.trim()));
        }));
        console.log(out);
      }
      server.close();
    });" "$@"
}
PROBE=$(route_probe /api/f/fleet-1/x '/api/f/a%20b/x?limit=2&refresh=1' /api/f/new/x /api/plain /api/a/1/b/2 /api/f//x /api/f/z/x/extra /api/f/z '/api/f/%E0%A4%A/x' '/api/f/%ZZ/nowhere')
line() { printf '%s\n' "$PROBE" | sed -n "${1}p"; }
assert_eq '200 {"tag":"pattern","params":{"id":"fleet-1"},"query":{}}' "$(line 1)" "a :id segment matches one path segment and reaches the handler as params.id"
assert_eq '200 {"tag":"pattern","params":{"id":"a b"},"query":{"limit":"2","refresh":"1"}}' "$(line 2)" "a parameter is URL-decoded, and the query string reaches the handler as query"
assert_eq '200 {"tag":"exact","params":{},"query":{}}' "$(line 3)" "an exact path wins over a pattern that also matches"
assert_eq '200 {"tag":"plain","params":{},"query":{}}' "$(line 4)" "an exact path works as before, with empty params"
assert_eq '200 {"tag":"two","params":{"one":"1","two":"2"},"query":{}}' "$(line 5)" "two parameters in one path"
assert_eq '404' "$(line 6 | cut -d' ' -f1)" "an empty segment does not match a parameter: 404"
assert_eq '404' "$(line 7 | cut -d' ' -f1)" "a parameter does not match across a /: 404"
assert_eq '404' "$(line 8 | cut -d' ' -f1)" "a shorter path does not match a pattern: 404"
assert_eq '400' "$(line 9 | cut -d' ' -f1)" "a parameter that is not valid percent-encoding: 400"
assert_eq '404' "$(line 10 | cut -d' ' -f1)" "bad percent-encoding on a path no route serves: 404, not 400"

ADDR=$(node -e "
  const { startServer } = require('$SERVER');
  startServer({ port: 0, fleets: [] }).then(({ server }) => {
    const a = server.address(); console.log(a.address, a.family, a.port > 0); server.close();
  }).catch(e => { console.error(e); process.exit(1); });")
assert_eq "127.0.0.1 IPv4 true" "$ADDR" "the listening socket is 127.0.0.1 (server.address())"

# --- a server that does not start fails the suite -------------------------------------------
# Run this file again against a bin that exits at once: it must record a FAIL and exit non-zero.
if [ -z "${UI_TEST_BIN:-}" ]; then
  printf '#!/usr/bin/env node\nprocess.stderr.write("boom\\n"); process.exit(1);\n' > "$TMP/broken-ui.js"
  chmod +x "$TMP/broken-ui.js"
  SELF=$(UI_TEST_BIN="$TMP/broken-ui.js" bash "$FLEET/tests/ui-server.test.sh" 2>&1); RC=$?
  assert_ne "0" "$RC" "the suite exits non-zero when fleet-ui does not start"
  assert_contains "$SELF" "FAIL  fleet-ui starts" "the suite records the start failure as a FAIL"
fi

finish
