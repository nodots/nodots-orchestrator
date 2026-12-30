#!/usr/bin/env bash
# Each answer is journaled (J0.8, #553): `fleet unblock apply --apply` and the
# cycle's two policy stages append the answer, then whether its plan applied,
# to <stateDir>/events.jsonl. Read back through src/journal.js.
#
# The fixture fleets are the ones the unblock, decision-policy and
# refused-commands suites use (tests/fixtures/{ui-unblock,decision-policy,
# refused-commands}/setup.sh), with the gh stub and a bare git remote.
#
# What is proved:
#   A. a person's answer: `answered` then `applied`, keyed by the item id, with
#      issue, package, "coordinator <login>", the option key, its label and the
#      note; a note over 2000 characters is clipped to 2000 in the journal, and
#      the record comment still carries all of it.
#   B. a plan whose second step fails: `answered` then `failed`, the detail
#      naming the step and its error.
#   C. a hold option (Keep parked): `acknowledged`, no `answered`.
#   D. decisionPolicy recommended: each decision the cycle applies is
#      `answered` by "policy recommended" with the cycle's id, then `applied`;
#      a decision whose record step fails is `failed`.
#   E. an approved refused command: `answered` by "fleet", then `applied`.
#   F. negatives: a dry-run apply and a dry-run cycle leave events.jsonl as it
#      was (and make none); a refused apply (usage, unknown item, held lock)
#      writes nothing; with events.jsonl a directory the apply still exits 0,
#      runs every step and reports journalError, and the cycle decides as it
#      would have and reports journalError.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"
STUBS="$FLEET_DIR/tests/stubs"
BOOT_ID=$(node -e "console.log(require('$SRC/store.js').bootId())")

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
unset FLEET_CONFIG FLEET_ONLY_ISSUE DP_FAIL_COMMENT FLEET_UI_FLEET_BIN
export FLEET_STUB_LOGIN=coordinator
unset CLAUDECODE

