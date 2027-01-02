#!/usr/bin/env bash
# UW.3 (#625): the unblock wizard on a finished fleet, on the unblock fixture
# fleet (tests/fixtures/ui-unblock/setup.sh) with the gh stub.
#
# What is proved:
#   A. a latched fleet whose packages all carry cell:merged lists one item, the
#      latch, with complete { merged: <n> }, recommended stay; the question says
#      so. Negative: one package not merged (a closed issue without the label
#      counts as not merged), and the item has no complete and recommends resume.
#   B. a parked session with an open ask and a refusal whose package is merged
#      gives no item. Negative: the same session, package not merged: both.
#   C. a cycle closes a parked session whose package PR is merged, outcome pr,
#      launches nothing, whether or not BLOCKER.md is still there; the latch
#      reason names no merged package. Negative: a package not merged keeps its
#      session parked and named.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SETUP="$FLEET_DIR/tests/fixtures/ui-unblock/setup.sh"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

unset FLEET_CONFIG FLEET_UI_FLEET_BIN
export FLEET_STUB_LOGIN=coordinator

fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

# merge_labels <issue>... -- cell:merged on each issue, and the issue closed, as the merge stage leaves it.
merge_labels() {
  node -e "
    const fs = require('fs'); const f = '$FX/gh/issues.json';
    const a = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const n of process.argv.slice(1).map(Number)) {
      const i = a.find(x => x.number === n);
      i.labels = [...i.labels.filter(l => !/^cell:/.test(l)), 'cell:merged']; i.state = 'CLOSED';
    }
    fs.writeFileSync(f, JSON.stringify(a, null, 2));" "$@"
}
# state_edit <js over s> -- edit state.json.
state_edit() { node -e "const fs=require('fs'),f='$FX/state/state.json';const s=JSON.parse(fs.readFileSync(f,'utf8'));$1;fs.writeFileSync(f,JSON.stringify(s));"; }
# latch -- latch the fleet; no alarm in the newest cycle record.
latch() {
  state_edit "s.latched = { at: '2027-01-01T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' }"
  node -e "const fs=require('fs'),f='$FX/state/cycles/20261218T080000Z-0001.json';const r=JSON.parse(fs.readFileSync(f,'utf8'));r.alarms=[];fs.writeFileSync(f,JSON.stringify(r));"
}

# --- A. the latch item of a finished fleet ---------------------------------------------------
fixture a || exit 1
latch
merge_labels 4 5 6 7
OUT=$(fleet unblock list --json 2>"$TMP/a.err"); RC=$?
assert_eq 0 "$RC" "A: list exits 0"
assert_eq '["latched"]' "$(printf '%s' "$OUT" | js 'b.items.map(i => i.id)')" "A: every package merged: one item, the latch"
assert_eq '{"merged":4}' "$(printf '%s' "$OUT" | js 'b.items[0].complete')" "A: the latch item carries complete { merged: 4 }"
assert_eq 'stay' "$(printf '%s' "$OUT" | js 'b.items[0].recommended')" "A: stay is recommended"
assert_eq '["resume","stay"]' "$(printf '%s' "$OUT" | js 'b.items[0].options.map(o => o.key)')" "A: Resume stays available"
assert_contains "$(printf '%s' "$OUT" | js 'b.items[0].question')" "All 4 packages are merged" "A: the question says all 4 packages are merged"
assert_contains "$(printf '%s' "$OUT" | js 'b.items[0].question')" "finished" "A: the question says the fleet is finished"

fixture a2 || exit 1
latch
merge_labels 4 5 6
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq 'resume|undefined' "$(printf '%s' "$OUT" | js 'b.items[0].recommended + "|" + b.items[0].complete')" "A: one package not merged: resume, no complete"
assert_not_contains "$(printf '%s' "$OUT" | js 'b.items[0].question')" "finished" "A: one package not merged: the question is as before"

