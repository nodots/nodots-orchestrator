#!/usr/bin/env bash
# The inbox and journal reads (J0.10, #555): GET /api/inbox and
# GET /api/fleets/:id/journal, on two local fixture fleets
# (tests/fixtures/ui-inbox/setup.sh), each with a gh stub of its own, and a
# drop fleet.
#
# What is proved:
#   A. GET /api/inbox: the items of every fleet, each with its fleet id,
#      readOnly and raisedAt; latch items first, then gates, then oldest
#      raisedAt, nulls last; fleets carries each fleet's count, lock and error.
#   B. raisedAt: an ask of a parked package has its parked:<issue> event's time
#      (the newest raised), an alarm its own key's; with no event, the item's
#      since; with neither, null.
#   C. ?fleet=<id> is one fleet's; an unknown id is a 404.
#   D. a drop fleet's items are readOnly; a local fleet's are not.
#   H. GET /api/fleets/:id/unblock answers what unblock-read's list does, for
#      a local fleet and a drop fleet.
#   G. negatives: both routes answer 401 without the token; neither route file
#      exports a non-GET method; the reads wrote nothing to the tracker.
#   E. one fleet's tracker read failing: 200, the other's items, error on the
#      failing one and none of its items.
#   F. GET /api/fleets/:id/journal: the events `fleet unblock apply --apply`
#      wrote; limit, since and issue filter; a limit, since or issue that is
#      not one is a 400; a peer (a drop fleet) is a 404.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

unset FLEET_CONFIG FLEET_UI_FLEET_BIN GH_BIN GH_STUB_DIR GH_STUB_REMOTE
export FLEET_STUB_LOGIN=coordinator
export FLEET_UI_DIST="$TMP/no-dist"

FX="$TMP/fx"
bash "$FLEET_DIR/tests/fixtures/ui-inbox/setup.sh" "$FX" > /dev/null || { _fail "setup.sh" "exited $?"; finish; }
A="$FX/a"; B="$FX/b"

