#!/usr/bin/env bash
# The activity read (A0.3, #587): GET /api/activity?since=<iso>&limit=<n>, on
# three local fixture fleets (tests/fixtures/ui-activity/setup.sh), a GitHub
# peer and a drop fleet, in one UI process. No fleet has a gh: the read makes
# no tracker call.
#
# What is proved:
#   A. two fleets give each kind once, newest first, each event with its fleet:
#      launched, pr and merged from the records' movement, latched once per
#      latch, failed from an escalation and from the journal, answered from the
#      journal with who and the option's label. A merge two records hold with
#      two refs is one event, the first; a dispatch two records hold is one.
#   B. fleets: { id, count, error } per fleet. A GitHub peer has count 0 and no
#      error; a drop fleet gives its snapshot's cycles; a fleet whose journal
#      cannot be read has error, and the answer is still 200.
#   C. since drops the older events; a record older than since is not opened
#      (the old record is not JSON, and the fleet has no error), and one at or
#      after since that is not JSON is that fleet's error.
#   D. limit keeps the newest n; a limit or since that is not one is a 400
#      naming it.
#   E. negatives: a dry-run record gives nothing; 401 without the token; the
#      route file exports GET only; the reads wrote nothing to any state
#      directory or to the drop directory.
#   F. with no since, the events of the last 24 hours.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
SRC="$FLEET_DIR/src"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

unset FLEET_CONFIG FLEET_UI_FLEET_BIN GH_BIN GH_STUB_DIR GH_STUB_REMOTE
export FLEET_UI_DIST="$TMP/no-dist"

FX="$TMP/fx"
bash "$FLEET_DIR/tests/fixtures/ui-activity/setup.sh" "$FX" > /dev/null || { _fail "setup.sh" "exited $?"; finish; }
A="$FX/a"; B="$FX/b"; C="$FX/c"

# A drop fleet whose snapshot's two cycles each hold a movement: a merge of an
# issue number fleet alpha has too, and a dispatch in a record with no `at`.
mkdir -p "$TMP/drop"
node - "$FLEET_DIR/tests/fixtures/ui-drop/valid/snapshot.json" "$TMP/drop/snapshot.json" <<'JS'
const fs = require('fs');
const [from, to] = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(from, 'utf8'));
s.at = new Date().toISOString();
const by = id => s.cycles.find(c => c.cycleId === id);
const newer = by('20261215T120000Z-bbb'), older = by('20261215T110000Z-aaa');
newer.at = '2026-12-15T12:00:30.000Z';
newer.movement = [{ package: 'D1.1', issue: 4, artifact: { type: 'merged', ref: 'dddd111' } }];
older.movement = [{ package: 'D1.2', issue: 12, artifact: { type: 'dispatch', ref: 'feat/d1-2', detail: 'attempt 1' } }];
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
# The events as "HH:MM fleet kind package", of the fleets named (all when none).
lines() { ONLY="$*" js 'b.events.filter(e => !process.env.ONLY || process.env.ONLY.split(" ").includes(e.fleet)).map(e => [e.at.slice(11, 16), e.fleet, e.kind, e.package].join(" ").trim())'; }
# Every file and directory under the state directories and the drop: its path,
# size, modification time and content.
snap() {
  node - "$FX" "$TMP/drop" <<'JS'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const walk = p => {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return [`${p} ${st.size} ${st.mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`];
  return [`${p}/ ${st.mtimeMs}`, ...fs.readdirSync(p).sort().flatMap(n => walk(path.join(p, n)))];
};
console.log(process.argv.slice(2).flatMap(walk).join('\n'));
JS
}

BEFORE=$(snap)
start_ui --config "$A/alpha.config.json" --config "$B/bravo.config.json" --config "$C/charlie.config.json" --peer 'acme/peer#9' --drop "$TMP/drop#lab"
assert_nonempty "${TOKEN:-}" "the UI started"
ALL='since=2026-12-02T00:00:00Z'

# --- A. each kind once, newest first, with its fleet -------------------------------------------
R=$(get "/api/activity?$ALL")
assert_eq 200 "$(code "$R")" "GET /api/activity: 200"
assert_eq '["15:00 bravo failed B2.2","14:00 bravo latched","13:00 alpha answered A1.2","12:00 alpha merged A1.1","11:00 alpha pr A1.1","10:15 bravo failed B2.1","10:00 alpha launched A1.1"]' \
  "$(body "$R" | lines alpha bravo)" "two fleets: each kind once, newest first, each with its fleet"