# A closed package with no cell:* label is not left (fleet close does not count it,
# sync-cells.sh reads labeled packages only); the count leaves it out.
# unlabel <issue> <state> <labels-json> -- set an issue's state and labels.
relabel() {
  node -e "
    const fs = require('fs'); const f = '$FX/gh/issues.json'; const a = JSON.parse(fs.readFileSync(f, 'utf8'));
    const i = a.find(x => x.number === $1); i.state = '$2'; i.labels = $3; fs.writeFileSync(f, JSON.stringify(a));"
}
fixture a3 || exit 1
latch
merge_labels 4 5 6 7
relabel 7 CLOSED '[]'
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '{"merged":3}|stay' "$(printf '%s' "$OUT" | js 'JSON.stringify(b.items[0].complete) + "|" + b.items[0].recommended')" "A: a closed package with no cell:* label is not left, and is not counted"
assert_contains "$(printf '%s' "$OUT" | js 'b.items[0].question')" "All 3 packages are merged" "A: the question counts the cell:merged packages only"

fixture a4 || exit 1
latch
merge_labels 4 5 6 7
relabel 7 OPEN '[]'
assert_eq 'resume|undefined' "$(fleet unblock list --json 2>/dev/null | js 'b.items[0].recommended + "|" + b.items[0].complete')" "A: the same package open with no cell:* label is left"

fixture a5 || exit 1
latch
merge_labels 4 5 6 7
relabel 7 CLOSED '["cell:active"]'
assert_eq 'resume|undefined' "$(fleet unblock list --json 2>/dev/null | js 'b.items[0].recommended + "|" + b.items[0].complete')" "A: the same package closed with cell:active is left"

fixture a6 || exit 1
latch
relabel 4 CLOSED '[]'; relabel 5 CLOSED '[]'; relabel 6 CLOSED '[]'; relabel 7 CLOSED '[]'
assert_eq 'resume|undefined' "$(fleet unblock list --json 2>/dev/null | js 'b.items[0].recommended + "|" + b.items[0].complete')" "A: no package cell:merged: not finished"

# --- B. a merged package is never an item --------------------------------------------------------
fixture b || exit 1
state_edit "s.sessions['4'].target = 'acme/api'; s.sessions['4'].refused = [{ tool: 'Bash', command: 'docker compose up', rule: 'Bash(docker compose *)' }]"
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '["ask:N3.4-a","refused:N3.4","alarm:escalation-cap#5","held:6"]' "$(printf '%s' "$OUT" | js 'b.items.map(i => i.id)')" "B: package not merged: its ask and its refusal are items"
merge_labels 4
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '["alarm:escalation-cap#5","held:6"]' "$(printf '%s' "$OUT" | js 'b.items.map(i => i.id)')" "B: package merged: no ask, no refusal"

# --- C. a cycle settles a parked session whose PR is merged -------------------------------------
cycle() {
  OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); RC=$?
}
# set_pr <field> <json> -- on PR #40.
set_pr() { node -e "const f='$FX/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===40)['$1']=JSON.parse(process.argv[1]);fs.writeFileSync(f,JSON.stringify(a,null,2))" "$2"; }
session() { node -e "const s=require('$FX/state/state.json').sessions['4']; console.log($1)"; }

fixture c || exit 1
merge_labels 4
set_pr state '"MERGED"'
state_edit "s.streak = 2"
cycle
assert_file "$FX/worktrees/api-n3-4/.agentic/cells/feat/n3-4-queues-admin-names/BLOCKER.md" "C: BLOCKER.md is still in the worktree"
assert_eq 'closed|pr' "$(session 's.status + "|" + s.outcome')" "C: the parked session is closed, outcome pr, with BLOCKER.md still there"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.launched')" "C: nothing launched"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.escalations')" "C: no escalation"
assert_eq 'feat/n3-4-queues-admin-names' "$(git -C "$FX/worktrees/api-n3-4" rev-parse --abbrev-ref HEAD)" "C: the worktree and its branch are untouched"
assert_eq 'movement' "$(printf '%s' "$OUT" | js 'b.outcome')" "C: settling the session is movement"
state_edit "s.streak = 2"
cycle
assert_contains "$(node -e "console.log(JSON.stringify(require('$FX/state/state.json').latched))")" "consecutive cycles" "C: the next idle cycles latch the fleet"
assert_not_contains "$(node -e "console.log(JSON.stringify(require('$FX/state/state.json').latched))")" "N3.4" "C: the latch reason names no merged package"

fixture c3 || exit 1
state_edit "s.streak = 2"
cycle
assert_contains "$(node -e "console.log(JSON.stringify(require('$FX/state/state.json').latched))")" "N3.4 (#4)" "C: a package not merged is named in the latch reason"
assert_eq 'parked' "$(session 's.status')" "C: a package not merged stays parked"

finish
