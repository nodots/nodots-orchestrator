#!/usr/bin/env bash
# The decision reaches the worker (J0.9, #554): a re-dispatch's reason names
# what was decided since the previous attempt, read from the journal
# (<stateDir>/events.jsonl, src/journal.js). The launch prompt prints the
# reason ("The previous attempt ended with: <reason>."), and state.dispatches
# records it.
#
# Driven end to end: `fleet unblock apply --apply` journals each answer, then
# `fleet cycle --apply` relaunches the worker, with workerTerminal "detached"
# and the claude stub, which records its argv. The fixture fleet is
# tests/fixtures/decision-prompt/setup.sh; it seeds its own BLOCKER.md files.
#
# What is proved:
#   A. a parked package, its ask answered with a note, then a cycle: the
#      relaunched worker's prompt holds the ask id, the option label and the
#      note, and the dispatch record holds the same reason.
#   B. the same with an open PR (the rework path): the prompt holds the REWORK
#      reason and the decision.
#   C. two answers on one package are both in the prompt, oldest first.
#   D. negatives: a hold (Keep parked), an ack of an alarm on the package, an
#      answer to a held: item and a decision from before the previous attempt
#      are not in the prompt; the attempt after it does not repeat the
#      decision, and its reason is the one it had before.
#   E. a 5000-character note is clipped to 600 characters, and the decisions'
#      text to 2400, each with an ellipsis.
#   F. a request held for two cycles (wip-cap) and then launched carries the
#      decision once, and the held request's own reason stays "unparked".
#   G. a re-dispatch with no journaled decision has the reason it had before;
#      with a journal that cannot be read the launch goes ahead with that
#      reason, and the cycle reports journalError.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"
STUBS="$FLEET_DIR/tests/stubs"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -KILL -- "-$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT
unset FLEET_CONFIG FLEET_ONLY_ISSUE FLEET_UI_FLEET_BIN CLAUDECODE
export FLEET_STUB_LOGIN=coordinator
export CLAUDE_BIN="$STUBS/claude.sh"

