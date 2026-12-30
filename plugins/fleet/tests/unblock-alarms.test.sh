#!/usr/bin/env bash
# Every queued alarm is an item of `fleet unblock list` (J0.6, #551), on the
# queued-alarms fixture fleet (tests/fixtures/unblock-alarms/setup.sh) with the
# gh stub: two queued packages, and cycle records holding one alarm of each
# catalog `recommended` value, with and without an issue.
#
# What is proved:
#   A. list: each queued code and issue is one item, with at least two options,
#      a recommended one among them, and the catalog's kind, meaning and action;
#      pulls-failed raised twice is one item whose question joins the details;
#      a hold code with no issue recommends ack; a code with no catalog entry
#      is an item; locked, wip-cap, no-movement, notice-failed and the latched
#      alarm are never items; a new item has class null and policy
#      "stay (no class)"; escalation-cap keeps its id, options and class.
#   B. two packages with the same code have different decision ids, and
#      answering one leaves the other listed.
#   C. hold: the dry run plans record and two label removals; --apply removes
#      agent-ready and cell:queued and records the decision; the alarm item is
#      gone and held:<n> is listed; the next `fleet cycle --apply` launches the
#      other package and not the held one.
#   D. ack hides the item while the alarm stays in the newest records; a record
#      without it, then one with it, lists it again. keep stays listed.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SETUP="$FLEET_DIR/tests/fixtures/unblock-alarms/setup.sh"
STUBS="$FLEET_DIR/tests/stubs"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
unset FLEET_CONFIG FLEET_ONLY_ISSUE CLAUDECODE
export FLEET_STUB_LOGIN=coordinator

fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  mkdir -p "$FX/claude-log"
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  export CLAUDE_BIN="$STUBS/claude.sh" CLAUDE_STUB_LOG="$FX/claude-log" CLAUDE_STUB_TARGET="acme/api" CLAUDE_CONFIG_FILE="$FX/claude.json"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
ids() { fleet unblock list --json 2>/dev/null | js 'b.items.map(i => i.id).sort()'; }
labels() { node -e "const fs = require('fs'); const o = JSON.parse(fs.readFileSync('$FX/gh/labels.json', 'utf8')); const i = JSON.parse(fs.readFileSync('$FX/gh/issues.json', 'utf8')).find(x => x.number === $1); console.log(JSON.stringify((o[$1] || i.labels).slice().sort()))"; }
comments() { node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json', 'utf8'))['acme/host#1'] || []; console.log(JSON.stringify(c.map(x => x.body).filter(x => / decided \(/.test(x))))"; }
# record <cycle id> <minutes from now> <alarms json>: a cycle record at that time.
record() {
  node -e "
const [id, min, alarms] = process.argv.slice(1);
require('fs').writeFileSync('$FX/state/cycles/' + id + '.json', JSON.stringify({ cycleId: id, at: new Date(Date.now() + Number(min) * 60000).toISOString(), dryRun: false, outcome: 'alarm', alarms: JSON.parse(alarms) }));" "$1" "$2" "$3"
}
TODAY=$(date -u +%Y-%m-%d)
ALL='["alarm:escalation-cap#5","alarm:future-code#5","alarm:launch-trust#4","alarm:launch-trust#5","alarm:pulls-failed","alarm:sync-failed","alarm:unlaunchable","alarm:worker-vanished#9"]'
ITEM() { printf 'b.items.find(i => i.id === "%s")' "$1"; }

# --- A. list ------------------------------------------------------------------------------
fixture a || exit 1
OUT=$(fleet unblock list --json 2>"$TMP/a.err"); RC=$?
assert_eq 0 "$RC" "A: list --json exits 0"
assert_eq "$ALL" "$(printf '%s' "$OUT" | js 'b.items.map(i => i.id).sort()')" "A: each queued code and issue is one item; locked, wip-cap, no-movement, notice-failed and latched are none"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => i.source !== "alarm").map(i => i.id)')" "A: every item is an alarm item"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => i.options.length < 2).map(i => i.id)')" "A: every item has at least two options"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => !i.options.some(o => o.key === i.recommended)).map(i => i.id)')" "A: every item's recommended is one of its option keys"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => !(typeof i.meaning === "string" && i.meaning && typeof i.action === "string" && i.action && typeof i.kind === "string" && i.kind)).map(i => i.id)')" "A: every item has a kind, a meaning and an action"
CAT="require('$FLEET_DIR/src/alarm-catalog.js')"
assert_eq "$(node -e "const e = $CAT.entryOf('launch-trust'); console.log([e.kind, e.meaning, e.action].join('|'))")" "$(printf '%s' "$OUT" | js "(i => [i.kind, i.meaning, i.action].join('|'))($(ITEM 'alarm:launch-trust#4'))")" "A: kind, meaning and action are the catalog's"
T4=$(ITEM 'alarm:launch-trust#4')
assert_eq '["hold","ack","keep"]|hold' "$(printf '%s' "$OUT" | js "JSON.stringify($T4.options.map(o => o.key)) + '|' + $T4.recommended")" "A: a hold code with an issue: hold, ack, keep; hold recommended"
assert_eq 'Hold the package: remove agent-ready and cell:queued|Acknowledge: the cause is being fixed; hide this until it clears or recurs|Keep it listed' "$(printf '%s' "$OUT" | js "$T4.options.map(o => o.label).join('|')")" "A: the option labels"
assert_eq '[{"kind":"record"},{"kind":"label","remove":"agent-ready"},{"kind":"label","remove":"cell:queued"}]' "$(printf '%s' "$OUT" | js "$T4.options[0].steps")" "A: hold records, then removes agent-ready and cell:queued"
assert_eq '[["record"],["record"]]|[false,true]' "$(printf '%s' "$OUT" | js "JSON.stringify($T4.options.slice(1).map(o => o.steps.map(s => s.kind))) + '|' + JSON.stringify($T4.options.slice(1).map(o => Boolean(o.hold)))")" "A: ack and keep record only; keep is a hold"
assert_eq 'null|Q1.1|4|https://github.com/acme/host/issues/4' "$(printf '%s' "$OUT" | js "(i => [String(i.class), i.package, i.issue, i.url].join('|'))($T4)")" "A: a new item has class null, its package and its issue"
assert_eq '["alarm:escalation-cap#5"]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => i.class !== null).map(i => i.id)')" "A: only the decision alarm has a class"
node -e "const f='$FX/fleet.config.json'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), decisionPolicy: 'recommended' }, null, 2))"
assert_eq '["stay (no class)"]' "$(fleet unblock list --json 2>/dev/null | js '[...new Set(b.items.filter(i => i.class === null).map(i => i.policy))]')" "A: under decisionPolicy recommended, every new item's policy is stay (no class)"
assert_eq '2026-01-05T08:00:00.000Z|20260105T080000Z-0001' "$(printf '%s' "$OUT" | js "$T4.since + '|' + $T4.alarm.firstSeen")" "A: since is the first record of the run"
UL=$(ITEM 'alarm:unlaunchable')
assert_eq '["ack","keep"]|ack|unlaunchable' "$(printf '%s' "$OUT" | js "JSON.stringify($UL.options.map(o => o.key)) + '|' + $UL.recommended + '|' + $UL.decisionId")" "A: a hold code with no issue: ack and keep; ack recommended; the bare code its decision id"
WV=$(ITEM 'alarm:worker-vanished#9')
assert_eq '["hold","ack","keep"]|ack|#9 worker-vanished|null' "$(printf '%s' "$OUT" | js "JSON.stringify($WV.options.map(o => o.key)) + '|' + $WV.recommended + '|' + $WV.decisionId + '|' + $WV.package")" "A: an ack code with an issue that is no package: ack recommended, decision id #<issue> <code>"
assert_eq '["ack","keep"]|ack' "$(printf '%s' "$OUT" | js "(i => JSON.stringify(i.options.map(o => o.key)) + '|' + i.recommended)($(ITEM 'alarm:sync-failed'))")" "A: an ack code with no issue: ack and keep"
PF=$(ITEM 'alarm:pulls-failed')
assert_eq '1' "$(printf '%s' "$OUT" | js 'b.items.filter(i => /pulls-failed/.test(i.id)).length')" "A: pulls-failed raised twice is one item"
assert_eq 'acme/api: HTTP 502\nacme/web: HTTP 503' "$(printf '%s' "$OUT" | js "JSON.stringify($PF.question).slice(1, -1)")" "A: its question joins the details"
FC=$(ITEM 'alarm:future-code#5')
assert_eq '["hold","ack","keep"]|ack|Q1.2 future-code|fix' "$(printf '%s' "$OUT" | js "JSON.stringify($FC.options.map(o => o.key)) + '|' + [$FC.recommended, $FC.decisionId, $FC.kind].join('|')")" "A: a code with no catalog entry is an item, ack recommended"
ESC=$(ITEM 'alarm:escalation-cap#5')
assert_eq '["raise","recut","hold"]|recut|budget|Q1.2 escalation-cap' "$(printf '%s' "$OUT" | js "JSON.stringify($ESC.options.map(o => o.key)) + '|' + [$ESC.recommended, $ESC.class, $ESC.decisionId].join('|')")" "A: escalation-cap keeps its options, recommendation, class and decision id"
assert_empty "$(cat "$FX/gh/writes.log")" "A: list writes nothing"

