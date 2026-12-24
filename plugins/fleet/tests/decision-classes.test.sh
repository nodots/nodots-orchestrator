#!/usr/bin/env bash
# Decision classes (F0.6, #493): the class of each blocked item, the three
# decision-policy keys, and the policy verdict `fleet unblock list` shows. On
# the unblock fixture fleet (tests/fixtures/ui-unblock/setup.sh), whose parked
# ask N3.4-a recommends (b), a plan of record, unpark and rework.
#
# What is proved:
#   A. under decisionPolicy "recommended": an ask with Class: lane-test and a
#      recommended option lists policy: apply; Class: scope, no Class:, an
#      unknown class, and an ask with no recommended option list stay with the
#      reason; a recommended option with a manual step lists stay.
#   B. the classes of the other sources: escalation-cap is budget and stays
#      under the default allow list; a held package is scope; the latch is resume.
#   C. decisionPolicy unset: every item lists stay (policy manual).
#   D. policyVerdict: a config step stays; a hold stays; the per-package cap.
#   E. validation: an unknown policy, an unknown class, a bad cap fail naming
#      the key, in the fleet file and in the user file.
#   F. the text of unblock list shows class and policy; fleet doctor prints the
#      policy line.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SETUP="$FLEET_DIR/tests/fixtures/ui-unblock/setup.sh"
FIXD="$FLEET_DIR/tests/fixtures/decision-classes"
UNBLOCK="$FLEET_DIR/src/unblock.js"
CFG="require('$FLEET_DIR/src/config.js')"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
unset FLEET_CONFIG
export FLEET_STUB_LOGIN=coordinator

BRANCH=feat/n3-4-queues-admin-names
fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  BLK="$FX/worktrees/api-n3-4/.agentic/cells/$BRANCH/BLOCKER.md"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# set_config <json object merged into fleet.config.json>
set_config() { node -e "const f='$FX/fleet.config.json'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), ...$1 }, null, 2))"; }
# set_class <value | none>: the N3.4 BLOCKER.md with that Class: line after Kind:.
set_class() { node -e "const fs=require('fs'); const f='$BLK'; const t=fs.readFileSync(f,'utf8').replace(/^\*\*Class:\*\*.*\n/m,''); fs.writeFileSync(f, process.argv[1]==='none' ? t : t.replace(/^(\*\*Kind:\*\*.*\n)/m, '\$1**Class:** '+process.argv[1]+'\n'))" "$1"; }
ASK='b.items.find(i => i.id === "ask:N3.4-a")'
verdict() { fleet unblock list --json 2>/dev/null | js "(i => i ? i.class + ' | ' + i.policy : 'no item')(b.items.find(i => i.id === '$1'))"; }

# --- A. asks under decisionPolicy recommended --------------------------------------------
fixture a || exit 1
set_config '{ "decisionPolicy": "recommended" }'
set_class lane-test
assert_eq 'lane-test | apply' "$(verdict ask:N3.4-a)" "A: Class: lane-test with a recommended option lists policy: apply"
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '"lane-test"|"apply"' "$(printf '%s' "$OUT" | js "JSON.stringify($ASK.class) + '|' + JSON.stringify($ASK.policy)")" "A: --json carries class and policy"
set_class scope
assert_eq 'scope | stay (class scope not allowed)' "$(verdict ask:N3.4-a)" "A: Class: scope stays: not in decisionPolicyAllow"
set_class none
assert_eq 'null | stay (no class)' "$(verdict ask:N3.4-a)" "A: no Class: stays"
set_class bogus
assert_eq 'bogus | stay (unknown class bogus)' "$(verdict ask:N3.4-a)" "A: an unknown class stays"
set_class '`lane-test`'
assert_eq 'lane-test | apply' "$(verdict ask:N3.4-a)" "A: a class in backticks is read"
cp "$FIXD/no-recommended.md" "$BLK"
assert_eq 'lane-test | stay (no recommended option)' "$(verdict ask:N3.4-a)" "A: an ask with no recommended option stays"
cp "$FIXD/manual-step.md" "$BLK"
assert_eq 'lane-test | stay (step manual)' "$(verdict ask:N3.4-a)" "A: a recommended option with a manual step stays"

