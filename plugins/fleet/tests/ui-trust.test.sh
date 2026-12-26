#!/usr/bin/env bash
# Fixture test for the fleet-ui trust routes (G0.4): src/ui/routes/trust.js.
#   GET  /api/fleets/:id/trust          -> { file, targets: [{ repo, localPath, key, trusted, error, packages }] }
#   POST /api/fleets/:id/actions/trust  body { key } -> projects[key].hasTrustDialogAccepted = true,
#        a backup first, the file's other keys and mode kept; 400 for a key no target has;
#        409 for a file that does not parse, with nothing written.
# CLAUDE_CONFIG_FILE is a temp file in every case: the real ~/.claude.json is never read.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
TFIX="$FLEET/tests/fixtures/ui-trust"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
sum() { cksum < "$1"; }
mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }

FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
ROOT="$FX/fleet"
CFG="$ROOT/fleet.config.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"

# The newest cycle record holds launch-trust alarms for #14 and #15 on acme/api;
# an older one holds #12, which is not open.
for f in "$TFIX"/2026*.json; do sed "s|@ROOT@|$ROOT|g" "$f" > "$ROOT/state/cycles/$(basename "$f")"; done

# Claude Code's file, in a temp directory, mode 600, acme/api not yet trusted.
mkdir -p "$TMP/home"
CC="$TMP/home/claude.json"
sed "s|@ROOT@|$ROOT|g" "$TFIX/claude.json" > "$CC"
chmod 600 "$CC"
export CLAUDE_CONFIG_FILE="$CC"
backups() { ls "$CC".bak-* 2>/dev/null | wc -l | tr -d ' '; }

# --- the server: the fixture fleet and a drop fleet (a peer) -------------------------------
FLEET_UI_DIST="$TMP/no-dist" node "$BIN" --config "$CFG" --drop "$FLEET/tests/fixtures/ui-drop/valid" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
req() {
  local args=(-s -w '\n%{http_code}' -X "$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE")
  [ $# -ge 3 ] && args+=(--data-binary "$3")
  curl "${args[@]}" "$BASE$2"
}
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
get() { req GET /api/fleets/fleet/trust; }
post() { req POST /api/fleets/fleet/actions/trust "$1"; }
# api <expression tail> -- acme/api's entry in the last response, $R.
api() { body "$R" | js "b.targets.find(t => t.repo === 'acme/api')$1"; }

# --- no token: 401 on both routes ------------------------------------------------------------
assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/fleets/fleet/trust")" "GET without a token: 401"
assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H "Origin: $BASE" --data-binary '{"key":"x"}' "$BASE/api/fleets/fleet/actions/trust")" "POST without a token: 401"

# --- GET: the untrusted target and the packages its alarm holds -------------------------------
R=$(get)
assert_eq "200" "$(status "$R")" "GET: 200"
assert_eq "$CC" "$(body "$R" | js 'b.file')" "GET: file is CLAUDE_CONFIG_FILE"
assert_eq "acme/api,acme/web" "$(body "$R" | js 'b.targets.map(t => t.repo).join(",")')" "GET: one entry per target"
assert_eq "$ROOT/api" "$(api '.key')" "GET: acme/api's key is its main clone"
assert_eq "$ROOT/api" "$(api '.localPath')" "GET: acme/api's localPath"
assert_eq "false" "$(api '.trusted')" "GET: acme/api is not trusted"
assert_eq "null" "$(api '.error')" "GET: acme/api reads with no error"
assert_eq "[14,15]" "$(api '.packages')" "GET: acme/api names the packages its open launch-trust alarm holds (not #12, not #16)"
assert_eq "[]" "$(body "$R" | js 'b.targets.find(t => t.repo === "acme/web").packages')" "GET: acme/web holds no package"
KEY=$(api '.key')

# --- POST with a key that is not a target's: 400, file unchanged -------------------------------
SUM0=$(sum "$CC")
for k in '"/somewhere/else"' '""' '42' 'null'; do
  R=$(post "{\"key\":$k}")
  assert_eq "400" "$(status "$R")" "POST key $k: 400"