# fixture <name> [sleeper] -- a fresh fixture fleet in $TMP/<name>; sets FX, ST and the stub env.
fixture() {
  FX="$TMP/$1"; ST="$FX/state"
  bash "$FLEET_DIR/tests/fixtures/decision-prompt/setup.sh" "$FX" "${2:-}" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  mkdir -p "$FX/claude-log"
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  export CLAUDE_STUB_LOG="$FX/claude-log" CLAUDE_STUB_TARGET="acme/api" CLAUDE_CONFIG_FILE="$FX/claude.json"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$FX/cycle.err"); EXIT=$?; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
out() { printf '%s' "$OUT" | js "$1"; }
# st <js expr over s>: a value of the state file.
st() { node -e "const s = JSON.parse(require('fs').readFileSync('$ST/state.json', 'utf8')); let v; try { v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
set_config() { node -e "const f='$FX/fleet.config.json'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), ...$1 }, null, 2))"; }
# answer <item> <option> <note>: a person's answer, applied.
answer() { fleet unblock apply --item "$1" --option "$2" --note "$3" --apply > "$FX/apply.out" 2> "$FX/apply.err" || _fail "unblock apply $1 $2" "exited $?: $(cat "$FX/apply.err")"; }
# seed <json event>: one event appended to the journal, as fleet appends it.
seed() { node -e "require('$SRC/journal').append('$ST', JSON.parse(process.argv[1]))" "$1" || _fail "seed $1" "journal.append threw"; }
# day <key>: the date of the first answered event of that key, as the reason prints it.
day() { node -e "console.log(require('$SRC/journal').read('$ST').events.find(e => e.type === 'answered' && e.key === process.argv[1]).at.slice(0, 10))" "$1"; }
wait_exit() { wait_for_file "$ST/logs/$1.exit" 30 || _fail "worker $1 exits" "no exit file"; }
# prompt <package>.<n>: the argv of the package's n-th launch in this fixture
# fleet. The stub numbers its records by launch, so attempt 2 is launch 1 here.
prompt() { wait_for_file "$FX/claude-log/$1.argv" 30; cat "$FX/claude-log/$1.argv" 2>/dev/null; }
# count <haystack> <needle>: how many times the needle is in the haystack.
count() { node -e "console.log(process.argv[1].split(process.argv[2]).length - 1)" -- "$1" "$2"; }
by_hand_unpark() { # <worktree name> <branch>
  local wt="$FX/worktrees/$1"
  git -C "$wt" rm -q ".agentic/cells/$2/BLOCKER.md" && git -C "$wt" commit -q -m "unpark by hand" && git -C "$wt" push -q origin HEAD
}
SINCE='Decided since your last attempt:'
BY='coordinator coordinator'

# --- A to D. one fleet: three packages answered, then one cycle -----------------------------
fixture a || exit 1
# D: what is not the worker's. A hold, an alarm's ack, a held: answer, an old decision.
answer ask:D1.1-a keep "HOLD-NOTE not this week"
answer 'alarm:launch-trust#4' ack "ACK-NOTE the trust file is being fixed"
seed '{"type":"answered","key":"held:4","issue":4,"package":"D1.1","by":"coordinator coordinator","option":"ready","label":"Add agent-ready now","note":"HELD-NOTE"}'
seed '{"type":"answered","key":"ask:D1.1-z","issue":4,"package":"D1.1","by":"coordinator coordinator","option":"a","label":"OLD-LABEL","note":"OLD-NOTE","at":"2026-12-19T08:00:00.000Z"}'
assert_eq "acknowledged ask:D1.1-a,answered alarm:launch-trust#4,answered held:4,answered ask:D1.1-z" \
  "$(node -e "console.log(require('$SRC/journal').read('$ST', { issue: 4 }).events.filter(e => e.type !== 'applied').map(e => e.type + ' ' + e.key).join(','))")" \
  "D: setup: the hold is acknowledged; the ack, the held: answer and the old decision are answered"
# A: the answer.
answer ask:D1.1-a b "use the staging browser"
# B: the answer on a package with an open PR; GitHub moves the PR head to the pushed commit.
answer ask:D1.2-a a "the unit runner is enough here"
assert_eq '["record:true","unpark:true","rework:true"]' "$(js 'b.ran.map(s => s.step + ":" + s.ok)' < "$FX/apply.out")" "B: setup: the plan records, unparks and posts REWORK"
HEAD2=$(git --git-dir "$FX/remote.git" rev-parse feat/d1-2-second)
node -e "const f='$FX/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===50).headRefOid='$HEAD2';fs.writeFileSync(f,JSON.stringify(a,null,2))"
# C: two answers on one package.
answer ask:D1.3-a b "first answer"
answer ask:D1.3-b a "second answer"
D1=$(day ask:D1.1-a); D2=$(day ask:D1.2-a); D3A=$(day ask:D1.3-a); D3B=$(day ask:D1.3-b)

cycle
assert_eq 0 "$EXIT" "the cycle exits 0"
assert_eq '["D1.1 2","D1.2 2","D1.3 2"]' "$(out 'b.launched.map(l => l.id + " " + l.attempt).sort()')" "all three are re-dispatched, attempt 2"
assert_eq 'false' "$(out "'journalError' in b")" "the cycle reports no journalError"

WANT1="unparked. $SINCE ask:D1.1-a: run the browser runner — use the staging browser ($BY, $D1)"
P1=$(prompt D1.1.1)
assert_contains "$P1" "The previous attempt ended with: $WANT1." "A: the prompt holds the ask id, the option label and the note"
assert_eq "$WANT1" "$(st 's.dispatches["D1.1"][1].reason')" "A: the dispatch record holds the same reason"
assert_eq "1" "$(count "$P1" "$SINCE")" "A: the decision is in the prompt once"
assert_not_contains "$P1" "HOLD-NOTE" "D: a hold (Keep parked) is not in the prompt"
assert_not_contains "$P1" "Keep parked" "D: nor its label"
assert_not_contains "$P1" "ACK-NOTE" "D: an ack of an alarm on the package is not in the prompt"
assert_not_contains "$P1" "alarm:launch-trust" "D: nor its key"
assert_not_contains "$P1" "HELD-NOTE" "D: an answer to a held: item is not in the prompt"
assert_not_contains "$P1" "OLD-NOTE" "D: a decision from before the previous attempt is not in the prompt"
assert_not_contains "$P1" "OLD-LABEL" "D: nor its label"

P2=$(prompt D1.2.1)
assert_contains "$P2" "The previous attempt ended with: review-failed: REWORK by coordinator at " "B: the prompt holds the REWORK reason"
assert_contains "$P2" "address the review comments on PR #50. $SINCE ask:D1.2-a: run the unit runner — the unit runner is enough here ($BY, $D2)." "B: and the decision after it"
assert_contains "$(st 's.dispatches["D1.2"][1].reason')" "$SINCE ask:D1.2-a: run the unit runner" "B: the dispatch record holds the decision"
assert_not_contains "$P2" "ask:D1.1-a" "B: another package's decision is not in the prompt"

P3=$(prompt D1.3.1)
assert_contains "$P3" "unparked. $SINCE ask:D1.3-a: run the browser runner — first answer ($BY, $D3A); ask:D1.3-b: load the small fixture — second answer ($BY, $D3B)." "C: two answers are both in the prompt, oldest first"

# D: the attempt after it. The silent worker escalates; the decision is not repeated.
wait_exit 4-2; wait_exit 5-2; wait_exit 6-2
cycle
assert_eq 0 "$EXIT" "the next cycle exits 0"
assert_contains "$(out 'b.launched.map(l => l.id + " " + l.attempt)')" '"D1.1 3"' "D: D1.1 is re-dispatched, attempt 3"
P1=$(prompt D1.1.2)
assert_contains "$P1" "The previous attempt ended with: silent." "D: attempt 3 has the reason it had before"
assert_not_contains "$P1" "$SINCE" "D: the decision is not repeated"
assert_eq "silent" "$(st 's.dispatches["D1.1"][2].reason')" "D: a re-dispatch with no decision since the last attempt records the plain reason"
wait_exit 4-3

# --- E. the clips ------------------------------------------------------------------------------
fixture e || exit 1
answer ask:D1.1-a b "$(node -e 'console.log("n".repeat(5000))')"
for i in 1 2 3 4 5; do
  seed "{\"type\":\"answered\",\"key\":\"ask:D1.1-s$i\",\"issue\":4,\"package\":\"D1.1\",\"by\":\"coordinator coordinator\",\"option\":\"a\",\"label\":\"seeded $i\",\"note\":\"$(node -e 'console.log("m".repeat(600))')\"}"
done
cycle
assert_eq '["D1.1 2"]' "$(out 'b.launched.map(l => l.id + " " + l.attempt)')" "E: D1.1 is re-dispatched"
REASON=$(st 's.dispatches["D1.1"][1].reason')
N599=$(node -e 'console.log("n".repeat(599))')
assert_contains "$REASON" "unparked. $SINCE ask:D1.1-a: run the browser runner — $N599… ($BY, " "E: a 5000-character note is clipped to 600 characters, the last an ellipsis"
assert_not_contains "$REASON" "${N599}n" "E: no more of the note than that"
assert_contains "$REASON" "; ask:D1.1-s1: seeded 1 — $(node -e 'console.log("m".repeat(600))') ($BY, " "E: a 600-character note is whole"
assert_eq "2400|…" "$(node -e "const d = process.argv[1].slice(process.argv[1].indexOf('Decided since')); console.log(d.length + '|' + d.slice(-1))" "$REASON")" "E: the decisions' text is clipped to 2400 characters, the last an ellipsis"
assert_contains "$(prompt D1.1.1)" "The previous attempt ended with: $REASON." "E: the prompt holds the clipped reason"
wait_exit 4-2

# --- F. held for two cycles (wip-cap), then launched: the decision once -----------------------
fixture f sleeper || exit 1
export CLAUDE_STUB_MODE_D1_4=sleep CLAUDE_STUB_SLEEP=300
set_config '{ "wipCap": 1 }'
answer ask:D1.1-a b "held then told"
DF=$(day ask:D1.1-a)
cycle
PIDS+=("$(st 's.sessions[7].pid')")
assert_eq '["D1.4 1"]' "$(out 'b.launched.map(l => l.id + " " + l.attempt)')" "F: the queued package takes the one slot"
assert_eq 'true' "$(out 'b.alarms.some(a => a.code === "wip-cap" && a.issue === 4)')" "F: cycle 1 holds D1.1 on the cap"
assert_eq "retry|unpark|unparked|wip-cap" "$(st '(x => [x.status, x.retry.next, x.retry.reason, x.retry.why].join("|"))(s.sessions[4])')" "F: the held request keeps the reason unparked"
cycle
assert_eq '[]' "$(out 'b.launched')" "F: cycle 2 launches nothing"
assert_eq 'true' "$(out 'b.alarms.some(a => a.code === "wip-cap" && a.issue === 4)')" "F: cycle 2 holds D1.1 again"
assert_eq "retry|unparked" "$(st 's.sessions[4].status + "|" + s.sessions[4].retry.reason')" "F: and its reason is still unparked"
assert_eq "1" "$(st 's.dispatches["D1.1"].length')" "F: no dispatch is recorded while it is held"
assert_empty "$(compgen -G "$FX/claude-log/D1.1.*.argv")" "F: no worker is launched while it is held"
set_config '{ "wipCap": 2 }'
cycle
assert_eq '["D1.1 2"]' "$(out 'b.launched.map(l => l.id + " " + l.attempt)')" "F: with a slot free, D1.1 is launched"
WANTF="unparked. $SINCE ask:D1.1-a: run the browser runner — held then told ($BY, $DF)"
PF=$(prompt D1.1.1)
assert_contains "$PF" "The previous attempt ended with: $WANTF." "F: the prompt holds the decision"
assert_eq "1|1" "$(count "$PF" "$SINCE")|$(count "$PF" "held then told")" "F: once"
assert_eq "$WANTF" "$(st 's.dispatches["D1.1"][1].reason')" "F: the dispatch record holds it once"
wait_exit 4-2

# --- G. no journaled decision: the reason it had before ----------------------------------------
fixture g || exit 1
by_hand_unpark api-d1-1 feat/d1-1-first || _fail "G: setup: BLOCKER.md removed by hand" "git failed"
cycle
assert_eq '["D1.1 2"]' "$(out 'b.launched.map(l => l.id + " " + l.attempt)')" "G: a package unparked by hand is re-dispatched"
assert_eq "unparked" "$(st 's.dispatches["D1.1"][1].reason')" "G: with no journaled decision the reason is unparked"
PG=$(prompt D1.1.1)
assert_contains "$PG" "The previous attempt ended with: unparked." "G: the prompt holds the reason as before"
assert_not_contains "$PG" "$SINCE" "G: and names no decision"
wait_exit 4-2
# A journal that cannot be read: the launch goes ahead, and the cycle says so.
mkdir -p "$ST/events.jsonl.d" && rm -f "$ST/events.jsonl" && mv "$ST/events.jsonl.d" "$ST/events.jsonl"
by_hand_unpark api-d1-3 feat/d1-3-third || _fail "G: setup: D1.3's BLOCKER.md removed by hand" "git failed"
cycle
assert_contains "$(out 'b.launched.map(l => l.id + " " + l.attempt)')" '"D1.3 2"' "G: with events.jsonl a directory the package is still re-dispatched"
assert_eq "unparked" "$(st 's.dispatches["D1.3"][1].reason')" "G: with the reason it had before"
assert_contains "$(out 'b.journalError')" "EISDIR" "G: and the cycle reports journalError"
wait_for_file "$FX/claude-log/D1.3.1.argv" 30

finish