# --- B. the other sources ------------------------------------------------------------------
assert_eq 'budget | stay (class budget not allowed)' "$(verdict alarm:escalation-cap#5)" "B: escalation-cap is budget and stays under the default allow list"
assert_eq 'scope | stay (class scope not allowed)' "$(verdict held:6)" "B: a held package is scope"
node -e "const f='$FX/state/state.json'; const fs=require('fs'); const s=JSON.parse(fs.readFileSync(f,'utf8')); s.latched={ at: '2026-12-18T08:00:00.000Z', reason: 'test latch' }; fs.writeFileSync(f, JSON.stringify(s))"
assert_eq 'resume | apply' "$(verdict latched)" "B: the latch is resume, and applies under the default allow list"
set_config '{ "decisionPolicyAllow": ["budget"] }'
assert_eq 'budget | stay (step manual)' "$(verdict alarm:escalation-cap#5)" "B: escalation-cap allowed still stays: its recommended re-cut is a manual step"
assert_eq 'resume | stay (class resume not allowed)' "$(verdict latched)" "B: the allow list is read from the config"

# --- C. decisionPolicy unset ---------------------------------------------------------------
fixture c || exit 1
set_class lane-test
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '["stay (policy manual)"]' "$(printf '%s' "$OUT" | js '[...new Set(b.items.map(i => i.policy))]')" "C: with decisionPolicy unset every item lists stay (policy manual)"
assert_eq '3' "$(printf '%s' "$OUT" | js 'String(b.items.length)')" "C: the items themselves are unchanged"

