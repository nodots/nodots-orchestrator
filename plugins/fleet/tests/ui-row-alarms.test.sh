#!/usr/bin/env bash
# Open alarms on each package row (G0.2, #512): GET /api/fleets/:id/packages
# answers row.alarms = [{ code, detail }], the alarms with the row's issue in
# the newest cycle record (src/ui/model.js), read on each call.
#   A. the ui fixture fleet: an alarm in the newest record is on its row; one
#      only in an older record is not; one with no issue is on no row
#   B. a new cycle record shows on the next call without refresh=1, and no
#      tracker read is made for it; no cycle records: every row has []
#   C. a drop fleet's rows carry its snapshot's open alarms
#   D. a GitHub peer's rows carry []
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

export FLEET_UI_DIST="$TMP/no-dist"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES

# start <name> [args...] -- fleet-ui in $TMP/cwd-<name>; sets BASE and TOKEN, or fails the test.
start() {
  local name="$1"; shift
  mkdir -p "$TMP/cwd-$name"
  (cd "$TMP/cwd-$name" && exec node "$BIN" --port 0 "$@") > "$TMP/$name.out" 2> "$TMP/$name.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$TMP/$name.out" 2>/dev/null && break; sleep 0.1; done
  local url; url=$(grep '^http://' "$TMP/$name.out" | head -n 1)
  if [ -z "$url" ]; then _fail "fleet-ui starts ($name)" "$(cat "$TMP/$name.err")"; finish; fi
  TOKEN=${url##*#token=}
  BASE="http://127.0.0.1:$(printf '%s' "$url" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')"
}
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
# row <packages json> <id> <expression over p> -- the expression over the row with that id.
row() { printf '%s' "$1" | js "(p => $3)(b.packages.find(p => p.id === '$2'))"; }

# --- A. the ui fixture fleet ------------------------------------------------------------------
FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
CYC="$FX/fleet/state/cycles"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
start ui --config "$FX/fleet/fleet.config.json"

PK=$(get "/api/fleets/fleet/packages")
assert_eq '[{"code":"unlaunchable","detail":"SCOPE.json block is not valid JSON"}]' "$(row "$PK" P1.8 'p.alarms')" "A: P1.8's unlaunchable alarm in the newest record is on its row"
assert_eq '[{"code":"escalation-cap","detail":"P1.3 has been re-dispatched 2 time(s); last: review-failed. Holding."}]' "$(row "$PK" P1.3 'p.alarms')" "A: P1.3's escalation-cap alarm is on its row"
assert_eq 'launch-trust|./api is not a trusted workspace' "$(row "$PK" P1.5 'p.alarms.map(a => a.code + "|" + a.detail.split(",")[0]).join(";")')" "A: queued P1.5's launch-trust alarm in the newest record is on its row"
assert_eq '[]' "$(row "$PK" P1.4 'p.alarms')" "A: P1.4's wip-cap alarm is only in older records: not on its row"
assert_eq '[]' "$(row "$PK" P1.2 'p.alarms')" "A: P1.2's worker-vanished alarm is only in an older record: not on its row"
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.every(p => Array.isArray(p.alarms))')" "A: every row has an alarms array"
assert_eq "false" "$(printf '%s' "$PK" | js 'b.packages.some(p => p.alarms.some(a => a.code === "latched"))')" "A: the latched alarm has no issue: it is on no row"
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.every(p => p.alarms.every(a => Object.keys(a).join() === "code,detail"))')" "A: an alarm on a row is { code, detail }"

# --- B. read on each call --------------------------------------------------------------------
CALLS="$GH_STUB_ROOT/calls.log"
BEFORE=$(wc -l < "$CALLS" | tr -d ' ')
cat > "$CYC/20261129T080000Z-0006.json" <<'JSON'
{
  "cycleId": "20261129T080000Z-0006",
  "at": "2026-11-29T08:00:00.000Z",
  "dryRun": false,
  "outcome": "alarm",
  "movement": [],
  "alarms": [
    { "code": "launch-trust", "detail": "./api is not a trusted workspace", "issue": 15 },
    { "code": "unlaunchable", "detail": "SCOPE.json block is not valid JSON", "issue": 19 },
    { "code": "unlaunchable", "detail": "dependsOn is not an array", "issue": 19 }
  ],
  "launched": [], "reaped": [], "escalations": [], "parked": [], "promoted": [], "assigned": [], "held": [],
  "streak": 4
}
JSON
PK=$(get "/api/fleets/fleet/packages")
assert_eq '[{"code":"launch-trust","detail":"./api is not a trusted workspace"}]' "$(row "$PK" P1.5 'p.alarms')" "B: a new record's alarm shows on the next call, without refresh=1"
assert_eq '[]' "$(row "$PK" P1.8 'p.alarms')" "B: P1.8's alarm is not in the new newest record: not on its row"
assert_eq '[{"code":"unlaunchable","detail":"dependsOn is not an array"}]' "$(row "$PK" P1.9 'p.alarms')" "B: one code twice on an issue is one alarm, with the last detail, as model.alarms counts it"
assert_eq "$BEFORE" "$(wc -l < "$CALLS" | tr -d ' ')" "B: the call made no tracker read (the tracker data stayed cached)"
assert_eq "launch-trust#15,unlaunchable#19" "$(get "/api/fleets/fleet/alarms" | js 'b.open.map(a => a.code + "#" + a.issue).sort().join(",")')" "B: the rows agree with GET /alarms"
rm -rf "$CYC"
assert_eq "true" "$(get "/api/fleets/fleet/packages" | js 'b.packages.length > 0 && b.packages.every(p => Array.isArray(p.alarms) && p.alarms.length === 0)')" "B: no cycle records: every row has []"

# --- C. a drop fleet ---------------------------------------------------------------------------
start drop --drop "$FLEET/tests/fixtures/ui-drop/valid#lab"
PK=$(get "/api/fleets/drop-lab/packages")
assert_eq '[{"code":"stale-pr","detail":"PR acme/svc#7 has had no push for 3 days"}]' "$(row "$PK" D1.2 'p.alarms')" "C: a drop fleet's row carries its snapshot's open alarm"
assert_eq '[] []' "$(row "$PK" D1.1 'JSON.stringify(p.alarms)') $(row "$PK" D1.3 'JSON.stringify(p.alarms)')" "C: a drop fleet's rows with no open alarm carry []"

# --- D. a GitHub peer ----------------------------------------------------------------------------
PFIX="$FLEET/tests/fixtures/ui-peer"
mkdir -p "$TMP/bin"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$PFIX/gh" > "$TMP/bin/gh"
chmod 755 "$TMP/bin/gh"
GH_BIN="$TMP/bin/gh" GH_PEER_ROOT="$PFIX/gh-root" GH_PEER_LOG="$TMP/peer-calls.log" start peer --peer 'acme/fleet2#5@x'
PK=$(get "/api/fleets/peer-acme-fleet2-5/packages")
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.length > 0 && b.packages.every(p => Array.isArray(p.alarms) && p.alarms.length === 0)')" "D: a GitHub peer's rows carry []"

finish
