#!/usr/bin/env bash
# JV0 gate (#556): Phase 0 of program J (epic #545), end to end. Each package
# (J0.1-J0.11) proved its own unit; this gate proves the parts agree on one
# fixture fleet: the alarm catalog, the blocked items, the journal, the inbox
# read and the re-dispatch reason. Every check is named for its criterion.
#
# The fixture fleet is tests/fixtures/jv0/setup.sh, built four times: `open`
# (fixture A), `latched` (fixture B: the same fleet, latched), `policy` (the
# same fleet under decisionPolicy "recommended") and `cap` (the same fleet with
# one more queued package and a WIP cap of one). Each has a gh of its own (the
# gh stub behind its config's bins.gh), so one UI server reads them all, beside
# a drop fleet. The worker is the claude stub, workerTerminal "detached": the
# prompt is on the stub's recorded argv only then.
#
#   1. Fixture A, one `fleet cycle --apply`: GET /api/inbox lists the seven
#      exceptions (a parsed ask, an unparsed ask, a refused command,
#      escalation-cap, a queued alarm the catalog holds, a fleet alarm the
#      catalog acks, a held package), each with two options or more and a
#      recommended that is one of them; the unparsed ask has the free-text
#      option and recommended null. The journal has one `raised` per parked
#      package and per queued alarm, and the inbox's raisedAt is that event's.
#   2. The parsed ask answered with a note through POST .../unblock/apply, then
#      a cycle: the journal holds raised (parked:11), answered and applied (the
#      ask), cleared (parked:11), in that order; the untracked BLOCKER.md is
#      gone with no commit (#526); the relaunched worker's prompt holds the
#      option label and the note.
#   3. The package alarm answered `hold`: both labels are removed, the cycle
#      does not launch it, the alarm item is gone and held:15 is listed.
#   4. A second REWORK at an unchanged head re-dispatches once (#501).
#   5. Fixture B: the inbox lists the latch first, `resume` recommended;
#      `fleet launch 15 --apply` names `latched` and exits 78 (#540).
#   N. Negatives: a dry-run cycle and a preview write no journal line; an apply
#      on a drop fleet's item is a 403 and writes no journal line; under
#      decisionPolicy "recommended" the cycle applies no catalog alarm item;
#      wip-cap and no-movement are in neither the inbox nor the journal.
#
# Two things the fixture shows that the criteria do not name:
#   - The fleet's inbox has eight items, not seven: a parked package with a
#     refused command is refused:<id> and the ask of its own BLOCKER.md
#     (src/unblock.js list: a refusal is an item only beside a BLOCKER.md, and
#     that file is an ask item or an unpark item).
#   - No cycle raises no-movement: every dispatchable package that is not
#     launched raises an alarm of its own (src/cycle.js), so the alarm list is
#     never empty where no-movement would be added. Its absence from the inbox
#     is checked on a cycle record that names it, and from the journal on the
#     key rule the cycle journals by (exceptionsOf).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"
STUBS="$FLEET_DIR/tests/stubs"
SETUP="$FLEET_DIR/tests/fixtures/jv0/setup.sh"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()   # the UI server
GROUPS_=() # worker process groups (a sleeping stub)
cleanup() {
  for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done
  for p in ${GROUPS_[@]+"${GROUPS_[@]}"}; do [ -n "$p" ] && kill -KILL -- "-$p" 2>/dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

unset FLEET_CONFIG FLEET_ONLY_ISSUE FLEET_UI_FLEET_BIN CLAUDECODE GH_BIN GH_STUB_DIR GH_STUB_REMOTE
export FLEET_STUB_LOGIN=coordinator
export CLAUDE_BIN="$STUBS/claude.sh" CLAUDE_STUB_TARGET="acme/api"
export FLEET_UI_DIST="$TMP/no-dist"

# --- the fixture fleets ------------------------------------------------------------------
# use <name>: the fleet the helpers below act on. Its id in the UI is its name.
use() {
  FX="$TMP/$1"; ID=$1; CFG="$FX/$1.config.json"; ST="$FX/state"
  export CLAUDE_STUB_LOG="$FX/claude-log" CLAUDE_CONFIG_FILE="$FX/claude.json"
}
for f in open latched policy; do
  bash "$SETUP" "$TMP/$f" "$f" > /dev/null || { _fail "setup.sh $f" "exited $?"; finish; }
done
bash "$SETUP" "$TMP/cap" cap cap > /dev/null || { _fail "setup.sh cap" "exited $?"; finish; }

fleet() { node "$FLEET" "$@" --config "$CFG"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# cycle: one applied cycle; OUT its report, EXIT its code.
cycle() { OUT=$(fleet cycle --apply --json 2>"$FX/cycle.err"); EXIT=$?; }
out() { printf '%s' "$OUT" | js "$1"; }
alarms() { out 'b.alarms.map(a => a.code + (a.issue === undefined || a.issue === null ? "" : "#" + a.issue)).sort()'; }
launched() { out 'b.launched.map(l => l.id + " " + l.attempt).sort()'; }
st() { node -e "const s = JSON.parse(require('fs').readFileSync('$ST/state.json', 'utf8')); let v; try { v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
set_config() { node -e "const f='$CFG'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), ...$1 }, null, 2))"; }
trust() { node -e "require('fs').writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))" "$FX/claude.json" "$FX/api"; }
# events [<js filter over e>]: the journal as "type key" strings, oldest first.
events() { node -e "const r = require('$SRC/journal').read('$ST'); console.log(JSON.stringify(r.events.filter(e => (${1:-true})).map(e => e.type + ' ' + e.key)))"; }
# ev <type> <key> <js over e>: a value of the first event of that type and key.
ev() { node -e "const e = require('$SRC/journal').read('$ST').events.find(e => e.type === process.argv[1] && e.key === process.argv[2]); let v; try { v = ($3); } catch (x) { v = 'js error: ' + x.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));" "$1" "$2"; }
labels() { node -e "const fs=require('fs'); const o=JSON.parse(fs.readFileSync('$FX/gh/labels.json','utf8')); const i=JSON.parse(fs.readFileSync('$FX/gh/issues.json','utf8')).find(x => x.number === $1); console.log(JSON.stringify((o[$1] || i.labels).slice().sort()))"; }
comments() { node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json','utf8'))[process.argv[1]] || []; console.log(JSON.stringify(c.map(x => x.body)))" "$1"; }
wait_exit() { wait_for_file "$ST/logs/$1.exit" 30 || _fail "worker $1 exits" "no exit file; $(tail -c 300 "$ST/logs/$1.log" 2>/dev/null | tr '\n' '|')"; }
# prompt <package>.<n>: the argv of the package's n-th launch in this fixture
# fleet. The stub numbers its records by launch, so attempt 2 is launch 1 here.
prompt() { wait_for_file "$FX/claude-log/$1.argv" 30; cat "$FX/claude-log/$1.argv" 2>/dev/null; }
argv_count() { compgen -G "$FX/claude-log/$1.*.argv" | wc -l | tr -d ' '; }
catalog() { node -e "console.log(require('$SRC/alarm-catalog').entryOf(process.argv[1])[process.argv[2]])" "$1" "$2"; }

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

# --- the UI server: every fixture fleet and the drop fleet ----------------------------------
(cd "$TMP" && exec node "$FLEET_DIR/bin/fleet-ui.js" --port 0 \
  --config "$TMP/open/open.config.json" --config "$TMP/latched/latched.config.json" \
  --config "$TMP/policy/policy.config.json" --config "$TMP/cap/cap.config.json" \
  --drop "$TMP/drop#lab") > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#'); TOKEN=${URL##*#token=}; BASE="http://127.0.0.1:$PORT"
assert_nonempty "${TOKEN:-}" "the UI started"
[ -n "${TOKEN:-}" ] || { cat "$TMP/ui.err"; finish; }
get() { curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
# post <path> <json body>: the response body, a newline, then the status.
post() { curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H "Origin: $BASE" -H 'Content-Type: application/json' --data-binary "$2" "$BASE$1"; }
code() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
# inbox <js over items>: GET /api/inbox, the current fleet's items as `items`.
inbox() { get /api/inbox | sed '$d' | FLEET_ID=$ID js "(items => ($1))(b.items.filter(i => i.fleet === process.env.FLEET_ID))"; }
# item <id> <js over i>: one item of the current fleet's inbox.
item() { ITEM_ID=$1 inbox "(i => i ? ($2) : 'no item ' + process.env.ITEM_ID)(items.find(i => i.id === process.env.ITEM_ID))"; }

# =====================================================================================
# 1. Fixture A, one cycle: the inbox lists the seven exceptions, the journal one
#    raised per parked package and per queued alarm.
# =====================================================================================
echo "1. fixture A: one cycle, the inbox and the journal"
use open
assert_eq '[]' "$(events)" "1: before the cycle the journal is empty"
touch "$FX/gh/fail-pulls"
cycle
rm -f "$FX/gh/fail-pulls"
assert_eq 0 "$EXIT" "1: the cycle exits 0"
assert_eq '["escalation-cap#14","launch-trust#15","pulls-failed"]' "$(alarms)" "1: the cycle raises escalation-cap, launch-trust for the queued package and pulls-failed for the fleet"
assert_eq '[]' "$(launched)" "1: the cycle launches nothing"
assert_eq "hold|ack|true|true" "$(catalog launch-trust recommended)|$(catalog pulls-failed recommended)|$(catalog launch-trust queue)|$(catalog pulls-failed queue)" "1: the catalog holds launch-trust and acks pulls-failed, both queued"

R=$(get /api/inbox)
assert_eq 200 "$(code "$R")" "1: GET /api/inbox: 200"
assert_eq 'null' "$(body "$R" | js 'b.fleets.find(f => f.id === "open").error')" "1: the fleet is read with no error"
SEVEN='ask:J1.1-a ask:J1.2-a refused:J1.3 alarm:escalation-cap#14 alarm:launch-trust#15 alarm:pulls-failed held:16'
for id in $SEVEN; do
  assert_eq "$id" "$(item "$id" 'i.id')" "1: the inbox lists $id"
done
assert_eq '["alarm:escalation-cap#14","alarm:launch-trust#15","alarm:pulls-failed","ask:J1.1-a","ask:J1.2-a","ask:J1.3-a","held:16","refused:J1.3"]' "$(inbox 'items.map(i => i.id).sort()')" \
  "1: the inbox lists those seven and the refused package's own ask, and nothing else"
assert_eq '["blocker","blocker","blocker","alarm","alarm","alarm","held"]' "$(inbox "'$SEVEN'.split(' ').map(id => items.find(i => i.id === id).source)")" "1: three parked items, three alarms and a held package"
assert_eq '[]' "$(inbox 'items.filter(i => i.id !== "ask:J1.2-a" && i.options.length < 2).map(i => i.id)')" "1: each item has at least two options"
assert_eq '[]' "$(inbox 'items.filter(i => i.id !== "ask:J1.2-a" && !i.options.some(o => o.key === i.recommended)).map(i => i.id)')" "1: each item's recommended is one of its options"
assert_eq 'null|false|true|true' "$(item ask:J1.2-a '[String(i.recommended), i.optionsParsed, i.options.some(o => o.freeText === true), i.options.filter(o => !o.freeText).every(o => o.hold === true)].join("|")')" \
  "1: the unparsed ask has the free-text option, no invented option, and recommended null"
assert_eq 'b|run the browser runner' "$(item ask:J1.1-a 'i.recommended + "|" + i.options.find(o => o.key === "b").label')" "1: the parsed ask recommends its own option (b)"
assert_eq 'package|["Bash(docker compose *)"]' "$(item refused:J1.3 'i.recommended + "|" + JSON.stringify(i.rules)')" "1: the refused command recommends the rule for the package"
assert_eq 'recut' "$(item 'alarm:escalation-cap#14' 'i.recommended')" "1: escalation-cap recommends its own option"
assert_eq "$(catalog launch-trust recommended)|$(catalog launch-trust kind)" "$(item 'alarm:launch-trust#15' 'i.recommended + "|" + i.kind')" "1: the queued package's alarm recommends what the catalog says (hold)"
assert_eq "$(catalog pulls-failed recommended)|null" "$(item alarm:pulls-failed 'i.recommended + "|" + String(i.issue)')" "1: the fleet alarm recommends what the catalog says (ack), with no issue"
assert_eq 'ready|scope' "$(item held:16 'i.recommended + "|" + i.class')" "1: the held package recommends one of its two options"
assert_eq 'true' "$(inbox 'items.every(i => i.readOnly === false && i.fleet === "open")')" "1: the items are the local fleet's, not read-only"

assert_eq '["raised alarm:escalation-cap#14","raised alarm:launch-trust#15","raised alarm:pulls-failed","raised parked:11","raised parked:12","raised parked:13"]' "$(events | js 'b.slice().sort()')" \
  "1: the journal has one raised per parked package and per queued alarm, and nothing else"
assert_eq "$(out 'b.cycleId')" "$(ev raised parked:11 'e.cycleId')" "1: the raised events name the cycle"
# The inbox's raisedAt is the journal's: an ask's is its package's parked event, an alarm's its own key's.
assert_eq "$(ev raised parked:11 'e.at')|$(ev raised parked:12 'e.at')|$(ev raised parked:13 'e.at')|$(ev raised parked:13 'e.at')" \
  "$(item ask:J1.1-a 'i.raisedAt')|$(item ask:J1.2-a 'i.raisedAt')|$(item ask:J1.3-a 'i.raisedAt')|$(item refused:J1.3 'i.raisedAt')" "1: a parked item's raisedAt is its parked:<issue> event's time"
assert_eq "$(ev raised 'alarm:escalation-cap#14' 'e.at')|$(ev raised 'alarm:launch-trust#15' 'e.at')|$(ev raised alarm:pulls-failed 'e.at')" \
  "$(item 'alarm:escalation-cap#14' 'i.raisedAt')|$(item 'alarm:launch-trust#15' 'i.raisedAt')|$(item alarm:pulls-failed 'i.raisedAt')" "1: an alarm item's raisedAt is its own raised event's time"
assert_eq 'null' "$(item held:16 'String(i.raisedAt)')" "1: the held package has no raised event"

# --- N. a dry-run cycle and a preview write no journal line ---------------------------------
BLOCKER1="$FX/worktrees/api-j1-1/.agentic/cells/feat/j1-1-runner/BLOCKER.md"
ANSWER='{"item":"ask:J1.1-a","option":"b","note":"use the staging browser"}'
cp "$ST/events.jsonl" "$TMP/events.before"
DRY=$(fleet cycle --json 2>/dev/null)
assert_eq 'true' "$(printf '%s' "$DRY" | js 'b.dryRun')" "N: the dry-run cycle ran"
cmp -s "$ST/events.jsonl" "$TMP/events.before" && _pass "N: a dry-run cycle writes no journal line" || _fail "N: a dry-run cycle writes no journal line" "$(events)"
R=$(post /api/fleets/open/unblock/preview "$ANSWER")
assert_eq "200|0|true" "$(code "$R")|$(body "$R" | js 'b.exit')|$(body "$R" | js 'b.report.dryRun')" "N: the preview answers its plan (200, exit 0, a dry run)"
assert_eq '["record","unpark","rework"]' "$(body "$R" | js 'b.report.plan.map(s => s.step)')" "N: the preview plans record, unpark and rework"
cmp -s "$ST/events.jsonl" "$TMP/events.before" && _pass "N: a preview writes no journal line" || _fail "N: a preview writes no journal line" "$(events)"
assert_file "$BLOCKER1" "N: the preview deletes nothing"
assert_eq '[]' "$(comments 'acme/host#1' | js 'b.filter(c => c.includes(" decided ("))')" "N: neither wrote a decision to the epic"

# --- N. an apply on a drop fleet's item: 403, no journal line ---------------------------------
assert_eq 'true' "$(get '/api/inbox?fleet=drop-lab' | sed '$d' | js 'b.items.some(i => i.id === "alarm:escalation-cap#12" && i.readOnly === true)')" "N: the drop fleet's item is in the inbox, read-only"
R=$(post /api/fleets/drop-lab/unblock/apply '{"item":"alarm:escalation-cap#12","option":"hold"}')
assert_eq 403 "$(code "$R")" "N: an apply on a drop fleet's item is a 403"
assert_contains "$(body "$R")" "drop fleet" "N: the 403 says why"
assert_empty "$(find "$TMP/drop" -name 'events.jsonl')" "N: the 403 writes no journal in the drop directory"
cmp -s "$ST/events.jsonl" "$TMP/events.before" && _pass "N: nor a line in a local fleet's journal" || _fail "N: nor a line in a local fleet's journal" "$(events)"

# =====================================================================================
# 2. The parsed ask answered with a note, then a cycle. 3. The package alarm
#    answered hold, before that cycle: the cycle is the one that would launch it.
# =====================================================================================
echo "2. the parsed ask answered through the API; 3. the package alarm held"
WT1="$FX/worktrees/api-j1-1"
LOCAL1=$(git -C "$WT1" rev-parse HEAD); REMOTE1=$(git --git-dir "$FX/remote.git" rev-parse feat/j1-1-runner)
git -C "$WT1" ls-files --error-unmatch -- .agentic/cells/feat/j1-1-runner/BLOCKER.md > /dev/null 2>&1 && _fail "2: setup: BLOCKER.md is untracked" "git tracks it" || _pass "2: setup: BLOCKER.md is untracked"
R=$(post /api/fleets/open/unblock/apply "$ANSWER")
assert_eq "200|0" "$(code "$R")|$(body "$R" | js 'b.exit')" "2: POST unblock/apply answers 200, the run exits 0"
assert_eq '["record:true","unpark:true","rework:true"]' "$(body "$R" | js 'b.report.ran.map(s => s.step + ":" + s.ok)')" "2: the plan records, unparks and posts REWORK"
assert_eq 'true|undefined' "$(body "$R" | js 'b.report.ran[1].untracked + "|" + b.report.ran[1].sha')" "2: the unpark step answers untracked, with no commit sha (#526)"
[ -e "$BLOCKER1" ] && _fail "2: the untracked BLOCKER.md is gone" "$BLOCKER1 is still there" || _pass "2: the untracked BLOCKER.md is gone"
assert_eq "$LOCAL1|$REMOTE1" "$(git -C "$WT1" rev-parse HEAD)|$(git --git-dir "$FX/remote.git" rev-parse feat/j1-1-runner)" "2: with no commit and no push"
assert_empty "$(git -C "$WT1" status --porcelain)" "2: and the worktree is clean"
assert_eq "[\"REWORK: coordinator @ $REMOTE1\"]" "$(comments 'acme/api#201')" "2: REWORK names the pushed head on the PR"
assert_eq 'coordinator coordinator|b|run the browser runner|use the staging browser|11|J1.1' "$(ev answered ask:J1.1-a '[e.by, e.option, e.label, e.note, e.issue, e.package].join("|")')" "2: the journal's answer holds who, the option, its label and the note"

# 3: the hold, answered the same way.
R=$(post /api/fleets/open/unblock/apply '{"item":"alarm:launch-trust#15","option":"hold"}')
assert_eq "200|0" "$(code "$R")|$(body "$R" | js 'b.exit')" "3: POST unblock/apply (hold) answers 200, the run exits 0"
assert_eq '["record:true","label:true","label:true"]' "$(body "$R" | js 'b.report.ran.map(s => s.step + ":" + s.ok)')" "3: hold records and removes two labels"
assert_eq '["worker:a"]' "$(labels 15)" "3: agent-ready and cell:queued are removed"
assert_eq '["answered alarm:launch-trust#15","applied alarm:launch-trust#15"]' "$(events 'e.key === "alarm:launch-trust#15" && e.type !== "raised"')" "3: the journal holds the answer and that it was applied"

# The workspace is trusted now: nothing but the hold keeps J1.5 from launching.
trust
cycle
assert_eq 0 "$EXIT" "2: the second cycle exits 0"
assert_eq '["J1.1 2"]' "$(launched)" "2: the cycle re-dispatches J1.1, attempt 2; 3: and does not launch the held J1.5"
assert_eq 'false' "$(out "'journalError' in b")" "2: the cycle reports no journalError"
R=$(get '/api/fleets/open/journal?issue=11')
assert_eq '["raised parked:11","answered ask:J1.1-a","applied ask:J1.1-a","cleared parked:11"]' "$(body "$R" | js 'b.events.map(e => e.type + " " + e.key)')" \
  "2: the journal holds, in order, raised (parked:11), answered and applied (the ask), cleared (parked:11)"
assert_eq 'true' "$(body "$R" | js 'b.events.every((e, n) => n === 0 || Date.parse(b.events[n - 1].at) <= Date.parse(e.at))')" "2: and their times are in that order"
P1=$(prompt J1.1.1)
assert_eq "-p" "$(printf '%s\n' "$P1" | head -n 1)" "2: the worker ran detached (-p <prompt>)"
assert_contains "$P1" "run the browser runner" "2: the relaunched worker's prompt holds the option label"
assert_contains "$P1" "use the staging browser" "2: and the note"
DAY1=$(ev answered ask:J1.1-a 'e.at.slice(0, 10)')
assert_contains "$P1" "address the review comments on PR #201. Decided since your last attempt: ask:J1.1-a: run the browser runner — use the staging browser (coordinator coordinator, $DAY1)." "2: as the decision after the re-dispatch reason"
assert_contains "$(st 's.dispatches["J1.1"][1].reason')" "Decided since your last attempt: ask:J1.1-a: run the browser runner — use the staging browser" "2: the dispatch record holds the same decision"

# 3, after the cycle.
assert_eq '["worker:a"]' "$(labels 15)" "3: the cycle does not queue J1.5 again"
assert_eq 0 "$(argv_count J1.5)" "3: no worker was launched for J1.5"
assert_eq 'undefined' "$(st 'String(s.sessions[15])')" "3: and it has no session"
IDS=$(inbox 'items.map(i => i.id)')
assert_not_contains "$IDS" '"alarm:launch-trust#15"' "3: the alarm item is gone"
assert_contains "$IDS" '"held:15"' "3: held:15 is listed"
assert_not_contains "$IDS" 'J1.1' "2: the answered package has no item left"
assert_not_contains "$IDS" '"alarm:pulls-failed"' "2: the fleet alarm that cleared is gone"
assert_eq '["cleared alarm:launch-trust#15","cleared alarm:pulls-failed","cleared parked:11"]' "$(events 'e.type === "cleared"' | js 'b.slice().sort()')" "2: the cycle clears what no longer holds, and only that"
assert_eq 1 "$(events 'e.type === "raised" && e.key === "alarm:escalation-cap#14"' | js 'b.length')" "2: an alarm that is still open is not raised twice"

# =====================================================================================
# 4. A second REWORK at an unchanged head re-dispatches once (#501).
# =====================================================================================
echo "4. a second REWORK at an unchanged head"
wait_exit 11-2
assert_eq "{\"sha\":\"$REMOTE1\",\"n\":1}" "$(st 's.rework["acme/api"][201]')" "4: the first REWORK is recorded as one marker at the head"
printf 'REWORK: reviewer @ %s\n' "$REMOTE1" | "$FX/bin/gh" pr comment 201 --repo acme/api > /dev/null
assert_eq "$REMOTE1" "$(git --git-dir "$FX/remote.git" rev-parse feat/j1-1-runner)" "4: the head has not moved"
cycle
assert_eq '["J1.1 3"]' "$(launched)" "4: the second REWORK re-dispatches J1.1, attempt 3"
assert_contains "$(prompt J1.1.2)" "The previous attempt ended with: review-failed: REWORK by reviewer at ${REMOTE1:0:7}" "4: the prompt names who asked second"
assert_not_contains "$(prompt J1.1.2)" "Decided since your last attempt" "4: the decision is not told twice"
wait_exit 11-3
cycle
assert_eq '[]' "$(launched)" "4: a further cycle with no new REWORK re-dispatches nothing"
assert_eq "{\"sha\":\"$REMOTE1\",\"n\":2}" "$(st 's.rework["acme/api"][201]')" "4: both markers are recorded as acted on"
assert_eq "3|2" "$(st 's.dispatches["J1.1"].length')|$(argv_count J1.1)" "4: one re-dispatch per REWORK: three dispatches, two relaunches"
assert_eq "$REMOTE1" "$(git --git-dir "$FX/remote.git" rev-parse feat/j1-1-runner)" "4: at a head that never moved"

# =====================================================================================
# 5. Fixture B: the same fleet, latched.
# =====================================================================================
echo "5. fixture B: the same fleet latched"
use latched
node -e "const fs=require('fs'); const f='$ST/state.json'; const s=JSON.parse(fs.readFileSync(f,'utf8')); s.streak=3; s.latched={ at: '2026-12-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' }; fs.writeFileSync(f, JSON.stringify(s, null, 2))"
trust
cycle
assert_eq 78 "$EXIT" "5: a cycle on the latched fleet exits 78"
assert_eq '["raised latched"]' "$(events 'e.key === "latched"')" "5: and journals the latch, once"
assert_eq 'latched|latch|resume|["resume","stay"]' "$(inbox '(i => [i.id, i.source, i.recommended, JSON.stringify(i.options.map(o => o.key))].join("|"))(items[0])')" "5: the inbox lists the latch first, resume recommended"
assert_eq "$(ev raised latched 'e.at')" "$(item latched 'i.raisedAt')" "5: its raisedAt is the journal's"
assert_eq 'latched' "$(get /api/inbox | sed '$d' | js 'b.items[0].id + (b.items[0].fleet === "latched" ? "" : " of " + b.items[0].fleet)')" "5: first of every fleet's items"
assert_contains "$(inbox 'items.map(i => i.id)')" '"ask:J1.1-a"' "5: the fleet's other exceptions are listed after it"
LOUT=$(fleet launch 15 --apply 2>/dev/null); LEXIT=$?
assert_eq 78 "$LEXIT" "5: fleet launch 15 --apply exits 78 (#540)"
assert_eq '["latched"]|[]' "$(printf '%s' "$LOUT" | js 'JSON.stringify(b.alarms.map(a => a.code)) + "|" + JSON.stringify(b.launched)')" "5: and names latched, launching nothing"
assert_eq 0 "$(argv_count J1.5)" "5: no worker was launched"

# =====================================================================================
# N. decisionPolicy "recommended": the cycle applies no catalog alarm item.
# =====================================================================================
echo "N. the same fleet under decisionPolicy recommended"
use policy
touch "$FX/gh/fail-pulls"
cycle
rm -f "$FX/gh/fail-pulls"
assert_eq '["escalation-cap#14","launch-trust#15","pulls-failed"]' "$(alarms)" "N policy: setup: the first cycle raises the three alarms"
set_config '{ "decisionPolicy": "recommended" }'
LIST=$(fleet unblock list --json 2>/dev/null)
assert_eq '["alarm:escalation-cap#14","alarm:launch-trust#15","alarm:pulls-failed"]' "$(printf '%s' "$LIST" | js 'b.items.filter(i => i.source === "alarm").map(i => i.id).sort()')" "N policy: the three alarm items are listed"
assert_eq '[]' "$(printf '%s' "$LIST" | js 'b.items.filter(i => i.source === "alarm" && !/^stay \(/.test(i.policy)).map(i => i.id + " " + i.policy)')" "N policy: the policy's verdict on each alarm item is stay"
assert_eq 'apply' "$(printf '%s' "$LIST" | js 'b.items.find(i => i.id === "ask:J1.1-a").policy')" "N policy: (and apply on the parsed ask: the policy is live)"
cycle
assert_contains "$(out 'b.decided.map(d => d.id)')" '"ask:J1.1-a"' "N policy: the cycle decides the parsed ask"
assert_eq '[]' "$(out 'b.decided.filter(d => /^alarm:/.test(d.id)).map(d => d.id)')" "N policy: the cycle applies no catalog alarm item"
assert_eq '[]' "$(events '/^alarm:/.test(e.key) && e.type !== "raised" && e.type !== "cleared"')" "N policy: the journal holds no answer to an alarm"
assert_eq '["answered ask:J1.1-a","applied ask:J1.1-a"]' "$(events 'e.by === "policy recommended"')" "N policy: what the policy answered is journaled as its own"
assert_eq '["agent-ready","cell:queued","worker:a"]' "$(labels 15)" "N policy: the held alarm's package keeps its labels"
assert_eq '[]' "$(node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json','utf8'))['acme/host#1'] || []; console.log(JSON.stringify(c.map(x => x.body).filter(b => /(launch-trust|pulls-failed|escalation-cap) decided/.test(b))))")" "N policy: the epic carries no decision on an alarm"
assert_contains "$(fleet unblock list --json 2>/dev/null | js 'b.items.map(i => i.id)')" '"alarm:launch-trust#15"' "N policy: the alarm item is still listed for a person"

# =====================================================================================
# N. wip-cap and no-movement are in neither the inbox nor the journal.
# =====================================================================================
echo "N. wip-cap and no-movement"
use cap
trust
set_config '{ "wipCap": 1 }'
export CLAUDE_STUB_MODE_J1_5=sleep CLAUDE_STUB_SLEEP=300
cycle
unset CLAUDE_STUB_MODE_J1_5 CLAUDE_STUB_SLEEP
GROUPS_+=("$(st 's.sessions[15].pid')")
assert_eq '["J1.5 1"]' "$(launched)" "N cap: the one slot goes to J1.5"
assert_contains "$(alarms)" '"wip-cap#17"' "N cap: the cycle raises wip-cap for J1.7"
assert_eq 'false|false' "$(catalog wip-cap queue)|$(catalog no-movement queue)" "N cap: the catalog queues neither wip-cap nor no-movement"
# No cycle raises no-movement (see the header): the newest record is made to name it.
NEWEST=$(ls "$ST/cycles/"*.json | sort | tail -n 1)
node -e "const fs=require('fs'); const f=process.argv[1]; const r=JSON.parse(fs.readFileSync(f,'utf8')); r.alarms.push({ code: 'no-movement', detail: '1 package(s) were dispatchable and none launched' }); fs.writeFileSync(f, JSON.stringify(r, null, 2))" "$NEWEST"
assert_eq '["escalation-cap","no-movement","wip-cap"]' "$(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).alarms.map(a => a.code).sort()))" "$NEWEST")" "N cap: the newest cycle record names wip-cap and no-movement beside a queued alarm"
IDS=$(inbox 'items.map(i => i.id)')
assert_contains "$IDS" '"alarm:escalation-cap#14"' "N cap: the inbox reads that record (its queued alarm is listed)"
assert_not_contains "$IDS" 'wip-cap' "N cap: wip-cap is not in the inbox"
assert_not_contains "$IDS" 'no-movement' "N cap: no-movement is not in the inbox"
assert_eq '["raised alarm:escalation-cap#14","raised parked:11","raised parked:12","raised parked:13"]' "$(events | js 'b.slice().sort()')" "N cap: the journal holds the queued alarm and the parked packages: no wip-cap, no no-movement"
assert_eq '["alarm:escalation-cap#14"]' "$(node -e "const { exceptionsOf } = require('$SRC/cycle'); console.log(JSON.stringify([...exceptionsOf({ alarms: [{ code: 'no-movement', detail: 'x' }, { code: 'wip-cap', detail: 'x', issue: 17 }, { code: 'escalation-cap', detail: 'x', issue: 14 }] }, { sessions: {}, latched: null }).keys()]))")" \
  "N cap: the rule the cycle journals by gives wip-cap and no-movement no key"

finish