# --- D. policyVerdict ---------------------------------------------------------------------
pv() { node -e "
  const { policyVerdict } = require('$UNBLOCK');
  const cfg = { decisionPolicy: 'recommended', decisionPolicyAllow: ['lane-test', 'resume'], decisionPolicyMaxPerPackage: 3 };
  const item = { id: 'ask:X1-a', package: 'X1', class: 'lane-test', optionsParsed: true, recommended: 'a', options: [{ key: 'a', label: 'a', steps: $1 }] };
  const extra = $2;
  console.log(policyVerdict({ ...cfg, ...(extra.cfg || {}) }, { ...item, ...(extra.item || {}) }, extra.counts || {}));"; }
assert_eq 'apply' "$(pv "[{ kind: 'record' }, { kind: 'unpark' }, { kind: 'rework' }, { kind: 'label' }, { kind: 'resume' }]" '{}')" "D: every whitelisted step kind applies"
assert_eq 'stay (step config)' "$(pv "[{ kind: 'record' }, { kind: 'config' }]" '{}')" "D: a config step stays"
assert_eq 'stay (step later)' "$(pv "[{ kind: 'record' }, { kind: 'later' }]" '{}')" "D: a step kind outside the whitelist stays"
assert_eq 'stay (recommended option is a hold)' "$(node -e "
  const { policyVerdict } = require('$UNBLOCK');
  console.log(policyVerdict({ decisionPolicy: 'recommended', decisionPolicyAllow: ['lane-test'], decisionPolicyMaxPerPackage: 3 },
    { id: 'x', package: 'X1', class: 'lane-test', optionsParsed: true, recommended: 'a', options: [{ key: 'a', label: 'wait', hold: true, steps: [{ kind: 'record' }] }] }, {}));")" "D: a recommended hold stays"
assert_eq 'stay (options not parsed)' "$(pv "[{ kind: 'record' }]" "{ item: { optionsParsed: false } }")" "D: optionsParsed false stays"
assert_eq 'apply' "$(pv "[{ kind: 'record' }]" "{ counts: { X1: 2 } }")" "D: two prior policy decisions: under the cap of 3"
assert_eq 'stay (cap 3 reached for X1)' "$(pv "[{ kind: 'record' }]" "{ counts: { X1: 3 } }")" "D: three prior policy decisions: the cap"
assert_eq 'stay (policy manual)' "$(pv "[{ kind: 'record' }]" "{ cfg: { decisionPolicy: 'manual' } }")" "D: policy manual stays"

# --- E. validation -------------------------------------------------------------------------
cat > "$TMP/base.json" <<JSON
{ "repo": "acme/host", "epic": 1, "targets": [{ "repo": "acme/api", "localPath": "$TMP" }], "workers": { "a": { "mode": "local" } } }
JSON
# load <fleet extra json> [user json]: the config error, or the three values.
load() {
  node -e "const fs=require('fs'); fs.writeFileSync('$TMP/f.json', JSON.stringify({ ...JSON.parse(fs.readFileSync('$TMP/base.json','utf8')), ...$1 }))"
  local user=/dev/null/none
  if [ -n "${2:-}" ]; then printf '%s' "$2" > "$TMP/user.json"; user="$TMP/user.json"; fi
  FLEET_USER_CONFIG="$user" node -e "try { const c = $CFG.loadConfig('$TMP/f.json'); console.log([c.decisionPolicy, c.decisionPolicyAllow.join(','), c.decisionPolicyMaxPerPackage].join(' ')); } catch (e) { console.log('ERR ' + e.message); }"
}
assert_eq 'manual resume,redispatch,ci-rerun,lane-test,baseline 3' "$(load '{}')" "E: the defaults"
assert_eq 'recommended lane-test 5' "$(load '{ "decisionPolicy": "recommended", "decisionPolicyAllow": ["lane-test"], "decisionPolicyMaxPerPackage": 5 }')" "E: the fleet file sets all three"
assert_contains "$(load '{ "decisionPolicy": "auto" }')" "ERR fleet config: decisionPolicy [auto] must be one of manual, recommended" "E: an unknown policy fails naming the key"
assert_contains "$(load '{ "decisionPolicyAllow": ["lane-test", "bogus"] }')" "ERR fleet config: decisionPolicyAllow[1] [bogus] is not a decision class" "E: an unknown class fails naming the key"
assert_contains "$(load '{ "decisionPolicyAllow": "lane-test" }')" "ERR fleet config: decisionPolicyAllow must be an array" "E: an allow list that is not an array fails"
assert_contains "$(load '{ "decisionPolicyMaxPerPackage": 0 }')" "ERR fleet config: decisionPolicyMaxPerPackage [0] must be a positive integer" "E: a cap of 0 fails"
assert_eq 'recommended lane-test,scope 2' "$(load '{}' '{ "decisionPolicy": "recommended", "decisionPolicyAllow": ["lane-test", "scope"], "decisionPolicyMaxPerPackage": 2 }')" "E: the user file sets all three"
assert_contains "$(load '{}' '{ "decisionPolicy": "always" }')" "ERR fleet config: user config $TMP/user.json: decisionPolicy [always] must be one of manual, recommended" "E: an unknown policy in the user file fails naming the file and key"
assert_contains "$(load '{}' '{ "decisionPolicyAllow": ["epics"] }')" "ERR fleet config: user config $TMP/user.json: decisionPolicyAllow[0] [epics] is not a decision class" "E: an unknown class in the user file fails naming the file and key"
assert_eq 'manual lane-test 2' "$(load '{ "decisionPolicy": "manual" }' '{ "decisionPolicy": "recommended", "decisionPolicyAllow": ["lane-test"], "decisionPolicyMaxPerPackage": 2 }')" "E: the fleet file wins over the user file"

# --- F. text output: unblock list and doctor ------------------------------------------------
fixture f || exit 1
set_config '{ "decisionPolicy": "recommended" }'
set_class lane-test
TEXT=$(fleet unblock list 2>/dev/null)
assert_contains "$TEXT" "class lane-test · policy: apply" "F: unblock list shows the ask's class and policy: apply"
assert_contains "$TEXT" "class budget · policy: stay (class budget not allowed)" "F: unblock list shows a stay with its reason"
DOC=$(CLAUDE_BIN=true fleet doctor 2>/dev/null)
assert_contains "$DOC" "decision policy: recommended; classes resume, redispatch, ci-rerun, lane-test, baseline; at most 3 per package" "F: doctor prints the policy line"
DOCJ=$(CLAUDE_BIN=true fleet doctor --json 2>/dev/null)
assert_eq 'recommended; classes resume, redispatch, ci-rerun, lane-test, baseline; at most 3 per package' "$(printf '%s' "$DOCJ" | js "b.checks.find(c => c.label === 'decision policy').detail")" "F: doctor --json carries the policy check"

finish
