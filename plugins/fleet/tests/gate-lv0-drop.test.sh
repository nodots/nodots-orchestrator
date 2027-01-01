#!/usr/bin/env bash
# LV0 gate, server half: a snapshot written by `fleet export` (L0.1), moved by
# fleet-ship-snapshot (L0.2) and read by `fleet ui --drop` (L0.3) is the same
# fleet the fleet's own machine sees, and every way it can go wrong is refused.
# On a copy of fixtures/uv3/ (its setup.sh), with its gh; no network:
#
#   the fleet   uv3's `other`, acme/other#7, as its own machine has it; a real
#               cycle runs there first, so the snapshot carries a cycle record
#   server A    fleet-ui --config <other's config>: the reference answers
#   server B    fleet-ui --drop <drop dir>#lab alone, from a directory with no
#               fleet.config.json, with a gh that logs any call and exits 1
#
#   1. fleet export --out on `other`; its gh calls hold no write.
#   2. fleet-ship-snapshot through tests/stubs/sftp into the drop directory;
#      the shipped snapshot.json is the exported file, with no L-D3 key, no
#      string starting with /, and no fixture root.
#   3. Round trip: B's packages, cycles and alarms for drop-lab equal A's for
#      `other` (rows but launchable, false on B; edges; cycle ids; open
#      alarms); B's sessions equal A's minus the L-D3 keys and stateDir.
#   4. B's gh log is empty after every read route, /api/programs and
#      /api/fleet-status.
#   5. Refusals: every non-GET route under /api/fleets/drop-lab/ is 403 and
#      runs nothing; snapshot.json.tmp alone (a rename that failed) is a 502;
#      a truncated file and fleet-snapshot/2 are each a 502 naming the fault;
#      an export with a leaked path exits 70 and ships nothing.
#   6. Staleness: FLEET_DROP_STALE_MINUTES=1 and `at` an hour old: stale.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
UV3="$FLEET/tests/fixtures/uv3"
UI="$FLEET/bin/fleet-ui.js"
CLI="$FLEET/bin/fleet.js"
SHIP="$FLEET/bin/fleet-ship-snapshot"
SFTP="$FLEET/tests/stubs/sftp"
SNAP_JS="$FLEET/src/snapshot.js"
DROP=drop-lab

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

FX="$TMP/fx"
bash "$UV3/setup.sh" "$FX" "$$" > "$TMP/setup.out" 2>&1 || { _fail "fixtures/uv3/setup.sh sets the fleets up" "$(cat "$TMP/setup.out")"; finish; }
_pass "fixtures/uv3/setup.sh sets the fleets up"
CFG="$FX/other/fleet.config.json"
CALLS="$FX/calls.log"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES
export FLEET_UI_DIST="$TMP/no-dist"

# An action that got through would run this and leave its mark.
printf '%s\n' "require('fs').appendFileSync('$TMP/fleet-ran', process.argv.slice(2).join(' ') + '\n');" > "$TMP/fleet-stub.js"

