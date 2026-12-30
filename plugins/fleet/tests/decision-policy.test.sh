#!/usr/bin/env bash
# Decision policy `recommended` (F0.7, #486): the cycle's decide stage applies
# the recommended option of each blocked item whose policy verdict is apply,
# through the plan `fleet unblock apply` runs. Every case goes through
# `fleet cycle` with the gh stub, on the fixture fleet
# tests/fixtures/decision-policy/setup.sh: P1.1 (#4) and P1.2 (#5) parked on a
# BLOCKER.md with Class: lane-test, ask <id>-a recommending (b).
#
# What is proved:
#   A. decisionPolicy unset: nothing is applied, and the cycle's output carries
#      no decision.
#   B. decisionPolicy recommended: each ask is applied once (one record comment
#      "decided (policy recommended, <date>)", BLOCKER.md removed and pushed),
#      the same cycle dispatches the package, the report, the cycle file, the
#      epic progress line and a notice carry the decision; a second cycle
#      applies nothing more.
#   C. the latch: with no undecided parked ask it is resumed and the cycle runs
#      in the same run; with one undecided ask it stays and the report names it.
#   D. the cap: a package with 3 policy decisions stays for a person; its count
#      resets once its PR merges.
#   E. a failed record step raises decision-policy-failed naming the item and
#      step, and the next item is still applied.
#   F. dry run: the would-be decisions are listed; no comment, no commit, and
#      state.json unchanged. `fleet unblock apply` by hand behaves as before.
#   G. a queued alarm that is no decision alarm (J0.6) has no class: the cycle
#      applies neither its hold nor its ack, whatever it recommends.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SETUP="$FLEET_DIR/tests/fixtures/decision-policy/setup.sh"
STUBS="$FLEET_DIR/tests/stubs"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
unset FLEET_CONFIG FLEET_ONLY_ISSUE DP_FAIL_COMMENT
export FLEET_STUB_LOGIN=coordinator
unset CLAUDECODE

B1=feat/p1-1-first
B2=feat/p1-2-second
fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  mkdir -p "$FX/claude-log"
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  export CLAUDE_BIN="$STUBS/claude.sh" CLAUDE_STUB_LOG="$FX/claude-log" CLAUDE_STUB_TARGET="acme/api" CLAUDE_CONFIG_FILE="$FX/claude.json"
  BLK1="$FX/worktrees/api-p1-1/.agentic/cells/$B1/BLOCKER.md"
  BLK2="$FX/worktrees/api-p1-2/.agentic/cells/$B2/BLOCKER.md"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