# --- B. two packages, one code ----------------------------------------------------------
fixture b || exit 1
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq 'Q1.1 launch-trust|Q1.2 launch-trust' "$(printf '%s' "$OUT" | js "$(ITEM 'alarm:launch-trust#4').decisionId + '|' + $(ITEM 'alarm:launch-trust#5').decisionId")" "B: two packages with one code have different decision ids"
OUT=$(fleet unblock apply --item alarm:launch-trust#5 --option ack --note "trust is being accepted" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "B: ack on Q1.2's alarm exits 0"
assert_eq "[\"Q1.2 launch-trust decided (coordinator coordinator, $TODAY): Acknowledge: the cause is being fixed; hide this until it clears or recurs. trust is being accepted\"]" "$(comments)" "B: the record names Q1.2's decision"
NOW=$(ids)
assert_not_contains "$NOW" '"alarm:launch-trust#5"' "B: the answered alarm is no longer listed"
assert_contains "$NOW" '"alarm:launch-trust#4"' "B: the other package's alarm is still listed"
assert_eq '["agent-ready","cell:queued","worker:a"]' "$(labels 5)" "B: ack changes no label"

# --- C. hold ------------------------------------------------------------------------------
fixture c || exit 1
OUT=$(fleet unblock apply --item alarm:launch-trust#4 --option hold 2>/dev/null); RC=$?
assert_eq 0 "$RC" "C: the dry run exits 0"
assert_eq '["record","label","label"]|remove agent-ready from acme/host#4|remove cell:queued from acme/host#4' "$(printf '%s' "$OUT" | js 'JSON.stringify(b.plan.map(s => s.step)) + "|" + b.plan[1].detail + "|" + b.plan[2].detail')" "C: the dry run plans record and both label removals"
assert_empty "$(cat "$FX/gh/writes.log")" "C: the dry run writes nothing"
OUT=$(fleet unblock apply --item alarm:launch-trust#4 --option hold --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "C: hold --apply exits 0"
assert_eq '["record:true","label:true","label:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "C: every step ran"
assert_eq '["worker:a"]' "$(labels 4)" "C: agent-ready and cell:queued are removed from #4"
assert_eq "[\"Q1.1 launch-trust decided (coordinator coordinator, $TODAY): Hold the package: remove agent-ready and cell:queued.\"]" "$(comments)" "C: the decision is recorded"
NOW=$(ids)
assert_not_contains "$NOW" '"alarm:launch-trust#4"' "C: the alarm item is gone"
assert_contains "$NOW" '"held:4"' "C: the package is listed as held"
OUT=$(fleet cycle --apply --json 2>"$TMP/c.err")
assert_eq '["Q1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')" "C: the next cycle launches Q1.2 and not the held Q1.1"
wait_for_file "$FX/claude-log/Q1.2.1.argv"
assert_eq '["worker:a"]' "$(labels 4)" "C: the cycle does not queue #4 again"
NOW=$(ids)
assert_not_contains "$NOW" '#4"' "C: after the cycle, no alarm item for #4"
assert_contains "$NOW" '"held:4"' "C: after the cycle, held:4 is listed"

# --- D. ack and keep ------------------------------------------------------------------------
fixture d || exit 1
OUT=$(fleet unblock apply --item alarm:sync-failed --option keep --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "D: keep exits 0"
assert_eq "$ALL" "$(ids)" "D: keep is a hold: the item stays listed"
OUT=$(fleet unblock apply --item alarm:sync-failed --option ack --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "D: ack exits 0"
assert_eq '["record:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "D: ack records and runs nothing else"
assert_not_contains "$(ids)" '"alarm:sync-failed"' "D: ack hides the item while the alarm is in the newest record"
SYNC='[{"code":"sync-failed","detail":"sync-cells.sh exited 1: gh: HTTP 502"}]'
record 20990101T000000Z-0003 60 "$SYNC"
assert_eq '[]' "$(ids)" "D: a newer record with the same alarm: still hidden"
record 20990101T010000Z-0004 120 '[]'
assert_eq '[]' "$(ids)" "D: a record without the alarm: nothing listed"
record 20990101T020000Z-0005 180 "$SYNC"
assert_eq '["alarm:sync-failed"]' "$(ids)" "D: the alarm came back after it cleared: listed again"

finish