done
assert_eq "400" "$(status "$(post '[]')")" "POST a body that is not an object: 400"
assert_eq "400" "$(status "$(req POST /api/fleets/fleet/actions/trust)")" "POST no body: 400"
assert_eq "$SUM0" "$(sum "$CC")" "a bad key: the file is byte-unchanged"
assert_eq "0" "$(backups)" "a bad key: no backup"

# --- POST with a file that does not parse: 409, file unchanged, no backup ----------------------
cp "$CC" "$TMP/good.json"
printf '{ "projects": { broken\n' > "$CC"
chmod 600 "$CC"
SUMB=$(sum "$CC")
R=$(post "{\"key\":\"$KEY\"}")
assert_eq "409" "$(status "$R")" "POST to a file that does not parse: 409"
assert_contains "$(body "$R" | js 'b.error')" "$CC" "409: the message names the file"
assert_eq "$SUMB" "$(sum "$CC")" "409: the file is byte-unchanged"
assert_eq "0" "$(backups)" "409: no backup"
R=$(get)
assert_eq "200" "$(status "$R")" "GET with a file that does not parse: 200"
assert_contains "$(api '.error')" "cannot read" "GET with a file that does not parse: each target carries the error"
cp "$TMP/good.json" "$CC"
chmod 600 "$CC"

# --- POST with its key: the flag set, a backup, other keys and the mode kept ------------------
ORIG=$(cat "$CC")
R=$(post "{\"key\":\"$KEY\"}")
assert_eq "200" "$(status "$R")" "POST with acme/api's key: 200"
assert_eq "true" "$(api '.trusted')" "POST: answers the GET shape, acme/api trusted"
assert_eq "[14,15]" "$(api '.packages')" "POST: the packages are still named (the alarm clears next cycle)"
assert_eq "true" "$(js "b.projects['$KEY'].hasTrustDialogAccepted" < "$CC")" "POST: the flag is set in the file"
assert_eq "1" "$(backups)" "POST: one backup"
BAK=$(ls "$CC".bak-* 2>/dev/null | head -n 1)
assert_eq "$ORIG" "$(cat "$BAK" 2>/dev/null)" "POST: the backup is the old file, byte for byte"
assert_eq "600" "$(mode "$CC")" "POST: the file keeps its mode"
# Every other key and value, as parsed, is unchanged.
EXPECT=$(printf '%s' "$ORIG" | js "(b.projects['$KEY'].hasTrustDialogAccepted = true, JSON.stringify(b))")
assert_eq "$EXPECT" "$(js 'JSON.stringify(b)' < "$CC")" "POST: every other key and value is kept, in order"
assert_eq "0" "$(ls -a "$TMP/home" | grep -c '\.tmp')" "POST: no temp file left"

R=$(get)
assert_eq "true" "$(api '.trusted')" "a second GET: trusted: true"

# A key with no entry yet gets one.
WKEY=$(body "$R" | js 'b.targets.find(t => t.repo === "acme/web").key')
R=$(post "{\"key\":\"$WKEY\"}")
assert_eq "200 true" "$(status "$R") $(body "$R" | js 'b.targets.find(t => t.repo === "acme/web").trusted')" "POST a key with no entry: 200, trusted"
assert_eq '{"hasTrustDialogAccepted":true}' "$(js "JSON.stringify(b.projects['$WKEY'])" < "$CC")" "POST a key with no entry: the entry is made"
assert_eq "2" "$(backups)" "a second POST: a second backup"

# --- a peer has no local trust: 404 -----------------------------------------------------------
assert_eq "404" "$(status "$(req GET /api/fleets/drop-valid/trust)")" "GET for a drop fleet (a peer): 404"
# An action on a peer is a 403, as every action is (guardRoutes, src/ui/peers.js).
assert_eq "403" "$(status "$(req POST /api/fleets/drop-valid/actions/trust "{\"key\":\"$KEY\"}")")" "POST for a drop fleet (a peer): 403, as other actions"
assert_eq "404" "$(status "$(req GET /api/fleets/nope/trust)")" "an unknown fleet: 404"

finish