# start <name> <gh> [args...] -- fleet-ui in $TMP/cwd-<name>; sets URL, BASE, TOKEN.
start() {
  local name="$1" gh="$2"; shift 2
  mkdir -p "$TMP/cwd-$name"
  (cd "$TMP/cwd-$name" && GH_BIN="$gh" FLEET_UI_FLEET_BIN="$TMP/fleet-stub.js" exec node "$UI" --port 0 "$@") > "$TMP/$name.out" 2> "$TMP/$name.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$TMP/$name.out" 2>/dev/null && break; sleep 0.1; done
  URL=$(grep '^http://' "$TMP/$name.out" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#'); TOKEN=${URL##*#token=}; BASE="http://127.0.0.1:$PORT"
}
stop_last() { local p="${PIDS[${#PIDS[@]}-1]}"; kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; unset 'PIDS[${#PIDS[@]}-1]'; }
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
withcode() { curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
send() { curl -s -w '\n%{http_code}' -X "$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data-binary "$3" "$BASE$2"; }
# ship <drop dir> <file> -- fleet-ship-snapshot through the sftp stub into <drop dir>.
ship() { SFTP_BIN="$SFTP" SFTP_STUB_LOG="$TMP/sftp-log" SFTP_STUB_ROOT="$1" sh "$SHIP" --file "$2" --dest fleet-drop@ui-host; }

# --- a cycle on the fleet's own machine, so the snapshot carries a record ----------------------
OUT=$(GH_BIN="$FX/bin/gh" node "$CLI" cycle --apply --json --config "$CFG" 2> "$TMP/cycle.err"); RC=$?
assert_eq "0" "$RC" "fleet cycle --apply on other exits 0 ($(cat "$TMP/cycle.err"))"
CYCLE=$(printf '%s' "$OUT" | js 'b.cycleId')
assert_contains "$CYCLE" "Z-" "the cycle names its id"

# --- server A: the reference answers, on the fleet's own config --------------------------------
start a "$FX/bin/gh" --config "$CFG"
if [ -z "$URL" ]; then _fail "server A starts on other's config" "$(cat "$TMP/a.err")"; finish; fi
_pass "server A starts on other's config"
AID=$(get /api/fleets | js 'b.fleets[0].id')
assert_eq "acme/other 7" "$(get /api/fleets | js 'b.fleets[0].repo + " " + b.fleets[0].epic')" "server A serves acme/other#7 (as $AID)"
REF_PK=$(get "/api/fleets/$AID/packages")
REF_SE=$(get "/api/fleets/$AID/sessions")
REF_CY=$(get "/api/fleets/$AID/cycles?limit=20")
REF_AL=$(get "/api/fleets/$AID/alarms")
stop_last
assert_eq "O1.1,O1.2" "$(printf '%s' "$REF_PK" | js 'b.packages.map(p => p.id).join(",")')" "reference: other's packages"
assert_eq "$CYCLE" "$(printf '%s' "$REF_CY" | js 'b.cycles.map(c => c.cycleId).join(",")')" "reference: the one cycle record"
assert_eq "true" "$(printf '%s' "$REF_SE" | js '"stateDir" in b')" "reference: A's sessions carry stateDir"

# --- 1. fleet export --out on other ----------------------------------------------------------------
: > "$CALLS"
mkdir -p "$TMP/out"
EXPORT="$TMP/out/snapshot.json"
ERR=$(GH_BIN="$FX/bin/gh" node "$CLI" export --config "$CFG" --out "$EXPORT" --host lab-box 2>&1 >/dev/null); RC=$?
assert_eq "0" "$RC" "fleet export --out on other exits 0 ($ERR)"
assert_nonempty "$(cat "$CALLS")" "the export read the tracker"
assert_contains "$(cat "$CALLS")" '"acme/other"' "the export read acme/other"
assert_empty "$(node -e "
  const W = /^(edit|comment|create|close|reopen|merge|label|delete|ready|review|lock|unlock|transfer|pin|unpin)$/;
  for (const l of require('fs').readFileSync('$CALLS', 'utf8').split('\n').filter(Boolean)) {
    const { argv } = JSON.parse(l);
    const write = argv[0] !== 'auth' && (W.test(argv[1] || '') || (argv[0] === 'api' && argv.some((a, i) => /^(-X|--method)$/.test(argv[i - 1] || '') && a.toUpperCase() !== 'GET') ) || (argv[0] === 'api' && argv.some(a => /^(-f|-F|--field|--raw-field)$/.test(a)) && argv[1] !== 'graphql'));
    if (write) console.log(argv.join(' '));
  }")" "the export's gh log holds no write call"
assert_empty "$(cat "$FX/other/gh/writes.log" | grep -v '^comment acme/other 7' )" "the stub took no write but the cycle's one comment"
assert_eq "1" "$(lines "$FX/other/gh/writes.log")" "the export added no write to the stub"

# --- 2. ship it into the drop directory --------------------------------------------------------------
mkdir -p "$TMP/drop"
ERR=$(ship "$TMP/drop" "$EXPORT" 2>&1); RC=$?
assert_eq "0" "$RC" "fleet-ship-snapshot through the sftp stub exits 0 ($ERR)"
assert_eq "snapshot.json" "$(ls -A "$TMP/drop" | tr '\n' ' ' | sed 's/ $//')" "the drop directory holds snapshot.json alone"
assert_eq "$(cksum < "$EXPORT")" "$(cksum < "$TMP/drop/snapshot.json" 2>/dev/null)" "the shipped snapshot.json is the exported file, byte for byte"
S=$(cat "$TMP/drop/snapshot.json" 2>/dev/null || echo '{}')
assert_eq "fleet-snapshot/1 lab-box acme/other 7" "$(printf '%s' "$S" | js '[b.schema, b.host, b.fleet.repo, b.fleet.epic].join(" ")')" "the snapshot is other's: schema, host, repo, epic"
FOUND=$(printf '%s' "$S" | node -e "
  const bad = new Set(require('$SNAP_JS').REMOVED); const hits = [];
  const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (bad.has(k)) hits.push(k); walk(x); } };
  walk(JSON.parse(require('fs').readFileSync(0, 'utf8'))); console.log('hits:' + [...new Set(hits)].join(','));")
assert_eq "hits:" "$FOUND" "the shipped snapshot holds no L-D3 key at any depth"
STRS=$(printf '%s' "$S" | node -e '
  const out = []; const walk = v => { if (typeof v === "string") out.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); walk(x); } };
  walk(JSON.parse(require("fs").readFileSync(0, "utf8"))); console.log(out.join("\n"));')
assert_contains "$STRS" "acme/other" "every string and key of the shipped snapshot is read"
assert_empty "$(printf '%s\n' "$STRS" | grep '^/')" "the shipped snapshot holds no string starting with /"
assert_not_contains "$S" "$FX" "the shipped snapshot holds no fixture root path"
assert_not_contains "$S" "$TMP" "the shipped snapshot holds no path under the test's temp root"

# --- server B: the drop alone, with a gh that must not run -------------------------------------------
mkdir -p "$TMP/nogh"
GHLOG="$TMP/nogh/calls.log"
: > "$GHLOG"
printf '#!/bin/sh\necho "$*" >> "%s"\necho "gh must not be called for a drop fleet" >&2\nexit 1\n' "$GHLOG" > "$TMP/nogh/gh"
chmod 755 "$TMP/nogh/gh"
PATH="$TMP/nogh:$PATH" start b "$TMP/nogh/gh" --drop "$TMP/drop#lab"
if [ -z "$URL" ]; then _fail "server B starts on --drop <dir>#lab alone" "$(cat "$TMP/b.err")"; finish; fi
_pass "server B starts on --drop <dir>#lab alone"
assert_eq "$DROP true lab-box acme/other 7" "$(get /api/fleets | js 'b.fleets.map(f => [f.id, f.drop, f.host, f.repo, f.epic].join(" ")).join(",")')" "/api/fleets on B: drop-lab alone, other's repo and epic, host lab-box"

# --- 3. round trip ---------------------------------------------------------------------------------------
PK=$(get "/api/fleets/$DROP/packages")
assert_eq "$(printf '%s' "$REF_PK" | js 'b.packages.map(r => ({ ...r, launchable: false }))')" "$(printf '%s' "$PK" | js 'b.packages')" \
  "packages: B's rows equal A's, launchable false"
assert_eq "false,false" "$(printf '%s' "$PK" | js 'b.packages.map(r => r.launchable).join(",")')" "packages: every row on B is launchable: false"
assert_eq "$(printf '%s' "$REF_PK" | js 'b.edges')" "$(printf '%s' "$PK" | js 'b.edges')" "packages: B's edges equal A's"
assert_eq "lab-box false" "$(printf '%s' "$PK" | js 'b.snapshot.host + " " + b.snapshot.stale')" "packages: snapshot host, and a fresh snapshot is not stale"
assert_eq "$(printf '%s' "$REF_CY" | js 'b.cycles.map(c => c.cycleId)')" "$(get "/api/fleets/$DROP/cycles?limit=20" | js 'b.cycles.map(c => c.cycleId)')" "cycles: B's cycle ids equal A's"
AL=$(get "/api/fleets/$DROP/alarms")
assert_eq "$(printf '%s' "$REF_AL" | js 'b.open')" "$(printf '%s' "$AL" | js 'b.open')" "alarms: B's open alarms equal A's"
assert_eq "$(printf '%s' "$REF_AL" | js 'b.resolved')" "$(printf '%s' "$AL" | js 'b.resolved')" "alarms: B's resolved alarms equal A's"
EXPECT_SE=$(printf '%s' "$REF_SE" | node -e "
  const s = require('$SNAP_JS'); const b = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  delete b.stateDir; console.log(JSON.stringify(s.scrub(b).value));")
assert_eq "$EXPECT_SE" "$(get "/api/fleets/$DROP/sessions" | js 'b')" "sessions: B's equal A's minus the L-D3 keys and stateDir"

# --- 4. no gh on B for any read --------------------------------------------------------------------------
for path in /api/fleets "/api/fleets/$DROP/packages?refresh=1" "/api/fleets/$DROP/sessions" "/api/fleets/$DROP/cycles" "/api/fleets/$DROP/alarms" /api/programs /api/fleet-status; do
  assert_eq "200" "$(code "$path")" "B: GET $path answers 200"
done
assert_eq "acme/other#7 $DROP 1/2" "$(get /api/programs | js 'b.programs.map(p => [p.id, p.fleet, p.merged + "/" + p.total].join(" ")).join(",")')" "B: /api/programs, other's program from the snapshot"
assert_eq "false null" "$(get /api/fleet-status | js 'b.fleets["'$DROP'"].closed + " " + b.fleets["'$DROP'"].error')" "B: /api/fleet-status, open, from the snapshot's epic"
assert_empty "$(cat "$GHLOG")" "B's gh log is empty after every read route, /api/programs and /api/fleet-status"

# --- 5a. every action route on B: 403, nothing runs ------------------------------------------------------
ROUTES=$(node -e "const { loadRoutes } = require('$FLEET/src/ui/server'); for (const r of loadRoutes()) if (r.path.startsWith('/api/fleets/:id/') && r.method !== 'GET' && r.method !== 'HEAD') console.log(r.method + ' ' + r.path.slice('/api/fleets/:id/'.length));")
assert_eq "15" "$(printf '%s\n' "$ROUTES" | grep -c .)" "the server has fifteen action routes under /api/fleets/:id/, trust, merge, rerun-checks and send-back included"
while read -r method path; do
  [ -n "$method" ] || continue
  path=$(printf '%s' "$path" | sed -E 's#:[A-Za-z_]+#a#g')
  OUT=$(send "$method" "/api/fleets/$DROP/$path" '{"issue":72,"reason":"LV0 gate","repo":"acme/other"}')
  assert_eq "403" "$(printf '%s' "$OUT" | tail -n 1)" "B: $method /api/fleets/$DROP/$path: 403"
done <<< "$ROUTES"
if [ -e "$TMP/fleet-ran" ]; then _fail "the refused routes ran no fleet command" "it ran: $(cat "$TMP/fleet-ran")"; else _pass "the refused routes ran no fleet command"; fi
assert_empty "$(cat "$GHLOG")" "B's gh log is still empty after every action route"
assert_eq "$(cksum < "$EXPORT")" "$(cksum < "$TMP/drop/snapshot.json")" "the drop's snapshot.json is unchanged"
stop_last

# --- 5b. snapshots that must not be read ---------------------------------------------------------------
# A rename that failed: the put landed as snapshot.json.tmp, a valid snapshot, and nothing else.
mkdir -p "$TMP/tmp-only"
SFTP_STUB_FAIL=rename ship "$TMP/tmp-only" "$EXPORT" > /dev/null 2>&1; RC=$?
assert_eq "1" "$RC" "a rename that fails: fleet-ship-snapshot exits 1"
assert_eq "snapshot.json.tmp" "$(ls -A "$TMP/tmp-only" | tr '\n' ' ' | sed 's/ $//')" "a rename that fails leaves snapshot.json.tmp alone in the directory"
# A partial file, as a writer that is not fleet-ship-snapshot could leave it.
mkdir -p "$TMP/trunc"
head -c "$(( $(wc -c < "$EXPORT") / 2 ))" "$EXPORT" > "$TMP/trunc/snapshot.json"
ship "$TMP/trunc-ship" "$TMP/trunc/snapshot.json" > /dev/null 2>&1; RC=$?
assert_eq "64" "$RC" "fleet-ship-snapshot refuses a truncated file: exit 64"
# A schema this reader does not know.
mkdir -p "$TMP/schema-2"
node -e "const fs = require('fs'); const s = JSON.parse(fs.readFileSync('$EXPORT', 'utf8')); s.schema = 'fleet-snapshot/2'; fs.writeFileSync('$TMP/schema-2/snapshot.json', JSON.stringify(s));"

PATH="$TMP/nogh:$PATH" start c "$TMP/nogh/gh" --drop "$TMP/drop#lab" --drop "$TMP/tmp-only#tmp" --drop "$TMP/trunc#trunc" --drop "$TMP/schema-2#s2"
if [ -z "$URL" ]; then _fail "server C starts with the bad drops" "$(cat "$TMP/c.err")"; finish; fi
_pass "server C starts with the bad drops"
assert_eq "200" "$(code /api/fleets)" "C: /api/fleets answers 200 with bad snapshots among the drops"
R=$(withcode /api/fleets/drop-tmp/packages)
assert_eq "502" "$(printf '%s' "$R" | tail -n 1)" "snapshot.json.tmp alone: 502"
assert_contains "$(printf '%s' "$R" | head -n 1)" "$TMP/tmp-only/snapshot.json cannot be read: no such file" "snapshot.json.tmp alone: the 502 names snapshot.json and the fault; the tmp file is never read"
assert_eq "null" "$(get /api/fleets | js 'b.fleets.find(f => f.id === "drop-tmp").repo')" "snapshot.json.tmp alone: the list shows no repo, nothing from the tmp file"
R=$(withcode /api/fleets/drop-trunc/packages)
assert_eq "502" "$(printf '%s' "$R" | tail -n 1)" "a truncated snapshot.json: 502"
assert_contains "$(printf '%s' "$R" | head -n 1)" "$TMP/trunc/snapshot.json is not JSON" "a truncated snapshot.json: the 502 names the file and the fault"
R=$(withcode /api/fleets/drop-s2/packages)
assert_eq "502" "$(printf '%s' "$R" | tail -n 1)" "fleet-snapshot/2: 502"
assert_contains "$(printf '%s' "$R" | head -n 1)" 'schema must be \"fleet-snapshot/1\"' "fleet-snapshot/2: the 502 names the fault"
for id in drop-tmp drop-trunc drop-s2; do
  for path in sessions cycles alarms; do
    assert_eq "502" "$(code "/api/fleets/$id/$path")" "$id: $path is a 502, never an empty answer"
  done
done
assert_eq "lab-box" "$(get /api/fleets/$DROP/packages | js 'b.snapshot.host')" "C: the good drop still answers beside the bad ones"
assert_empty "$(cat "$GHLOG")" "C's gh log is empty"
stop_last

# --- 5c. an export with a leaked path exits 70 and ships nothing ---------------------------------------
NEWEST=$(ls "$FX/other/state/cycles/"*.json | LC_ALL=C sort | tail -n 1)
node -e "const fs = require('fs'); const f = process.argv[1]; const r = JSON.parse(fs.readFileSync(f, 'utf8')); r.scratchDir = process.argv[2]; fs.writeFileSync(f, JSON.stringify(r, null, 2));" "$NEWEST" "$FX/other/scratch"
DROP_SUM=$(cksum < "$TMP/drop/snapshot.json")
mkdir -p "$TMP/leak"
# As drop/fleet-ship.service runs them: the export, then the ship, which runs only when the export succeeded.
ERR=$( { GH_BIN="$FX/bin/gh" node "$CLI" export --config "$CFG" --host lab-box --out "$TMP/leak/snapshot.json" && ship "$TMP/drop" "$TMP/leak/snapshot.json"; } 2>&1 >/dev/null); RC=$?
assert_eq "70" "$RC" "an export with a leaked path exits 70"
assert_contains "$ERR" "scratchDir" "the export names the leak's JSON path"
assert_not_contains "$ERR" "$FX/other/scratch" "the export does not print the leaked value"
assert_eq "" "$(ls -A "$TMP/leak")" "the leaked export writes no file"
assert_eq "$DROP_SUM" "$(cksum < "$TMP/drop/snapshot.json")" "nothing is shipped: the drop's snapshot.json is unchanged"
assert_eq "snapshot.json" "$(ls -A "$TMP/drop" | tr '\n' ' ' | sed 's/ $//')" "nothing is shipped: no snapshot.json.tmp in the drop"

# --- 6. staleness ------------------------------------------------------------------------------------------
mkdir -p "$TMP/old"
node -e "const fs = require('fs'); const s = JSON.parse(fs.readFileSync('$EXPORT', 'utf8')); s.at = new Date(Date.now() - 3600 * 1000).toISOString(); fs.writeFileSync('$TMP/old/snapshot.json', JSON.stringify(s));"
PATH="$TMP/nogh:$PATH" FLEET_DROP_STALE_MINUTES=1 start d "$TMP/nogh/gh" --drop "$TMP/old#old" --drop "$TMP/drop#lab"
if [ -z "$URL" ]; then _fail "server D starts with FLEET_DROP_STALE_MINUTES=1" "$(cat "$TMP/d.err")"; finish; fi
_pass "server D starts with FLEET_DROP_STALE_MINUTES=1"
R=$(get /api/fleets/drop-old/packages)
assert_eq "true" "$(printf '%s' "$R" | js 'b.snapshot.stale')" "FLEET_DROP_STALE_MINUTES=1, at an hour old: packages.snapshot.stale is true"
assert_eq "true" "$(printf '%s' "$R" | js 'b.snapshot.ageSeconds >= 3600 && b.snapshot.ageSeconds < 3660')" "an hour-old snapshot's ageSeconds is about 3600"
assert_eq "$(printf '%s' "$PK" | js 'b.packages')" "$(printf '%s' "$R" | js 'b.packages')" "a stale snapshot is still shown, its rows as before"
assert_empty "$(cat "$GHLOG")" "D's gh log is empty"
stop_last

finish
