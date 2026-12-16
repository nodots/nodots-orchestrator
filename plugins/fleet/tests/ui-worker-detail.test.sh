#!/usr/bin/env bash
# Fixture test for GET /api/fleets/:id/workers/:worker (U1.3): src/ui/routes/worker-detail.js
# on the fixture fleet of fixtures/ui/. A worker's session, its log tail and its
# worktree's state, every path taken from state.json, never from the request.
# B0.10: its activity (the session transcript's last events, under a fixture
# CLAUDE_CONFIG_DIR), its running processes and its worktree's diff stat.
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

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
ROOT="$FX/fleet"
CFG="$ROOT/fleet.config.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
WT="$ROOT/worktrees/api-p1-2"
LOG="$ROOT/state/logs/12-1.log"
# The transcripts (B0.10): a copy of fixtures/ui/claude, so a test may change it.
export CLAUDE_CONFIG_DIR="$TMP/claude"
cp -R "$FIX/claude" "$CLAUDE_CONFIG_DIR"
TRANSCRIPT=$(ls "$CLAUDE_CONFIG_DIR"/projects/*/00000000-0000-4000-8000-000000000012.jsonl)

FLEET_UI_DIST="$TMP/no-dist" node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
W=/api/fleets/fleet/workers

# --- a local worker with a running session ------------------------------------------------
A=$(get "$W/a")
assert_eq "200" "$(code "$W/a")" "worker a: 200"
assert_eq "a local 120" "$(printf '%s' "$A" | js '[b.worker, b.mode, b.sessionTimeoutMinutes].join(" ")')" "worker a: its id, mode and the fleet's sessionTimeoutMinutes"
assert_eq "12 P1.2 running 1 true" "$(printf '%s' "$A" | js '[b.session.issue, b.session.id, b.session.status, b.session.attempt, b.session.alive].join(" ")')" \
  "worker a: the session is its running one (P1.2), not its closed one (P1.10), and it is alive"
assert_eq "$LOG" "$(printf '%s' "$A" | js 'b.log.path')" "the log path is the session's logPath"
assert_eq "$(cat "$LOG")" "$(printf '%s' "$A" | js 'b.log.lines.join("\n")')" "a log of fewer than 200 lines is returned whole"
assert_eq "$WT feat/p1-2" "$(printf '%s' "$A" | js '[b.worktree.path, b.worktree.branch].join(" ")')" "the worktree is the session's, on its branch"
assert_eq "[]" "$(printf '%s' "$A" | js 'b.worktree.status')" "a clean worktree: no git status lines"
assert_eq "$(git -C "$WT" rev-parse HEAD) fixture: acme/api" "$(printf '%s' "$A" | js 'b.worktree.lastCommit.sha + " " + b.worktree.lastCommit.subject')" "the worktree's last commit: sha and subject"

# The tail is the last 200 lines, in order.
for i in $(seq 1 250); do printf 'line %d\n' "$i"; done >> "$LOG"
printf 'untracked\n' > "$WT/new.txt"
printf 'x\n' > "$WT/tracked.txt"; git -C "$WT" add tracked.txt
A=$(get "$W/a")
assert_eq "200 line 51 line 250" "$(printf '%s' "$A" | js '[b.log.lines.length, b.log.lines[0], b.log.lines[199]].join(" ")')" "a long log: the last 200 lines"
assert_eq "true" "$(printf '%s' "$A" | js 'b.log.truncated')" "a long log is marked truncated"
# Over several 64 KB chunks: 400 lines of about 1 KB each, the first piece read a partial line.
node -e "const p = 'x'.repeat(1000); for (let i = 1; i <= 400; i++) console.log('long ' + i + ' ' + p)" > "$LOG"
A=$(get "$W/a")
assert_eq "200 long 201 long 400 true" "$(printf '%s' "$A" | js '[b.log.lines.length, b.log.lines[0].split(" ").slice(0, 2).join(" "), b.log.lines[199].split(" ").slice(0, 2).join(" "), b.log.truncated].join(" ")')" \
  "a log over several chunks: the last 200 whole lines"
assert_eq "true" "$(printf '%s' "$A" | js 'b.log.lines.every(l => l.length === l.split(" ")[0].length + 1 + l.split(" ")[1].length + 1 + 1000)')" "no line is a partial one"
# A log of a few very long lines: the read stops at 1 MB.
node -e "for (let i = 0; i < 3; i++) console.log('y'.repeat(2 * 1024 * 1024))" > "$LOG"
SIZE=$(get "$W/a" | wc -c | tr -d ' ')
assert_eq "true" "$([ "$SIZE" -lt 1200000 ] && echo true || echo "false ($SIZE bytes)")" "a log of 6 MB in three lines: the response stays under 1.2 MB"
assert_eq "true" "$(get "$W/a" | js 'b.log.truncated')" "and it is marked truncated"
printf 'last\n' > "$LOG"
assert_eq '["last"]' "$(get "$W/a" | js 'b.log.lines')" "a one-line log: its line"
: > "$LOG"
assert_eq '[] false' "$(get "$W/a" | js 'JSON.stringify(b.log.lines) + " " + b.log.truncated')" "an empty log: no lines, not truncated"
assert_eq '["A  tracked.txt","?? new.txt"]' "$(printf '%s' "$A" | js 'b.worktree.status')" "git status --porcelain of the worktree, one entry per line"

# --- a local worker whose newest session is closed -------------------------------------------
B=$(get "$W/b")
assert_eq "13 closed 2 false" "$(printf '%s' "$B" | js '[b.session.issue, b.session.status, b.session.attempt, b.session.alive].join(" ")')" "worker b: its closed session, attempt 2"
assert_eq "$ROOT/state/logs/13-2.log false" "$(printf '%s' "$B" | js 'b.log.path + " " + b.log.exists')" "a log file that is absent is reported absent, at the state's path"
assert_eq "null" "$(printf '%s' "$B" | js 'JSON.stringify(b.log.lines)')" "an absent log has no lines, never another file's"
assert_eq "$ROOT/worktrees/web-p1-3 false" "$(printf '%s' "$B" | js 'b.worktree.path + " " + b.worktree.exists')" "a worktree that is absent is reported absent"

# --- an external worker: no session data ------------------------------------------------------
J=$(get "$W/jack")
assert_eq "jack external null null null" "$(printf '%s' "$J" | js '[b.worker, b.mode, JSON.stringify(b.session), JSON.stringify(b.log), JSON.stringify(b.worktree)].join(" ")')" \
  "external worker jack: no session, log or worktree"

# --- 404: a worker or path not in state ---------------------------------------------------------
assert_eq "404" "$(code "$W/nope")" "a worker id not in the config: 404"
assert_contains "$(get "$W/nope" | js 'b.error')" 'no worker "nope"' "the 404 names the worker"
assert_eq "404" "$(code "$W/constructor")" "an Object.prototype name is not a worker: 404"
assert_eq "404" "$(code "$W/__proto__")" "__proto__ is not a worker: 404"
assert_eq "404" "$(code "$W/..%2Fstate%2Fstate.json")" "an encoded path is not a worker: 404"
assert_eq "404" "$(code "$W/$(node -e "console.log(encodeURIComponent('$LOG'))")")" "a log path given as the worker: 404"
assert_eq "404" "$(code "/api/fleets/nope/workers/a")" "an unknown fleet: 404"
assert_eq "404" "$(code "$W/a/logs")" "an extra segment: 404"
assert_eq "$LOG" "$(get "$W/a?logPath=/etc/passwd&worktree=/" | js 'b.log.path')" "a path in the query is ignored: the log is the state's"
assert_eq "$WT" "$(get "$W/a?logPath=/etc/passwd&worktree=/" | js 'b.worktree.path')" "a path in the query is ignored: the worktree is the state's"

# --- activity: the session transcript's last events (B0.10) ------------------------------------
A=$(get "$W/a")
assert_eq "$TRANSCRIPT true false 1" "$(printf '%s' "$A" | js '[b.activity.path, b.activity.exists, b.activity.truncated, b.activity.skipped].join(" ")')" \
  "worker a: the transcript is found by the session id, read whole, and its non-JSON line is counted in skipped"
assert_eq '[{"at":"2026-11-27T21:00:10.000Z","kind":"assistant","text":"Writing the failing test for the API layer."},{"at":"2026-11-27T21:00:20.000Z","kind":"tool_use","text":"Bash: bash scripts/test.sh"},{"at":"2026-11-27T21:01:00.000Z","kind":"tool_result","text":"FAIL  tests/api.test.sh  --- 3 checks, 1 failed","isError":true}]' \
  "$(printf '%s' "$A" | js 'b.activity.events')" "the assistant, tool_use and tool_result entries in order; the prompt, the thinking and the snapshot entry are not events"
assert_not_contains "$A" 'file-history-snapshot' "the skipped entry type is absent"
# A transcript over 1 MiB is read from its end, and holds at most 30 events.
node -e "const p = 'z'.repeat(1000); for (let i = 1; i <= 2000; i++) console.log(JSON.stringify({ type: 'assistant', timestamp: '2026-11-27T22:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'event ' + i + ' ' + p }] } }))" > "$TRANSCRIPT"
A=$(get "$W/a")
assert_eq "30 event 1971 event 2000 true 0" "$(printf '%s' "$A" | js '[b.activity.events.length, b.activity.events[0].text.split(" ").slice(0, 2).join(" "), b.activity.events[29].text.split(" ").slice(0, 2).join(" "), b.activity.truncated, b.activity.skipped].join(" ")')" \
  "a transcript of 2 MB: the last 30 events, read from its end, no partial line counted as skipped"
assert_eq "400" "$(printf '%s' "$A" | js 'b.activity.events[29].text.length')" "an assistant text is cut at 400 characters"
SIZE=$(printf '%s' "$A" | wc -c | tr -d ' ')
assert_eq "true" "$([ "$SIZE" -lt 100000 ] && echo true || echo "false ($SIZE bytes)")" "the response stays small"
# No transcript file for the session id.
rm "$TRANSCRIPT"
assert_eq "false null" "$(get "$W/a" | js '[b.activity.exists, JSON.stringify(b.activity.events)].join(" ")')" "no transcript file: activity exists false"
assert_contains "$(get "$W/a" | js 'b.activity.path')" "00000000-0000-4000-8000-000000000012.jsonl" "and its path names the session id"
# An external worker: no activity, processes or diff stat.
assert_eq "null null null" "$(get "$W/jack" | js '[JSON.stringify(b.activity), JSON.stringify(b.processes), JSON.stringify(b.worktree && b.worktree.diffStat)].join(" ")')" \
  "external worker jack: activity, processes and diffStat null"

# --- processes: the descendants of the session's pid ---------------------------------------------
# Worker a's pid is this script's ($$, given to setup.sh): a child started here is a descendant.
sleep 307 &
SLEEPER=$!
PIDS+=("$SLEEPER")
A=$(get "$W/a")
assert_eq "$SLEEPER $$ sleep 307" "$(printf '%s' "$A" | js '(r => r ? [r.pid, r.ppid, r.args].join(" ") : "no row: " + JSON.stringify(b.processes))((b.processes || []).find(p => p.args === "sleep 307"))')" \
  "a live session lists a child started by the test, with its parent and args"
assert_eq "true" "$(printf '%s' "$A" | js 'b.processes.every(p => typeof p.elapsed === "string" && p.elapsed.length > 0 && p.args.length <= 200) && b.processes.length <= 50')" \
  "each row has an elapsed time; args are at most 200 characters; at most 50 rows"
assert_eq "false" "$(printf '%s' "$A" | js 'b.processes.some(p => p.pid === '"$$"')')" "the session's own process is not in the list, only its descendants"
assert_eq "null" "$(get "$W/b" | js 'JSON.stringify(b.processes)')" "worker b's closed session: processes null"

# --- diffStat: git diff --stat HEAD in the worktree ---------------------------------------------
printf 'one\ntwo\n' > "$WT/tracked.txt"
git -C "$WT" add tracked.txt
assert_eq " tracked.txt | 2 ++| 1 file changed, 2 insertions(+)" "$(get "$W/a" | js 'b.worktree.diffStat.join("|")')" "the worktree's diff stat against HEAD, one entry per line"

# --- the route needs the token -----------------------------------------------------------------
assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE$W/a")" "without the token: 401"

# --- read-only: no tracker call, state.json unchanged ------------------------------------------
BEFORE=$(cat "$ROOT/state/state.json")
: > "$GH_STUB_ROOT/calls.log"
get "$W/a" > /dev/null; get "$W/b" > /dev/null; get "$W/jack" > /dev/null
assert_empty "$(cat "$GH_STUB_ROOT/calls.log")" "no tracker call"
assert_eq "$BEFORE" "$(cat "$ROOT/state/state.json")" "state.json is unchanged"

# --- a running session whose pid is not alive: processes null ------------------------------------
sh -c 'exit 0' & DEAD=$!; wait "$DEAD"
node -e "const fs = require('fs'); const f = process.argv[1]; const s = JSON.parse(fs.readFileSync(f, 'utf8')); s.sessions[12].pid = Number(process.argv[2]); fs.writeFileSync(f, JSON.stringify(s))" "$ROOT/state/state.json" "$DEAD"
assert_eq "false null" "$(get "$W/a" | js '[b.session.alive, JSON.stringify(b.processes)].join(" ")')" "a running session whose pid is gone: not alive, processes null"
printf '%s' "$BEFORE" > "$ROOT/state/state.json"

finish
