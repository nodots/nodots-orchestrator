#!/usr/bin/env bash
# Fixture test for fleet-ui drop fleets (L0.3): --drop <dir>[#<label>], a
# read-only fleet served from <dir>/snapshot.json (src/ui/peers.js readDrop,
# src/ui/model.js). The server runs on drop fleets only, from a directory with
# no fleet.config.json, with a gh that fails on any call: a drop fleet makes
# no network call.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui-drop"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

# A gh that records its argv and fails: any call is a fault, and the log shows it.
mkdir -p "$TMP/bin" "$TMP/cwd"
CALLS="$TMP/calls.log"
: > "$CALLS"
printf '#!/bin/sh\necho "$*" >> "%s"\necho "gh must not be called for a drop fleet" >&2\nexit 1\n' "$CALLS" > "$TMP/bin/gh"
chmod 755 "$TMP/bin/gh"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES
export GH_BIN="$TMP/bin/gh" PATH="$TMP/bin:$PATH"
# An action that got through would run this, and leave its mark.
printf '%s\n' "require('fs').writeFileSync('$TMP/fleet-ran', process.argv.slice(2).join(' '));" > "$TMP/fleet-stub.js"
export FLEET_UI_FLEET_BIN="$TMP/fleet-stub.js"
export FLEET_UI_DIST="$TMP/no-dist"

# aged <dir> <seconds> -- a copy of valid/ in <dir> whose snapshot is <seconds> old.
aged() {
  mkdir -p "$1"
  node -e "const fs = require('fs'); const s = JSON.parse(fs.readFileSync('$FIX/valid/snapshot.json', 'utf8')); s.at = new Date(Date.now() - $2 * 1000).toISOString(); fs.writeFileSync('$1/snapshot.json', JSON.stringify(s, null, 2));"
}
aged "$TMP/fresh" 0
aged "$TMP/ten" 600
aged "$TMP/old" 3600
touch "$TMP/plain-file"