assert_eq '["events","fleets"]' "$(body "$R" | js 'Object.keys(b).sort()')" "the answer is { events, fleets }"
assert_eq 'true' "$(body "$R" | js 'b.events.length > 0 && b.events.every(e => JSON.stringify(Object.keys(e)) === JSON.stringify(["at","fleet","kind","issue","package","text","ref"]))')" "an event is { at, fleet, kind, issue, package, text, ref }"
assert_eq 'true' "$(body "$R" | js 'b.events.every((e, n) => n === 0 || Date.parse(b.events[n - 1].at) >= Date.parse(e.at))')" "the whole list, every fleet's events, is newest first"
ev() { body "$R" | FLEET_ID=$1 KIND=$2 PKG=$3 js "(b.events.find(e => e.fleet === process.env.FLEET_ID && e.kind === process.env.KIND && e.package === process.env.PKG) || {}).$4"; }
assert_eq 'abc1234def' "$(ev alpha merged A1.1 ref)" "a merge two records hold with two refs is one event: the first, the merge stage's"
assert_eq '2026-12-20T12:00:00.000Z' "$(ev alpha merged A1.1 at)" "the merge has the first record's time"
assert_eq '1' "$(body "$R" | js 'b.events.filter(e => e.fleet === "alpha" && e.kind === "merged").length')" "fleet alpha has one merged event"
assert_eq '2026-12-20T10:00:00.000Z|feat/a1-1|4' "$(body "$R" | js 'b.events.filter(e => e.fleet === "alpha" && e.kind === "launched").map(e => e.at + "|" + e.ref + "|" + e.issue).join(" and ")')" "a dispatch two records hold is one launched event, the first, with its branch and issue"
assert_eq '40' "$(ev alpha pr A1.1 ref)" "a pr event's ref is the PR number"
assert_contains "$(ev alpha answered A1.2 text)" 'ken' "answered: the text says who"
assert_contains "$(ev alpha answered A1.2 text)" 'Use the queue' "answered: the text carries the option's label"
assert_eq 'ask:A1.2-a|5' "$(body "$R" | js '(e => e.ref + "|" + e.issue)(b.events.find(e => e.kind === "answered"))')" "answered: ref is the exception's key, with its issue"
assert_contains "$(ev bravo failed B2.2 text)" 'step 1 (label): boom' "failed, from the journal: the text carries the detail"
assert_contains "$(ev bravo failed B2.1 text)" 'timeout' "failed, from an escalation: the text carries the reason"
assert_eq '2026-12-20T14:00:00.000Z|null|null' "$(body "$R" | js '(e => e.at + "|" + e.issue + "|" + e.package)(b.events.find(e => e.kind === "latched"))')" "latched: once, at the latch's time, with no issue and no package"
assert_contains "$(body "$R" | js 'b.events.find(e => e.kind === "latched").text')" '3 consecutive cycles without movement' "latched: the text carries the reason"
assert_eq '[]' "$(body "$R" | js 'b.events.filter(e => !["launched","pr","merged","latched","failed","answered"].includes(e.kind))')" "no event has another kind: a verified movement, and a raised, applied or acknowledged journal event, give none"

# --- B. fleets ---------------------------------------------------------------------------------
assert_eq '["alpha","bravo","charlie","peer-acme-peer-9","drop-lab"]' "$(body "$R" | js 'b.fleets.map(f => f.id)')" "fleets lists every fleet, in the server's order"
assert_eq '[4,3,0,0,2]' "$(body "$R" | js 'b.fleets.map(f => f.count)')" "each fleet's count is its events"
assert_eq '["count","error","id"]' "$(body "$R" | js 'Object.keys(b.fleets[0]).sort()')" "a fleet entry is { id, count, error }"
assert_eq '[null,null,"string",null,null]' "$(body "$R" | js 'b.fleets.map(f => (f.error === null ? null : typeof f.error))')" "the fleet with an unreadable journal has error; a GitHub peer and the others have null"
assert_contains "$(body "$R" | js 'b.fleets[2].error')" 'events.jsonl' "the error names the journal"
assert_eq '[]' "$(body "$R" | lines charlie)" "the fleet with an error gives no event, its cycle record's neither"
assert_eq '["12:00 drop-lab merged D1.1","11:00 drop-lab launched D1.2"]' "$(body "$R" | lines drop-lab)" "a drop fleet gives its snapshot's cycles; its merge of #4 is its own, beside alpha's"
assert_eq '2026-12-15T11:00:00.000Z' "$(ev drop-lab launched D1.2 at)" "a record with no at has its id's time"