# fixture <setup dir> <name> -- a fresh fixture fleet in $TMP/<name>; sets FX, ST and the stub env.
fixture() {
  FX="$TMP/$2"; ST="$FX/state"
  bash "$FLEET_DIR/tests/fixtures/$1/setup.sh" "$FX" > /dev/null || { _fail "setup.sh $1 $2" "exited $?"; return 1; }
  mkdir -p "$FX/claude-log"
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  export CLAUDE_STUB_LOG="$FX/claude-log" CLAUDE_STUB_TARGET="acme/api" CLAUDE_CONFIG_FILE="$FX/claude.json"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
set_config() { node -e "const f='$FX/fleet.config.json'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), ...$1 }, null, 2))"; }
# answers [key]: the answer events (not raised, not cleared) as "type key" joined
# by commas, oldest first; with a key, that key's only.
answers() {
  node -e '
    const j = require(process.argv[1] + "/journal");
    const r = j.read(process.argv[2]);
    const mine = r.events.filter(e => !["raised", "cleared"].includes(e.type) && (!process.argv[3] || e.key === process.argv[3]));
    console.log(mine.map(e => `${e.type} ${e.key}`).join(",") + (r.skipped ? ` skipped=${r.skipped}` : ""));
  ' "$SRC" "$ST" "${1:-}"
}
# ev <type> <key> <js expr over e>: a field of the first event of that type and key.
ev() {
  node -e '
    const e = require(process.argv[1] + "/journal").read(process.argv[2]).events.find(x => x.type === process.argv[3] && x.key === process.argv[4]);
    let v; try { v = eval(process.argv[5]); } catch (err) { v = "js error: " + err.message; }
    console.log(typeof v === "string" ? v : JSON.stringify(v));
  ' "$SRC" "$ST" "$1" "$2" "$3"
}
comments() { node -e "const c = require('$FX/gh/comments.json')['$1'] || []; console.log(JSON.stringify(c.map(x => x.body)))"; }
wait_exit() { wait_for_file "$ST/logs/$1.exit" 30 || _fail "worker $1 exits" "no exit file"; }
BRANCH=feat/n3-4-queues-admin-names
ASK=ask:N3.4-a
LABEL_B='split N3.4 now into N3.4a — the six independent locations, launchable today — and N3.4b — exceptions assignment and rti.conditions scope, after #871 and N3.0 merge'

# --- F (first half). a dry run, and a refused apply, write nothing ------------------------
fixture ui-unblock a || exit 1
OUT=$(fleet unblock apply --item $ASK --option b --note "a preview" 2>/dev/null); RC=$?
assert_eq 0 "$RC" "F: the dry-run apply exits 0"
[ -e "$ST/events.jsonl" ] && _fail "F: a dry-run apply makes no events.jsonl" || _pass "F: a dry-run apply makes no events.jsonl"
assert_eq 'false' "$(printf '%s' "$OUT" | js "'journalError' in b")" "F: a dry-run report has no journalError"
fleet unblock apply --item $ASK --option z --apply > /dev/null 2>&1; assert_eq 64 "$?" "F: an option the item does not have: 64"
fleet unblock apply --item held:99 --option ready --apply > /dev/null 2>&1; assert_eq 1 "$?" "F: an unknown item: 1"
printf '{"pid":%s,"host":"%s","bootId":"%s","startedAt":"%s"}' "$$" "$(hostname)" "$BOOT_ID" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$ST/cycle.lock"
fleet unblock apply --item $ASK --option b --apply > /dev/null 2>&1; assert_eq 79 "$?" "F: another cycle holds the lock: 79"
rm -f "$ST/cycle.lock"
[ -e "$ST/events.jsonl" ] && _fail "F: a refused apply (usage, no item, the lock) writes no event" || _pass "F: a refused apply (usage, no item, the lock) writes no event"

# --- A. a person's answer: answered, then applied -------------------------------------------
OUT=$(fleet unblock apply --item $ASK --option b --note "six of eight need neither dependency" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "A: apply --apply exits 0"
assert_eq '["record:true","unpark:true","rework:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "A: every step ran"
assert_eq "answered $ASK,applied $ASK" "$(answers)" "A: the apply appends answered, then applied"
assert_eq "4|N3.4|coordinator coordinator|b|$LABEL_B|six of eight need neither dependency" \
  "$(ev answered $ASK '[e.issue, e.package, e.by, e.option, e.label, e.note].join("|")')" "A: answered carries issue, package, the login, the option key, its label and the note"
assert_eq "4|N3.4|coordinator coordinator|b" "$(ev applied $ASK '[e.issue, e.package, e.by, e.option].join("|")')" "A: applied carries the same item, login and option"
assert_eq 'false|false' "$(ev applied $ASK '("detail" in e) + "|" + ("cycleId" in e)')" "A: applied by hand has no detail and no cycleId"
assert_eq 'false' "$(printf '%s' "$OUT" | js "'journalError' in b")" "A: a report whose journal writes succeed has no journalError"

# A note over 2000 characters: clipped in the journal, whole in the record.
LONG=$(node -e 'console.log("n".repeat(2500))')
OUT=$(fleet unblock apply --item held:6 --option hold --note "$LONG" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "A: an apply with a 2500-character note exits 0"
assert_eq "acknowledged held:6,applied held:6" "$(answers held:6)" "A: (the held package's hold is acknowledged)"
assert_eq '2000' "$(ev acknowledged held:6 'e.note.length')" "A: the note is clipped to 2000 characters in the journal"
assert_eq 'true' "$(comments 'acme/host#1' | js 'b.some(x => x.includes("n".repeat(2500)))')" "A: the epic's record comment carries the whole note"
assert_eq 'false' "$(printf '%s' "$OUT" | js "'journalError' in b")" "A: and the clipped note is written without a journalError"

# --- B. a plan whose second step fails: answered, then failed ---------------------------------
fixture ui-unblock b || exit 1
printf '#!/bin/sh\necho "pre-receive: pushes are refused here" >&2\nexit 1\n' > "$FX/remote.git/hooks/pre-receive"
chmod 755 "$FX/remote.git/hooks/pre-receive"
OUT=$(fleet unblock apply --item $ASK --option c --note "try the third" --apply 2>/dev/null); RC=$?
assert_eq 1 "$RC" "B: a rejected push: exit 1"
assert_eq '["record:true","unpark:false"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "B: record ran, unpark failed"
assert_eq "answered $ASK,failed $ASK" "$(answers)" "B: the apply appends answered, then failed"
assert_contains "$(ev failed $ASK e.detail)" "step 2 (unpark)" "B: failed names the step"
assert_contains "$(ev failed $ASK e.detail)" "pushes are refused here" "B: and its error"
assert_eq "coordinator coordinator|c|try the third" "$(ev answered $ASK '[e.by, e.option, e.note].join("|")')" "B: answered carries the login, option and note"

# --- C. a hold option: acknowledged, no answered ------------------------------------------------
fixture ui-unblock c || exit 1
OUT=$(fleet unblock apply --item $ASK --option keep --note "not this week" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "C: Keep parked exits 0"
assert_eq "acknowledged $ASK,applied $ASK" "$(answers)" "C: a hold appends acknowledged, then applied, and no answered"
assert_eq "4|N3.4|coordinator coordinator|keep|Keep parked|not this week" "$(ev acknowledged $ASK '[e.issue, e.package, e.by, e.option, e.label, e.note].join("|")')" "C: acknowledged carries the login, option, label and note"
# An answer with no note has no note field; an item with no issue has none.
node -e "
const fs = require('fs');
const s = JSON.parse(fs.readFileSync('$ST/state.json', 'utf8'));
s.latched = { at: '2026-12-18T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' };
fs.writeFileSync('$ST/state.json', JSON.stringify(s));
"
OUT=$(fleet unblock apply --item latched --option stay --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "C: Stay latched exits 0"
assert_eq "acknowledged latched,applied latched" "$(answers latched)" "C: Stay latched is acknowledged"
assert_eq 'false|false|false|stay|Stay latched' "$(ev acknowledged latched '[("note" in e), ("issue" in e), ("package" in e), e.option, e.label].join("|")')" "C: no note, no issue and no package are written when there is none"
OUT=$(fleet unblock apply --item latched --option resume --note "work can move" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "C: Resume exits 0"
assert_eq "acknowledged latched,applied latched,answered latched,applied latched" "$(answers latched)" "C: Resume, no hold, is answered"

# --- F (second half). events.jsonl is a directory: the apply goes on ----------------------------
fixture ui-unblock f || exit 1
mkdir -p "$ST/events.jsonl"
OUT=$(fleet unblock apply --item $ASK --option b --note "go" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "F: with events.jsonl a directory the apply still exits 0"
assert_eq '["record:true","unpark:true","rework:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "F: and every step ran"
assert_contains "$(printf '%s' "$OUT" | js 'b.journalError')" "EISDIR" "F: its report carries journalError with the message"
[ -d "$ST/events.jsonl" ] && _pass "F: the directory is left as it was" || _fail "F: the directory is left as it was"
# A failed plan with a journal that cannot be written exits as it would have.
fixture ui-unblock f2 || exit 1
mkdir -p "$ST/events.jsonl"
printf '#!/bin/sh\nexit 1\n' > "$FX/remote.git/hooks/pre-receive"; chmod 755 "$FX/remote.git/hooks/pre-receive"
OUT=$(fleet unblock apply --item $ASK --option c --apply 2>/dev/null); RC=$?
assert_eq 1 "$RC" "F: a failed plan with events.jsonl a directory exits 1, as it would have"
assert_eq 'unpark|true' "$(printf '%s' "$OUT" | js 'b.failed.step + "|" + /EISDIR/.test(b.journalError)')" "F: and reports the failed step and journalError"

# --- D. the decide stage: by "policy recommended" -----------------------------------------------
fixture decision-policy d || exit 1
export CLAUDE_BIN="$STUBS/claude.sh"
set_config '{ "decisionPolicy": "recommended" }'
OUT=$(fleet cycle --json 2>/dev/null)
assert_eq '["ask:P1.1-a","ask:P1.2-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "F: the dry-run cycle lists the would-be decisions"
[ -e "$ST/events.jsonl" ] && _fail "F: a dry-run cycle makes no events.jsonl" || _pass "F: a dry-run cycle makes no events.jsonl"
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "D: the cycle exits 0"
assert_eq '["ask:P1.1-a","ask:P1.2-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "D: the cycle decides both asks"
assert_eq "answered ask:P1.1-a,applied ask:P1.1-a,answered ask:P1.2-a,applied ask:P1.2-a" "$(answers)" "D: each decision is answered, then applied"
assert_eq "4|P1.1|policy recommended|b|run the browser runner|$(printf '%s' "$OUT" | js 'b.cycleId')" "$(ev answered ask:P1.1-a '[e.issue, e.package, e.by, e.option, e.label, e.cycleId].join("|")')" "D: answered is by policy recommended, with the option, its label and the cycle's id"
assert_eq "policy recommended|$(printf '%s' "$OUT" | js 'b.cycleId')" "$(ev applied ask:P1.1-a '[e.by, e.cycleId].join("|")')" "D: applied is by policy recommended, with the cycle's id"
assert_eq 'false' "$(ev answered ask:P1.1-a '"note" in e')" "D: a policy decision has no note"
assert_eq 'false' "$(printf '%s' "$OUT" | js "'journalError' in b")" "D: a cycle whose journal writes succeed has no journalError"
# A dry run after it leaves the file as it is.
cp "$ST/events.jsonl" "$TMP/events.before"
fleet cycle --json > /dev/null 2>&1
cmp -s "$ST/events.jsonl" "$TMP/events.before" && _pass "F: a dry-run cycle leaves events.jsonl unchanged" || _fail "F: a dry-run cycle leaves events.jsonl unchanged"
fleet unblock apply --item held:6 --option hold > /dev/null 2>&1
cmp -s "$ST/events.jsonl" "$TMP/events.before" && _pass "F: a dry-run apply leaves events.jsonl unchanged" || _fail "F: a dry-run apply leaves events.jsonl unchanged"

# A decision whose record step fails is failed; the next is applied.
fixture decision-policy d2 || exit 1
set_config '{ "decisionPolicy": "recommended" }'
OUT=$(DP_FAIL_COMMENT='P1.1-a decided' fleet cycle --apply --json 2>/dev/null)
assert_eq "answered ask:P1.1-a,failed ask:P1.1-a,answered ask:P1.2-a,applied ask:P1.2-a" "$(answers)" "D: a decision whose step fails is answered, then failed; the next is applied"
assert_contains "$(ev failed ask:P1.1-a e.detail)" "step 1 (record)" "D: failed names the step"
assert_eq "policy recommended" "$(ev failed ask:P1.1-a e.by)" "D: failed is by policy recommended"

# events.jsonl a directory: the cycle decides as it would have, with journalError.
fixture decision-policy d3 || exit 1
set_config '{ "decisionPolicy": "recommended" }'
mkdir -p "$ST/events.jsonl"
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "F: with events.jsonl a directory the cycle exits 0"
assert_eq '["ask:P1.1-a","ask:P1.2-a"]' "$(printf '%s' "$OUT" | js 'b.decided.map(d => d.id)')" "F: and decides both asks"
assert_eq '["P1.1","P1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id).sort()')" "F: and dispatches both packages"
assert_contains "$(printf '%s' "$OUT" | js 'b.journalError')" "EISDIR" "F: the cycle's report carries journalError"

# --- E. the refusal stage: by "fleet" --------------------------------------------------------------
fixture refused-commands e || exit 1
export CLAUDE_BIN="$FX/bin/claude"
export CLAUDE_STUB_MODE_P1_1=blocker CLAUDE_STUB_DENY_P1_1='gh pr list --json x'
export CLAUDE_STUB_MODE_P1_2=blocker CLAUDE_STUB_DENY_P1_2='docker compose up'
export CLAUDE_STUB_MODE_P1_3=silent
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq "" "$(answers)" "E: a cycle with no approved refusal journals no answer"
wait_exit 4-1; wait_exit 5-1
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "E: the reaping cycle exits 0"
assert_eq '["P1.1 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "E: P1.1 is re-dispatched on the approved rule"
assert_eq "answered refused:P1.1,applied refused:P1.1" "$(answers)" "E: the approved refused command is answered, then applied; P1.2's is not"
assert_eq "4|P1.1|fleet|redispatch|refused commands approved: Bash(gh pr list *)|$(printf '%s' "$OUT" | js 'b.cycleId')" "$(ev answered refused:P1.1 '[e.issue, e.package, e.by, e.option, e.label, e.cycleId].join("|")')" "E: answered is by fleet, with the option, the approved rule and the cycle's id"
assert_eq "fleet" "$(ev applied refused:P1.1 e.by)" "E: applied is by fleet"
wait_exit 4-2
# The package rule a person allows is their answer.
OUT=$(fleet unblock apply --item refused:P1.2 --option package --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "E: allow for this package exits 0"
assert_eq "answered refused:P1.2,applied refused:P1.2" "$(answers refused:P1.2)" "E: a person's answer to a refusal is answered, then applied"
assert_eq "coordinator coordinator|package" "$(ev answered refused:P1.2 '[e.by, e.option].join("|")')" "E: by the coordinator, with the option"

finish