state() { node -e "const s = JSON.parse(require('fs').readFileSync('$FX/state/state.json', 'utf8')); const v = ($1); console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
set_config() { node -e "const f='$FX/fleet.config.json'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), ...$1 }, null, 2))"; }
set_state() { node -e "const f='$FX/state/state.json'; const fs=require('fs'); const s=JSON.parse(fs.readFileSync(f,'utf8')); ($1)(s); fs.writeFileSync(f, JSON.stringify(s, null, 2))"; }
# records <text>: the epic comments whose body contains <text>, counted.
records() { node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json', 'utf8'))['acme/host#1'] || []; console.log(c.filter(x => x.body.includes(process.argv[1])).length)" "$1"; }
on_branch() { git --git-dir "$FX/remote.git" cat-file -e "$1:.agentic/cells/$1/BLOCKER.md" 2>/dev/null && echo yes || echo no; }
reports() { grep -c 'fleet-cycle:' "$FX/gh/comments.json" || true; }
TODAY=$(date -u +%Y-%m-%d)

# --- A. decisionPolicy unset ------------------------------------------------------------------
fixture a || exit 1
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "A: the cycle exits 0"
assert_eq 'false' "$(printf '%s' "$OUT" | js "'decided' in b")" "A: decisionPolicy unset: the report carries no decided field"
assert_eq '0' "$(records 'decided (')" "A: no record comment"
assert_file "$BLK1" "A: P1.1's BLOCKER.md is still in the worktree"
assert_eq 'yes' "$(on_branch $B1)" "A: and on the branch"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')" "A: nothing is dispatched"
assert_eq 'parked parked' "$(state 's.sessions[4].status + " " + s.sessions[5].status')" "A: both sessions stay parked"
assert_eq 'false' "$(state "'policyDecisions' in s")" "A: no policy count is written"

# --- B. decisionPolicy recommended --------------------------------------------------------------
fixture b || exit 1
set_config '{ "decisionPolicy": "recommended", "notify": { "desktop": true } }'
NOTIFIER="$FX/bin/notifier"; printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$FX/notices.log" > "$NOTIFIER"; chmod +x "$NOTIFIER"
export FLEET_NOTIFIER_BIN="$NOTIFIER"
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "B: the cycle exits 0"
assert_eq '[{"id":"ask:P1.1-a","issue":4,"option":"b","class":"lane-test"},{"id":"ask:P1.2-a","issue":5,"option":"b","class":"lane-test"}]' \
  "$(printf '%s' "$OUT" | js 'b.decided.map(d => ({ id: d.id, issue: d.issue, option: d.option, class: d.class }))')" "B: r.decided names both asks, their option and class"
assert_eq '1' "$(records "P1.1-a decided (policy recommended, $TODAY): run the browser runner.")" "B: one record comment for P1.1-a, as policy recommended"
assert_eq '1' "$(records 'P1.2-a decided (policy recommended')" "B: one record comment for P1.2-a"
[ -f "$BLK1" ] && _fail "B: P1.1's BLOCKER.md is removed from the worktree" "still there" || _pass "B: P1.1's BLOCKER.md is removed from the worktree"
assert_eq 'no' "$(on_branch $B1)" "B: the removal is pushed"
assert_contains "$(git --git-dir "$FX/remote.git" log --format=%s $B1)" "P1.1: P1.1-a decided; BLOCKER.md removed" "B: the unpark commit names the decision"
assert_eq '["P1.1","P1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id).sort()')" "B: the same cycle dispatches both packages"
assert_eq "unparked. Decided since your last attempt: ask:P1.1-a: run the browser runner (policy recommended, $TODAY)" "$(state 's.dispatches["P1.1"][1].reason')" "B: the dispatch is an unpark, and names the policy's decision (J0.9)"
assert_eq '{"P1.1":1,"P1.2":1}' "$(state 's.policyDecisions')" "B: one policy decision counted per package"
CYC=$(ls "$FX/state/cycles/"*.json | head -1)
assert_eq '2' "$(js 'b.decided.length' < "$CYC")" "B: the cycle file carries r.decided"
REPORT=$(node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json', 'utf8'))['acme/host#1']; console.log(c.filter(x => x.body.includes('fleet-cycle:')).map(x => x.body).join('\n'))")
assert_contains "$REPORT" "**Decided by policy**" "B: the epic report has a decided section"
assert_contains "$REPORT" "- P1.1 (#4) ask:P1.1-a: b (run the browser runner) — class lane-test" "B: the report names the decision"
assert_contains "$(state 'JSON.stringify(s.epicPending || [])')$(cat "$FX/gh/bodies.json" 2>/dev/null)" "decided ask:P1.1-a=b" "B: the epic progress line names the decision"
assert_contains "$(cat "$FX/notices.log" 2>/dev/null)" "decided ask:P1.1-a" "B: a notice is sent for the decision"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.decided')" "B: the next cycle has nothing left to decide"
assert_eq '1' "$(records 'P1.1-a decided (policy recommended')" "B: still one record comment for P1.1-a"
unset FLEET_NOTIFIER_BIN

# --- C. the latch ----------------------------------------------------------------------------------
fixture c || exit 1
set_config '{ "decisionPolicy": "recommended" }'
set_state "s => { s.latched = { at: '2026-12-21T08:00:00.000Z', streak: 3, reason: 'test latch' }; s.streak = 3; }"
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "C: a latched fleet with no undecided ask: the cycle exits 0, not 78"
assert_eq '["ask:P1.1-a","ask:P1.2-a","latched"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "C: the asks first, the latch last"
assert_eq 'null' "$(state 'JSON.stringify(s.latched)')" "C: the latch is cleared"
assert_eq 'policy recommended' "$(state 's.resumes[s.resumes.length - 1].reason')" "C: the resume is recorded with reason policy recommended"
assert_eq '1' "$(records "latched decided (policy recommended, $TODAY): Resume.")" "C: one record comment for the latch"
assert_eq '["P1.1","P1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id).sort()')" "C: the resumed fleet cycles in the same run"

fixture c2 || exit 1
set_config '{ "decisionPolicy": "recommended" }'
set_state "s => { s.latched = { at: '2026-12-21T08:00:00.000Z', streak: 3, reason: 'test latch' }; s.streak = 3; }"
sed -i 's/^\*\*Class:\*\* lane-test/**Class:** scope/' "$BLK2"
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 78 "$EXIT" "C2: one undecided ask: the fleet stays latched (78)"
assert_eq '["ask:P1.1-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "C2: the eligible ask is still applied"
assert_eq '"test latch"' "$(state 'JSON.stringify(s.latched.reason)')" "C2: the latch is kept"
assert_contains "$(printf '%s' "$OUT" | js 'b.decideNotes.join("\n")')" "latched stays: ask:P1.2-a is undecided (stay (class scope not allowed))" "C2: the report names the undecided ask"
assert_contains "$(node -e "console.log(require('$FLEET_DIR/src/report.js').render(JSON.parse(process.argv[1])))" "$OUT")" "- latched stays: ask:P1.2-a is undecided" "C2: the rendered report names it"
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.launched')" "C2: nothing launches while latched"

# --- D. the cap ------------------------------------------------------------------------------------
fixture d || exit 1
set_config '{ "decisionPolicy": "recommended" }'
set_state "s => { s.policyDecisions = { 'P1.1': 3 }; }"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["ask:P1.2-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "D: the fourth policy decision on P1.1 stays for a person"
assert_eq '0' "$(records 'P1.1-a decided')" "D: no record for P1.1-a"
assert_file "$BLK1" "D: P1.1's BLOCKER.md stays"
assert_eq '{"P1.1":3,"P1.2":1}' "$(state 's.policyDecisions')" "D: the counts"
node - "$FX/gh/prs.json" "$(git --git-dir "$FX/remote.git" rev-parse $B1)" <<'JS'
const fs = require('fs'); const [f, sha] = process.argv.slice(2);
const prs = JSON.parse(fs.readFileSync(f, 'utf8'));
prs.push({ number: 40, title: '[READY]: P1.1', body: 'Closes #4', state: 'MERGED', headRefName: 'feat/p1-1-first', headRefOid: sha, isDraft: false, url: 'u', repo: 'acme/api' });
fs.writeFileSync(f, JSON.stringify(prs, null, 2));
JS
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq 'undefined' "$(state 'String(s.policyDecisions["P1.1"])')" "D: P1.1's count resets once its PR merges"
assert_eq '1' "$(state 's.policyDecisions["P1.2"]')" "D: the other package's count is kept"

# --- E. a failed record step -------------------------------------------------------------------------
fixture e || exit 1
set_config '{ "decisionPolicy": "recommended" }'
OUT=$(DP_FAIL_COMMENT='P1.1-a decided' fleet cycle --apply --json 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | js 'b.alarms.filter(a => a.code === "decision-policy-failed").map(a => a.issue + " " + a.detail).join("\n")')" "4 ask:P1.1-a: step 1 (record) failed" "E: decision-policy-failed names the item and the step"
assert_eq '["ask:P1.2-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "E: the next item is still applied"
assert_eq '1' "$(records 'P1.2-a decided (policy recommended')" "E: P1.2-a's record is posted"
assert_file "$BLK1" "E: P1.1's BLOCKER.md stays: its plan stopped at the record"
assert_contains "$(grep -n 'decision-policy-failed' "$FLEET_DIR/ui/src/alarm-codes.js")" "decision-policy-failed" "E: the UI knows the alarm code"

# --- F. dry run, and unblock apply by hand ---------------------------------------------------------------
fixture f || exit 1
set_config '{ "decisionPolicy": "recommended" }'
set_state "s => { s.latched = { at: '2026-12-21T08:00:00.000Z', streak: 3, reason: 'test latch' }; }"
BEFORE=$(cat "$FX/state/state.json")
HEAD1=$(git --git-dir "$FX/remote.git" rev-parse $B1)
OUT=$(fleet cycle --json 2>/dev/null); EXIT=$?
assert_eq '["ask:P1.1-a","ask:P1.2-a","latched"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "F: the dry run lists the would-be decisions"
assert_eq '0' "$(grep -c '^comment' "$FX/gh/writes.log" || true)" "F: no comment"
assert_eq "$HEAD1" "$(git --git-dir "$FX/remote.git" rev-parse $B1)" "F: no commit pushed"
assert_file "$BLK1" "F: the BLOCKER.md stays"
assert_eq "$BEFORE" "$(cat "$FX/state/state.json")" "F: state.json unchanged"
assert_contains "$(fleet cycle 2>/dev/null)" "**Would decide by policy**" "F: the text report lists them"

set_state "s => { s.latched = null; }"
OUT=$(fleet unblock apply --item ask:P1.1-a --option b --note "by hand" --apply 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "F: unblock apply by hand exits 0"
assert_eq '["record:true","unpark:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "F: by hand, every step ran"
assert_eq '1' "$(records "P1.1-a decided (coordinator coordinator, $TODAY): run the browser runner. by hand")" "F: by hand, the record names the coordinator and the note"
assert_eq 'false' "$(state "'policyDecisions' in s")" "F: by hand, no policy count"
set_state "s => { s.latched = { at: '2026-12-21T08:00:00.000Z', streak: 3, reason: 'test latch' }; }"
OUT=$(fleet unblock apply --item latched --option resume --note "by hand" --apply 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "F: resuming the latch by hand exits 0"
assert_eq 'null by hand' "$(state 'JSON.stringify(s.latched) + " " + s.resumes[s.resumes.length - 1].reason')" "F: by hand, the latch is cleared and the resume saved"

# --- G. a queued alarm that is no decision alarm is never applied (J0.6) ----------------------------------
fixture g || exit 1
set_config '{ "decisionPolicy": "recommended" }'
cat > "$FX/state/cycles/20260105T080000Z-0001.json" <<'JSON'
{
  "cycleId": "20260105T080000Z-0001", "at": "2026-01-05T08:00:00.000Z", "dryRun": false, "outcome": "alarm",
  "alarms": [
    { "code": "launch-ci-disabled", "detail": "acme/api has no enabled CI workflow", "issue": 4 },
    { "code": "sync-failed", "detail": "sync-cells.sh exited 1: gh: HTTP 502" }
  ]
}
JSON
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '[["alarm:launch-ci-disabled#4","hold","stay (no class)"],["alarm:sync-failed","ack","stay (no class)"]]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => i.source === "alarm").map(i => [i.id, i.recommended, i.policy]).sort()')" "G: the two alarms are items with a recommended option, and the policy stays"
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "G: the cycle exits 0"
assert_eq '["ask:P1.1-a","ask:P1.2-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "G: the cycle decides the asks and neither alarm item"
assert_eq '0 0' "$(records 'launch-ci-disabled decided') $(records 'sync-failed decided')" "G: no record comment for either alarm"
assert_not_contains "$(cat "$FX/gh/writes.log")" "-agent-ready" "G: no package was held: agent-ready is removed from none"
assert_eq '["P1.1","P1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id).sort()')" "G: P1.1, whose alarm recommends hold, is still dispatched"

finish