# --- C. since ----------------------------------------------------------------------------------
R=$(get '/api/activity?since=2026-12-20T12:20:00Z')
assert_eq '["15:00 bravo failed B2.2","14:00 bravo latched","13:00 alpha answered A1.2"]' "$(body "$R" | lines)" "since drops the older events, and the dry-run record at 12:30 gives none"
R=$(get '/api/activity?since=2026-12-20T14:05:00Z')
assert_eq '["15:00 bravo failed B2.2"]' "$(body "$R" | lines)" "a record after since that still carries an older latch gives no second latched event"
R=$(get '/api/activity?since=2026-12-20T13:00:00.000%2B00:00')
assert_eq '13:00 alpha answered A1.2' "$(body "$R" | js 'b.events.map(e => [e.at.slice(11, 16), e.fleet, e.kind, e.package].join(" ")).pop()')" "an event at since is kept"
R=$(get "/api/activity?$ALL")
assert_eq '200|null' "$(code "$R")|$(body "$R" | js 'b.fleets[0].error')" "a record older than since is not opened: the old record is not JSON, and alpha has no error"
R=$(get '/api/activity?since=2026-11-30T00:00:00Z')
assert_eq 200 "$(code "$R")" "since before the record that is not JSON: still 200"
assert_contains "$(body "$R" | js 'b.fleets[0].error')" '20261201T000000Z-old0.json' "a record at or after since that is not JSON is its fleet's error, naming the file"
assert_eq '0|[]' "$(body "$R" | js 'b.fleets[0].count')|$(body "$R" | lines alpha)" "that fleet gives no event"
assert_eq '["15:00 bravo failed B2.2","14:00 bravo latched","10:15 bravo failed B2.1"]' "$(body "$R" | lines bravo)" "the other fleets are answered"

# --- D. limit, and values that are not one -----------------------------------------------------
R=$(get "/api/activity?$ALL&limit=2")
assert_eq '["15:00 bravo failed B2.2","14:00 bravo latched"]' "$(body "$R" | lines)" "limit keeps the newest n, across fleets"
assert_eq '[0,2,0,0,0]' "$(body "$R" | js 'b.fleets.map(f => f.count)')" "count is the fleet's events in the answer"
assert_eq 200 "$(get "/api/activity?$ALL&limit=500" | tail -n 1)" "limit=500: 200"
for bad in 'limit=501' 'limit=0' 'limit=abc' 'limit=-1' 'limit='; do
  R=$(get "/api/activity?$ALL&$bad")
  assert_eq 400 "$(code "$R")" "$bad: 400"
  assert_contains "$(body "$R")" 'limit' "$bad: the answer names limit"
done
for bad in 'since=yesterday' 'since='; do
  R=$(get "/api/activity?$bad")
  assert_eq 400 "$(code "$R")" "$bad: 400"
  assert_contains "$(body "$R")" 'since' "$bad: the answer names since"
done

# --- E. negatives ------------------------------------------------------------------------------
R=$(get "/api/activity?$ALL")
assert_not_contains "$(body "$R")" 'A1.9' "a dry-run record gives nothing: no movement, no escalation"
assert_eq '1' "$(body "$R" | js 'b.events.filter(e => e.kind === "latched").length')" "a dry-run record's latch gives no event"
assert_eq 401 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/activity")" "GET /api/activity without the token: 401"
assert_eq 401 "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer wrong' "$BASE/api/activity")" "GET /api/activity with a wrong token: 401"
assert_eq '["GET /api/activity"]' "$(node -e "console.log(JSON.stringify(require('$SRC/ui/routes/activity.js').map(r => r.method + ' ' + r.path)))" 2>&1)" "routes/activity.js exports one GET route"
assert_eq 405 "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H "Origin: $BASE" -H 'Content-Type: application/json' --data '{}' "$BASE/api/activity")" "POST /api/activity: 405"
get '/api/activity' > /dev/null
assert_eq "$BEFORE" "$(snap)" "the reads wrote nothing to any state directory or to the drop directory"

# --- F. the default since: 24 hours ------------------------------------------------------------
node - "$B/state/cycles" <<'JS'
const fs = require('fs');
const dir = process.argv[2];
const put = (hoursAgo, pkg) => {
  const at = new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
  const cycleId = `${at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-f00${pkg.slice(-1)}`;
  fs.writeFileSync(`${dir}/${cycleId}.json`, JSON.stringify({ cycleId, at, dryRun: false, movement: [{ package: pkg, issue: 20, artifact: { type: 'dispatch', ref: `feat/${pkg}`, detail: 'attempt 1' } }] }));
};
put(1, 'F9.1');
put(25, 'F9.2');
JS
R=$(get '/api/activity')
assert_eq 200 "$(code "$R")" "GET /api/activity with no since: 200"
assert_eq '["launched F9.1"]' "$(body "$R" | js 'b.events.filter(e => /^F9\./.test(e.package)).map(e => e.kind + " " + e.package)')" "no since: an event an hour old is in, one 25 hours old is not"

finish