# A drop fleet (a peer read from a snapshot) whose newest cycle raised escalation-cap.
mkdir -p "$TMP/drop"
node - "$SRC" "$FLEET_DIR/tests/fixtures/ui-drop/valid/snapshot.json" "$TMP/drop/snapshot.json" <<'JS'
const fs = require('fs');
const [src, from, to] = process.argv.slice(2);
const { alarmsOf } = require(`${src}/snapshot`);
const s = JSON.parse(fs.readFileSync(from, 'utf8'));
s.at = new Date().toISOString();
const newest = s.cycles.slice().sort((a, b) => String(b.cycleId).localeCompare(String(a.cycleId)))[0];
newest.alarms = [...(newest.alarms || []), { code: 'escalation-cap', detail: 'D1.2 has been re-dispatched 2 time(s); last: timeout. Holding.', issue: 12 }];
s.alarms = alarmsOf(s.cycles);
fs.writeFileSync(to, JSON.stringify(s));
JS

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
start_ui() {
  (cd "$TMP" && exec node "$FLEET_DIR/bin/fleet-ui.js" --port 0 "$@") > "$TMP/ui.out" 2> "$TMP/ui.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
  URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#'); TOKEN=${URL##*#token=}; BASE="http://127.0.0.1:$PORT"
}
get() { curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
ids() { js 'b.items.map(i => i.fleet + " " + i.id)'; }

start_ui --config "$A/alpha.config.json" --config "$B/bravo.config.json" --drop "$TMP/drop#lab"
assert_nonempty "${TOKEN:-}" "the UI started"

# --- A. the items of every fleet, in order ---------------------------------------------------
R=$(get /api/inbox)
assert_eq 200 "$(code "$R")" "GET /api/inbox: 200"
assert_eq '["bravo latched","bravo alarm:escalation-cap#5","bravo ask:N3.4-a","alpha ask:N3.4-a","alpha alarm:escalation-cap#5","alpha held:6","bravo held:6"]' \
  "$(body "$R" | js 'b.items.filter(i => i.fleet !== "drop-lab").map(i => i.fleet + " " + i.id)')" "inbox: both fleets' items, each with its fleet: the latch, the gate, oldest raisedAt, nulls last"
assert_eq '["alpha","bravo","drop-lab"]' "$(body "$R" | js 'b.fleets.map(f => f.id)')" "inbox: fleets lists every fleet"
assert_eq '[3,4,2]' "$(body "$R" | js 'b.fleets.map(f => f.count)')" "inbox: each fleet's count is its items"
assert_eq '[null,null,null]' "$(body "$R" | js 'b.fleets.map(f => f.error)')" "inbox: no fleet has an error"
assert_eq '[{"held":false},{"held":false},null]' "$(body "$R" | js 'b.fleets.map(f => f.lock)')" "inbox: a local fleet's cycle lock; a peer has none"
assert_eq '["count","error","id","lock"]' "$(body "$R" | js 'Object.keys(b.fleets[0]).sort()')" "inbox: a fleet entry is { id, count, lock, error }"
assert_eq '["fleets","items"]' "$(body "$R" | js 'Object.keys(b).sort()')" "inbox: the answer is { items, fleets }"
assert_eq 'true' "$(body "$R" | js 'b.items.every(i => typeof i.fleet === "string" && typeof i.readOnly === "boolean" && "raisedAt" in i && Array.isArray(i.options))')" "inbox: every item carries fleet, readOnly, raisedAt and its options"
# The whole list, the drop fleet's items too, is in the stated order.
assert_eq 'true' "$(body "$R" | js '(() => { const rank = i => (i.source === "latch" ? 0 : i.gate ? 1 : 2); const t = i => (i.raisedAt === null ? Infinity : Date.parse(i.raisedAt)); return b.items.length === 9 && b.items.every((x, n) => n === 0 || rank(b.items[n - 1]) < rank(x) || (rank(b.items[n - 1]) === rank(x) && t(b.items[n - 1]) <= t(x))); })()')" "inbox: the whole list, the drop fleet's items too, is ordered"

# --- B. raisedAt ------------------------------------------------------------------------------
at() { body "$R" | FLEET_ID=$1 ITEM_ID=$2 js 'b.items.find(i => i.fleet === process.env.FLEET_ID && i.id === process.env.ITEM_ID).raisedAt'; }
assert_eq '2026-12-17T09:05:00.000Z' "$(at alpha ask:N3.4-a)" "raisedAt: an ask of a parked package has its parked:<issue> event's time, the newest raised"
assert_eq '2026-12-18T08:00:01.000Z' "$(at alpha 'alarm:escalation-cap#5')" "raisedAt: an alarm has its own key's event's time"
assert_eq '2026-12-20T07:00:00.000Z' "$(at bravo 'alarm:escalation-cap#5')" "raisedAt: read from the item's own fleet's journal"
assert_eq '2026-12-17T09:00:00.000Z' "$(at bravo ask:N3.4-a)" "raisedAt: no event, so the item's since"
assert_eq '2026-12-19T10:00:00.000Z' "$(at bravo latched)" "raisedAt: the latch, no event, so its since"
assert_eq 'null' "$(at alpha held:6)" "raisedAt: no event and no since is null"

# --- C. ?fleet= ---------------------------------------------------------------------------------
R=$(get '/api/inbox?fleet=alpha')
assert_eq 200 "$(code "$R")" "GET /api/inbox?fleet=alpha: 200"
assert_eq '["alpha ask:N3.4-a","alpha alarm:escalation-cap#5","alpha held:6"]|["alpha"]' "$(body "$R" | js 'JSON.stringify(b.items.map(i => i.fleet + " " + i.id)) + "|" + JSON.stringify(b.fleets.map(f => f.id))')" "?fleet=alpha: that fleet's items and entry only"
R=$(get '/api/inbox?fleet=nope')
assert_eq 404 "$(code "$R")" "?fleet=<unknown>: 404"
assert_contains "$(body "$R")" 'nope' "?fleet=<unknown>: the answer names the id"
assert_eq 404 "$(get '/api/inbox?fleet=' | tail -n 1)" "?fleet= (empty): 404, not every fleet"

# --- D. readOnly ----------------------------------------------------------------------------------
R=$(get '/api/inbox?fleet=drop-lab')
assert_eq 200 "$(code "$R")" "GET /api/inbox?fleet=drop-lab: 200"
assert_eq '["alarm:escalation-cap#12","alarm:stale-pr#12"]' "$(body "$R" | js 'b.items.map(i => i.id).sort()')" "a drop fleet: its guide items"
assert_eq 'true' "$(body "$R" | js 'b.items.length > 0 && b.items.every(i => i.readOnly === true && i.fleet === "drop-lab")')" "a drop fleet's items are readOnly"
assert_eq 'true' "$(body "$R" | js 'b.items.every(i => i.raisedAt === i.since)')" "a drop fleet has no journal here: raisedAt is the item's since"
R=$(get /api/inbox)
assert_eq 'true' "$(body "$R" | js 'b.items.filter(i => i.fleet !== "drop-lab").every(i => i.readOnly === false)')" "a local fleet's items are not readOnly"

# --- H. the unblock route answers what the shared read does ------------------------------------------
for id in alpha drop-lab; do
  R=$(get "/api/fleets/$id/unblock")
  assert_eq 200 "$(code "$R")" "GET unblock ($id): 200"
  WANT=$(cd "$TMP" && node - "$SRC" "$A/alpha.config.json" "$B/bravo.config.json" "$TMP/drop#lab" "$id" 2>&1 <<'JS'
const [src, a, b, drop, id] = process.argv.slice(2);
const { list } = require(`${src}/ui/unblock-read`);
const { model } = require(`${src}/ui/model`);
const { loadConfig } = require(`${src}/config`);
const { dropFleet } = require(`${src}/ui/peers`);
const fleets = [{ file: a, config: loadConfig(a) }, { file: b, config: loadConfig(b) }, dropFleet(drop)];
Promise.resolve().then(() => list(model.fleetById(fleets, id))).then(x => console.log(JSON.stringify(x)), e => { console.error(e); process.exit(1); });
JS
)
  assert_eq "$WANT" "$(body "$R")" "GET unblock ($id): byte for byte what unblock-read's list answers"
done
assert_eq '["ask:N3.4-a","alarm:escalation-cap#5","held:6"]|false|{"held":false}' "$(get /api/fleets/alpha/unblock | sed '$d' | js 'JSON.stringify(b.items.map(i => i.id)) + "|" + b.readOnly + "|" + JSON.stringify(b.lock)')" "GET unblock (alpha): the items, writable, the lock, as before"

# --- G. negatives: no token, no write ---------------------------------------------------------------
assert_eq 401 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/inbox")" "GET /api/inbox without the token: 401"
assert_eq 401 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/fleets/alpha/journal")" "GET journal without the token: 401"
assert_eq 401 "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer wrong' "$BASE/api/inbox")" "GET /api/inbox with a wrong token: 401"
assert_eq 401 "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer wrong' "$BASE/api/fleets/alpha/journal")" "GET journal with a wrong token: 401"
for f in inbox journal; do
  assert_eq '["GET"]' "$(node -e "console.log(JSON.stringify([...new Set(require('$SRC/ui/routes/$f.js').map(r => r.method))]))" 2>&1)" "routes/$f.js exports GET routes only"
done
assert_eq 405 "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H "Origin: $BASE" -H 'Content-Type: application/json' --data '{}' "$BASE/api/inbox")" "POST /api/inbox: 405"
assert_eq 405 "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H "Origin: $BASE" -H 'Content-Type: application/json' --data '{}' "$BASE/api/fleets/alpha/journal")" "POST journal: 405"
assert_empty "$(cat "$A/gh/writes.log" "$B/gh/writes.log")" "the reads wrote nothing to either tracker"

# --- E. one fleet's read fails ------------------------------------------------------------------------
: > "$B/gh/down"
R=$(get /api/inbox)
assert_eq 200 "$(code "$R")" "one fleet's tracker read fails: still 200"
assert_eq '["alpha ask:N3.4-a","alpha alarm:escalation-cap#5","alpha held:6"]' "$(body "$R" | js 'b.items.filter(i => i.fleet !== "drop-lab").map(i => i.fleet + " " + i.id)')" "one fleet's read fails: the other's items, none of its own"
assert_contains "$(body "$R" | js 'b.fleets.find(f => f.id === "bravo").error')" "issue list for acme/host failed" "one fleet's read fails: its entry carries the error"
assert_eq '0|null' "$(body "$R" | js '(f => f.count + "|" + JSON.stringify(f.lock))(b.fleets.find(f => f.id === "bravo"))')" "one fleet's read fails: its count is 0 and it has no lock"
assert_eq '[null,null]' "$(body "$R" | js 'b.fleets.filter(f => f.id !== "bravo").map(f => f.error)')" "one fleet's read fails: the others have no error"
R=$(get '/api/inbox?fleet=bravo')
assert_eq '200|0' "$(code "$R")|$(body "$R" | js 'b.items.length')" "?fleet=<the failing fleet>: 200, no items"
assert_eq 502 "$(get /api/fleets/bravo/unblock | tail -n 1)" "the failing fleet's own unblock read is the 502 it was"
rm -f "$B/gh/down"
assert_eq '[null,null,null]' "$(get /api/inbox | sed '$d' | js 'b.fleets.map(f => f.error)')" "the tracker back: no error"

# --- F. the journal -------------------------------------------------------------------------------------
R=$(get /api/fleets/alpha/journal)
assert_eq 200 "$(code "$R")" "GET journal: 200"
assert_eq '["raised parked:4","cleared parked:4","raised parked:4","raised alarm:escalation-cap#5"]|0' "$(body "$R" | js 'JSON.stringify(b.events.map(e => e.type + " " + e.key)) + "|" + b.skipped')" "GET journal: the events oldest first, and skipped"
BEFORE=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
OUT=$(node "$FLEET" unblock apply --item held:6 --option ready --note go --apply --config "$A/alpha.config.json" 2>&1); RC=$?
assert_eq 0 "$RC" "fleet unblock apply --apply exits 0"
R=$(get /api/fleets/alpha/journal)
assert_eq '["answered held:6","applied held:6"]' "$(body "$R" | js 'b.events.slice(4).map(e => e.type + " " + e.key)')" "GET journal: the events fleet unblock apply --apply wrote"
assert_eq 'coordinator coordinator|ready|go|6' "$(body "$R" | js '(e => [e.by, e.option, e.note, e.issue].join("|"))(b.events[4])')" "GET journal: the answer's who, option, note and issue"
assert_eq "$(node -e "console.log(JSON.stringify(require('$SRC/journal').read('$A/state')))")" "$(body "$R")" "GET journal: what journal.read answers"
assert_eq '["applied held:6"]' "$(get '/api/fleets/alpha/journal?limit=1' | sed '$d' | js 'b.events.map(e => e.type + " " + e.key)')" "?limit=1: the newest event"
assert_eq '["answered held:6","applied held:6"]' "$(get '/api/fleets/alpha/journal?issue=6' | sed '$d' | js 'b.events.map(e => e.type + " " + e.key)')" "?issue=6: that issue's events"
assert_eq '["answered held:6","applied held:6"]' "$(get "/api/fleets/alpha/journal?since=$BEFORE" | sed '$d' | js 'b.events.map(e => e.type + " " + e.key)')" "?since=: the events at or after it"
assert_eq '["raised parked:4"]' "$(get '/api/fleets/alpha/journal?issue=4&since=2026-12-12T00:00:00Z&limit=5' | sed '$d' | js 'b.events.map(e => e.type + " " + e.key)')" "issue, since and limit together"
assert_eq '[]|0' "$(get '/api/fleets/bravo/journal?issue=99' | sed '$d' | js 'JSON.stringify(b.events) + "|" + b.skipped')" "?issue= with no event: none"
# 200 by default, at most 1000.
node - "$SRC" "$B/state" <<'JS'
const [src, dir] = process.argv.slice(2);
const j = require(`${src}/journal`);
for (let i = 1; i <= 1005; i++) j.append(dir, { at: new Date(Date.UTC(2026, 11, 21, 0, 0, i)).toISOString(), type: 'raised', key: `alarm:stale-pr#${i}`, issue: 1000 + i });
JS
R=$(get /api/fleets/bravo/journal)
assert_eq '200|alarm:stale-pr#806|alarm:stale-pr#1005' "$(body "$R" | js '[b.events.length, b.events[0].key, b.events[199].key].join("|")')" "no limit: the newest 200, oldest first"
assert_eq 1000 "$(get '/api/fleets/bravo/journal?limit=1000' | sed '$d' | js 'b.events.length')" "?limit=1000: 1000 events"
for q in 'limit=1001' 'limit=0' 'limit=x' 'limit=' 'since=yesterday' 'since=' 'issue=x' 'issue=0' 'issue=-1' 'issue='; do
  R=$(get "/api/fleets/bravo/journal?$q")
  assert_eq 400 "$(code "$R")" "?$q: 400"
done
assert_contains "$(get '/api/fleets/bravo/journal?limit=1001' | sed '$d')" "1000" "?limit=1001: the answer names the limit"
# A torn line is skipped and counted.
printf '{"at":"2026-12-22T00:00:00.000Z","type":"rai' >> "$B/state/events.jsonl"
assert_eq '1|alarm:stale-pr#1005' "$(get '/api/fleets/bravo/journal?limit=1' | sed '$d' | js 'b.skipped + "|" + b.events[0].key')" "a torn line is counted in skipped, not an event"
assert_eq 200 "$(get /api/inbox | tail -n 1)" "GET /api/inbox with a torn journal line: 200"
R=$(get /api/fleets/drop-lab/journal)
assert_eq 404 "$(code "$R")" "GET journal on a peer: 404"
assert_contains "$(body "$R")" "drop fleet" "GET journal on a peer: the answer says why"
assert_eq 404 "$(get /api/fleets/nope/journal | tail -n 1)" "GET journal on an unknown fleet: 404"
# The route's own refusal, with no guard in front of it (peers.guardRoutes is the server's).
assert_eq '404|true' "$(cd "$TMP" && node - "$SRC" "$TMP/drop#lab" 2>&1 <<'JS'
const [src, drop] = process.argv.slice(2);
const route = require(`${src}/ui/routes/journal.js`)[0];
const { dropFleet } = require(`${src}/ui/peers`);
try { route.handler({ fleets: [dropFleet(drop)], params: { id: 'drop-lab' }, query: new URLSearchParams('') }); console.log('answered'); }
catch (e) { console.log(`${e.status}|${/peer/.test(e.message)}`); }
JS
)" "routes/journal.js refuses a peer itself: 404"

finish