# start <out> [args...] -- fleet-ui in $TMP/cwd (no fleet.config.json there); sets URL, BASE, TOKEN.
start() {
  local out="$1"; shift
  (cd "$TMP/cwd" && exec node "$BIN" --port 0 "$@") > "$TMP/$out.out" 2> "$TMP/$out.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$TMP/$out.out" 2>/dev/null && break; sleep 0.1; done
  URL=$(grep '^http://' "$TMP/$out.out" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#'); TOKEN=${URL##*#token=}; BASE="http://127.0.0.1:$PORT"
}
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
withcode() { curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
send() { curl -s -w '\n%{http_code}' -X "$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data "$3" "$BASE$2"; }

# --- --drop is parsed, and a malformed one is a usage error -------------------------------------
for bad in "$TMP/nowhere" "$TMP/plain-file" "$FIX/valid#" "$FIX/valid#a b" "$FIX/valid#x/y" "#lab"; do
  OUT=$(cd "$TMP/cwd" && node "$BIN" --drop "$bad" 2>&1); RC=$?
  assert_eq "64" "$RC" "--drop $bad is a usage error"
  assert_contains "$OUT" "--drop" "--drop $bad: the error names the flag"
done
OUT=$(cd "$TMP/cwd" && node "$BIN" --drop 2>&1); RC=$?
assert_eq "64" "$RC" "--drop with no value is a usage error"
OUT=$(cd "$TMP/cwd" && FLEET_DROP_STALE_MINUTES=soon node "$BIN" --drop "$FIX/valid" 2>&1); RC=$?
assert_eq "64" "$RC" "FLEET_DROP_STALE_MINUTES that is not a number of minutes is a usage error"
assert_contains "$OUT" "FLEET_DROP_STALE_MINUTES" "the error names FLEET_DROP_STALE_MINUTES"
assert_contains "$(node "$BIN" --help 2>&1)" "--drop <dir>[#<label>]" "--help shows --drop"

# --- the server on drop fleets only ----------------------------------------------------------------
start ui --drop "$FIX/valid#lab" --drop "$TMP/fresh#fresh" --drop="$TMP/ten#ten" --drop "$TMP/old#old" \
  --drop "$FIX/tmp-only" --drop "$FIX/truncated#trunc" --drop "$FIX/schema-2"
if [ -z "$URL" ]; then _fail "fleet-ui starts on --drop alone, with no config" "$(cat "$TMP/ui.err")"; finish; fi
_pass "fleet-ui starts on --drop alone, with no config"

# --- /api/fleets ---------------------------------------------------------------------------------
R=$(withcode /api/fleets)
assert_eq "200" "$(printf '%s' "$R" | tail -n 1)" "/api/fleets answers 200 with bad snapshots among the drops"
FLEETS=$(printf '%s' "$R" | head -n 1)
assert_eq "drop-lab,drop-fresh,drop-ten,drop-old,drop-tmp-only,drop-trunc,drop-schema-2" "$(printf '%s' "$FLEETS" | js 'b.fleets.map(f => f.id).join(",")')" "a drop fleet's id is drop-<label or dir basename>"
assert_eq '[true,true,"lab-box","acme/drop-host",10,"2026-12-15T12:05:00.000Z"]' "$(printf '%s' "$FLEETS" | js '((f) => [f.peer, f.drop, f.host, f.repo, f.epic, f.at])(b.fleets[0])')" "drop-lab: peer, drop, host, repo, epic and at from the snapshot"
assert_eq "$FIX/valid drop:$FIX/valid" "$(printf '%s' "$FLEETS" | js 'b.fleets[0].dir + " " + b.fleets[0].file')" "drop-lab: dir and file"
assert_eq '["acme/drop-host","acme/svc"]' "$(printf '%s' "$FLEETS" | js 'b.fleets[0].targets')" "drop-lab: the snapshot's targets"
assert_eq '{"a":"local","b":"cloud","x":"external"}' "$(printf '%s' "$FLEETS" | js 'b.fleets[0].workers')" "drop-lab: the snapshot's workers"
assert_eq '[true,true,null,null,null,null,null,null]' "$(printf '%s' "$FLEETS" | js '((f) => [f.peer, f.drop, f.host, f.at, f.repo, f.epic, f.targets, f.workers])(b.fleets[5])')" "drop-trunc: listed, with null where the snapshot cannot be read"
assert_eq "true" "$(printf '%s' "$FLEETS" | js 'b.fleets[4].repo === null && b.fleets[6].repo === null')" "drop-tmp-only and drop-schema-2: listed, repo null"

# --- the four read answers -----------------------------------------------------------------------
R=$(get /api/fleets/drop-lab/packages)
assert_eq "D1.1,D1.2,D1.3" "$(printf '%s' "$R" | js 'b.packages.map(p => p.id).join(",")')" "packages: the snapshot's rows"
assert_eq "drop-lab true true" "$(printf '%s' "$R" | js '[b.fleet, b.peer, b.drop].join(" ")')" "packages: fleet, peer and drop"
assert_eq "false,false,false" "$(printf '%s' "$R" | js 'b.packages.map(p => p.launchable).join(",")')" "packages: every row launchable: false (D1.3 is launchable in the snapshot)"
assert_eq "cell:queued b" "$(printf '%s' "$R" | js 'b.packages[2].status + " " + b.packages[2].worker')" "packages: the rows' other fields are the snapshot's"
assert_eq '[{"from":"D1.1","to":"D1.2"},{"from":"D1.1","to":"D1.3"}]' "$(printf '%s' "$R" | js 'b.edges')" "packages: the snapshot's edges"
assert_eq "2026-12-15T12:04:30.000Z" "$(printf '%s' "$R" | js 'b.fetchedAt')" "packages: fetchedAt is the snapshot's"
assert_eq "false" "$(printf '%s' "$R" | js '"summary" in b')" "packages: no summary"
assert_eq "lab-box 2026-12-15T12:05:00.000Z true" "$(printf '%s' "$R" | js '[b.snapshot.host, b.snapshot.at, b.snapshot.stale].join(" ")')" "packages: snapshot host, at, and stale for a day-old snapshot"
R=$(get /api/fleets/drop-lab/sessions)
assert_eq '2 12 true' "$(printf '%s' "$R" | js '[b.streak, b.sessions[0].issue, b.sessions[0].alive].join(" ")')" "sessions: the snapshot's"
assert_eq "false" "$(printf '%s' "$R" | js '"stateDir" in b')" "sessions: no stateDir"
assert_eq "20261215T120000Z-bbb,20261215T110000Z-aaa" "$(get /api/fleets/drop-lab/cycles | js 'b.cycles.map(c => c.cycleId).join(",")')" "cycles: the snapshot's, newest first"
assert_eq "20261215T120000Z-bbb" "$(get '/api/fleets/drop-lab/cycles?limit=1' | js 'b.cycles.map(c => c.cycleId).join(",")')" "cycles: limit keeps the newest"
assert_eq "400" "$(code '/api/fleets/drop-lab/cycles?limit=0')" "cycles: a bad limit is a 400"
R=$(get /api/fleets/drop-lab/alarms)
assert_eq "20261215T120000Z-bbb stale-pr budget" "$(printf '%s' "$R" | js '[b.newest, b.open.map(a => a.code), b.resolved.map(a => a.code)].join(" ")')" "alarms: the snapshot's"

# --- unblock: the snapshot's queued alarms as a read-only guide (J0.6) -----------------------------
R=$(get /api/fleets/drop-lab/unblock)
assert_eq 'true|["alarm:stale-pr#12"]' "$(printf '%s' "$R" | js 'b.readOnly + "|" + JSON.stringify(b.items.map(i => i.id))')" "unblock: read-only; the open alarm is an item, the resolved one is not"
assert_eq '["hold","ack","keep"]|ack|#12 stale-pr|null|null' "$(printf '%s' "$R" | js '((i) => JSON.stringify(i.options.map(o => o.key)) + "|" + [i.recommended, i.decisionId, String(i.class), String(i.url)].join("|"))(b.items[0])')" "unblock: its options, the recommended one, a decision id by issue, no class and no URL"
assert_eq 'fix|true|true|PR acme/svc#7 has had no push for 3 days' "$(printf '%s' "$R" | js '((i) => [i.kind, Boolean(i.meaning), Boolean(i.action), i.question].join("|"))(b.items[0])')" "unblock: the catalog's kind, meaning and action, and the alarm's detail"

# --- stale: FLEET_DROP_STALE_MINUTES, default 30 --------------------------------------------------
assert_eq "false" "$(get /api/fleets/drop-fresh/packages | js 'b.snapshot.stale')" "default 30 min: a snapshot from now is not stale"
assert_eq "false" "$(get /api/fleets/drop-ten/packages | js 'b.snapshot.stale')" "default 30 min: a snapshot 10 min old is not stale"
assert_eq "true 3600" "$(get /api/fleets/drop-old/packages | js 'b.snapshot.stale + " " + (b.snapshot.ageSeconds >= 3600 && b.snapshot.ageSeconds < 3660 ? 3600 : b.snapshot.ageSeconds)')" "default 30 min: a snapshot an hour old is stale, ageSeconds about 3600"

# --- refresh=1 reads the file again; otherwise it is cached ----------------------------------------
get '/api/fleets/drop-fresh/packages?refresh=1' > /dev/null
node -e "const fs = require('fs'); const f = '$TMP/fresh/snapshot.json'; const s = JSON.parse(fs.readFileSync(f, 'utf8')); s.host = 'lab-box-2'; fs.writeFileSync(f, JSON.stringify(s));"
assert_eq "lab-box" "$(get /api/fleets/drop-fresh/packages | js 'b.snapshot.host')" "a second read inside the TTL is served from the cache"
assert_eq "lab-box-2" "$(get '/api/fleets/drop-fresh/packages?refresh=1' | js 'b.snapshot.host')" "refresh=1 reads the file again"

# --- programs and fleet-status, from the snapshot's epic -----------------------------------------
R=$(get /api/programs)
assert_eq "acme/drop-host#10|Drop program D|drop-lab|1/3|null" "$(printf '%s' "$R" | js '((p) => [p.id, p.title, p.fleet, p.merged + "/" + p.total, String(p.error)].join("|"))(b.programs.find(p => p.id === "acme/drop-host#10"))')" "programs: the drop fleet's program, from the snapshot's epic"
assert_eq "true" "$(printf '%s' "$R" | js 'b.programs.find(p => p.id === "acme/drop-host#10").fleets.includes("drop-old")')" "programs: drops of one epic are one program"
assert_contains "$(printf '%s' "$R" | js 'b.programs.find(p => p.fleet === "drop-trunc").error')" "$FIX/truncated/snapshot.json" "programs: a bad snapshot is its program's error, naming the file"
R=$(get /api/fleet-status)
assert_eq "false null" "$(printf '%s' "$R" | js 'b.fleets["drop-lab"].closed + " " + b.fleets["drop-lab"].error')" "fleet-status: drop-lab is open, from the snapshot's epic"
assert_contains "$(printf '%s' "$R" | js 'b.fleets["drop-schema-2"].error')" "fleet-snapshot/2" "fleet-status: a bad snapshot is an error, not closed"

# --- every non-GET route: 403, naming the drop directory; nothing run ------------------------------
ROUTES=$(node -e "const { loadRoutes } = require('$FLEET/src/ui/server'); for (const r of loadRoutes()) if (r.path.startsWith('/api/fleets/:id/') && r.method !== 'GET' && r.method !== 'HEAD') console.log(r.method + ' ' + r.path.slice('/api/fleets/:id/'.length));")
assert_nonempty "$ROUTES" "the server has action routes under /api/fleets/:id/"
while read -r method path; do
  [ -n "$method" ] || continue
  path=$(printf '%s' "$path" | sed -E 's#:[A-Za-z_]+#a#g')
  OUT=$(send "$method" "/api/fleets/drop-lab/$path" '{"issue":13,"reason":"go","repo":"acme/drop-host"}')
  assert_eq "403" "$(printf '%s' "$OUT" | tail -n 1)" "$method $path on a drop fleet: 403"
  assert_contains "$(printf '%s' "$OUT" | head -n 1)" "$FIX/valid" "$method $path on a drop fleet: the error names the drop directory"
done <<< "$ROUTES"
if [ -e "$TMP/fleet-ran" ]; then _fail "the refused routes ran no fleet command" "it ran: $(cat "$TMP/fleet-ran")"; else _pass "the refused routes ran no fleet command"; fi
for path in config doctor workers/a; do
  assert_eq "404" "$(code "/api/fleets/drop-lab/$path")" "GET $path on a drop fleet: 404, it has no local state"
done

# --- a snapshot that cannot be read: 502 naming the file and the fault ------------------------------
R=$(withcode /api/fleets/drop-tmp-only/packages)
assert_eq "502" "$(printf '%s' "$R" | tail -n 1)" "tmp-only (no snapshot.json): 502"
assert_contains "$(printf '%s' "$R" | head -n 1)" "$FIX/tmp-only/snapshot.json" "tmp-only: the 502 names the file"
assert_contains "$(printf '%s' "$R" | head -n 1)" "no such file" "tmp-only: the 502 names the fault"
R=$(withcode /api/fleets/drop-trunc/packages)
assert_eq "502" "$(printf '%s' "$R" | tail -n 1)" "truncated: 502"
assert_contains "$(printf '%s' "$R" | head -n 1)" "$FIX/truncated/snapshot.json is not JSON" "truncated: the 502 names the file and the fault"
R=$(withcode /api/fleets/drop-schema-2/packages)
assert_eq "502" "$(printf '%s' "$R" | tail -n 1)" "fleet-snapshot/2: 502"
assert_contains "$(printf '%s' "$R" | head -n 1)" "$FIX/schema-2/snapshot.json" "fleet-snapshot/2: the 502 names the file"
assert_contains "$(printf '%s' "$R" | head -n 1)" 'schema must be \"fleet-snapshot/1\"' "fleet-snapshot/2: the 502 names the fault"
for path in sessions cycles alarms; do
  assert_eq "502" "$(code "/api/fleets/drop-trunc/$path")" "truncated: $path is a 502, never an empty answer"
done
assert_eq "200" "$(code /api/fleets)" "/api/fleets still answers 200"

# --- FLEET_DROP_STALE_MINUTES=1 ---------------------------------------------------------------------
kill "${PIDS[0]}" 2>/dev/null; wait "${PIDS[0]}" 2>/dev/null
aged "$TMP/fresh" 0
FLEET_DROP_STALE_MINUTES=1 start ui2 --drop "$TMP/fresh#fresh" --drop "$TMP/ten#ten" --drop "$TMP/old#old"
if [ -z "$URL" ]; then _fail "fleet-ui starts with FLEET_DROP_STALE_MINUTES=1" "$(cat "$TMP/ui2.err")"; else _pass "fleet-ui starts with FLEET_DROP_STALE_MINUTES=1"; fi
assert_eq "true" "$(get /api/fleets/drop-old/packages | js 'b.snapshot.stale')" "FLEET_DROP_STALE_MINUTES=1: a snapshot an hour old is stale"
assert_eq "true" "$(get /api/fleets/drop-ten/packages | js 'b.snapshot.stale')" "FLEET_DROP_STALE_MINUTES=1: a snapshot 10 min old is stale"
assert_eq "false" "$(get /api/fleets/drop-fresh/packages | js 'b.snapshot.stale')" "FLEET_DROP_STALE_MINUTES=1: a snapshot from now is not stale"

assert_empty "$(cat "$CALLS")" "no gh call was made for a drop fleet"

finish
