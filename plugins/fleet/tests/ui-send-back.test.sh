#!/usr/bin/env bash
# The send-back of the Now view (A1.2, #595): src/ui/routes/send-back.js.
#   POST /api/fleets/:id/actions/send-back  { issue, head, note }
#   comments on the package's PR: the note, a blank line, `REWORK: <login> @ <head>`.
# The cycle already acts on that comment (src/rework.js); the route starts no cycle.
#   A. refusals on the ui fixture fleet (acme/web, gh stub), each with its reason,
#      no comment at the stub, nothing in ui-actions.jsonl: no open PR, a moved
#      head, no session record, a session not closed, a latched fleet, no
#      agent-ready, maxEscalations, an issue not of the epic
#   B. a bad body is a 400: each marker prefix after each of the four line
#      terminators, and a note that is missing, blank, too long, or holds a NUL
#   C. a send-back posts the note and the marker as one comment, logged once;
#      two at once are answered in turn; a comment gh refuses is a failed action
#   D. the next `fleet cycle --apply` re-dispatches the worker (real git remote,
#      plugin scripts, gh and claude stubs); a second send-back at the same
#      head re-dispatches a second time
# A peer's 403 is counted in gate-u3-fleets and gate-lv0-drop.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE="$(pwd -P)"
FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
BIN="$FLEET/bin/fleet-ui.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

export FLEET_UI_DIST="$TMP/no-dist"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES FLEET_FORGES FLEET_REAL_GH FLEET_STUB_LOGIN

# --- the fixture: packages of acme/web in the ui fixture fleet ----------------------------------------
FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
WEB="$FX/gh-root/acme__web"
CFG="$FX/fleet/fleet.config.json"
STATE=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG').stateDir)")
node - "$FX/gh-root/acme__host/issues.json" "$WEB/prs.json" "$STATE/state.json" <<'JS'
const fs = require('fs');
const [issuesFile, prsFile, stateFile] = process.argv.slice(2);
const green = { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { checkRunCountsByState: [{ state: 'FAILURE', count: 1 }], statusContextCountsByState: [] } } } }] };
// issue, title, label, agent-ready, PR state, session status | null, dispatches
const rows = [
  [51, 'S1.1 Good', 'cell:awaiting-review', true, 'OPEN', 'closed', 1],
  [52, 'S1.2 At the cap', 'cell:awaiting-review', true, 'OPEN', 'closed', 3],
  [53, 'S1.3 Worker running', 'cell:active', true, 'OPEN', 'running', 1],
  [54, 'S1.4 No session', 'cell:awaiting-review', true, 'OPEN', null, 0],
  [55, 'S1.5 No agent-ready', 'cell:awaiting-review', false, 'OPEN', 'closed', 1],
  [56, 'S1.6 PR closed', 'cell:awaiting-review', true, 'CLOSED', 'closed', 1],
  [57, 'S1.7 Second send-back', 'cell:awaiting-review', true, 'OPEN', 'closed', 1],
  [58, 'S1.8 Retry', 'cell:awaiting-review', true, 'OPEN', 'retry', 1],
  [59, 'S1.9 Parked', 'cell:awaiting-review', true, 'OPEN', 'parked', 1],
];
const head = n => String(n).padStart(2, '0').repeat(20);
const issues = [{ number: 1, title: 'Fixture epic: send-back', state: 'OPEN', labels: ['epic'], body: 'The epic.' }];
const prs = [];
const sessions = {};
const dispatches = {};
rows.forEach(([n, title, label, ready, prState, session, nd], i) => {
  const id = title.split(' ')[0];
  const branch = `feat/s1-${i + 1}`;
  const sc = JSON.stringify({ feature: `s1-${i + 1}`, branch, allowedPaths: ['src/**'], dependsOn: [], execution: { model: 'default', pattern: 'solo' } });
  issues.push({ number: n, title, state: 'OPEN', labels: [...(ready ? ['agent-ready'] : []), label, 'worker:b'],
    body: `**Part of** #1 · **Phase 1 · Send back** · **Repo:** \`acme/web\`\n\n### SCOPE.json\n\`\`\`json\n${sc}\n\`\`\`\n` });
  prs.push({ number: 500 + n, title: `[READY]: ${id}`, body: `Closes acme/host#${n}`, state: prState, headRefName: branch, headRefOid: head(n), isDraft: false, url: `https://example.invalid/acme/web/pull/${500 + n}`, commits: green });
  if (session) sessions[n] = { issue: n, id, worker: 'b', mode: 'local', status: session, attempt: nd || 1, tier: 'default', branch, worktree: `/nonexistent/${n}`, sessionId: `00000000-0000-4000-8000-0000000000${n}`, pid: null, procStart: null, logPath: `/nonexistent/${n}.log`, exitPath: `/nonexistent/${n}.exit`, startedAt: '2026-11-20T08:00:00.000Z' };
  if (nd) dispatches[id] = Array.from({ length: nd }, (_, k) => ({ n: k + 1, tier: 'default', reason: k ? 'review-failed' : null, runId: `00000000-0000-4000-8000-${String(n).padStart(4, '0')}0000000${k}`, ts: '2026-11-20T08:00:00.000Z' }));
});
fs.writeFileSync(issuesFile, JSON.stringify(issues, null, 2));
fs.writeFileSync(prsFile, JSON.stringify(prs, null, 2));
fs.writeFileSync(stateFile, JSON.stringify({ version: 1, sessions, dispatches, streak: 3, latched: { at: '2026-11-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' }, lastCycleId: '20261128T080000Z-0005', unposted: [] }, null, 2));
JS
printf '[]\n' > "$FX/gh-root/acme__api/prs.json"
head_of() { printf '%02d' "$1" | sed -E 's/(.*)/\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1/'; }

# A gh the test swaps: it passes to the fixture gh, or refuses `pr comment`.
printf '#!/bin/sh\nexec "%s" "$@"\n' "$FX/bin/gh" > "$TMP/gh-hold"
chmod 755 "$TMP/gh-hold"
export GH_BIN="$TMP/gh-hold" GH_STUB_ROOT="$FX/gh-root"
WRITES="$WEB/writes.log"
LOG="$STATE/ui-actions.jsonl"

start() {
  local name="$1"; shift
  mkdir -p "$TMP/cwd-$name"
  (cd "$TMP/cwd-$name" && exec node "$BIN" --port 0 "$@") > "$TMP/$name.out" 2> "$TMP/$name.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$TMP/$name.out" 2>/dev/null && break; sleep 0.1; done
  local url; url=$(grep '^http://' "$TMP/$name.out" | head -n 1)
  if [ -z "$url" ]; then _fail "fleet-ui starts ($name)" "$(cat "$TMP/$name.err")"; finish; fi
  TOKEN=${url##*#token=}
  BASE="http://127.0.0.1:$(printf '%s' "$url" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')"
}
# post <path> [body] -- the response body, a newline, then the status.
post() {
  local args=(-s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE")
  [ $# -ge 2 ] && args+=(--data-binary "$2")
  curl "${args[@]}" "$BASE$1"
}
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
json_body() { node -e "console.log(JSON.stringify({ issue: Number(process.argv[1]), head: process.argv[2], note: process.argv[3] }))" "$1" "$2" "$3"; }
# refused <issue> <head> <status> <text the reason holds> <label> [note] -- one refusal: status, reason, no comment, no log line.
refused() {
  local w0 l0 r note="${6:-fix the flaky test}"
  w0=$(lines "$WRITES"); l0=$(lines "$LOG")
  r=$(post "$A/send-back" "$(json_body "$1" "$2" "$note")")
  assert_eq "$3" "$(status "$r")" "$5: send-back is a $3"
  case "$(body "$r")" in *"$4"*) _pass "$5: the reason holds [$4]" ;; *) _fail "$5: the reason holds [$4]" "$(body "$r")" ;; esac
  assert_eq "$w0" "$(lines "$WRITES")" "$5: the stub's log shows no comment"
  assert_eq "$l0" "$(lines "$LOG")" "$5: nothing is logged"
}

start ui --config "$CFG"
A=/api/fleets/fleet/actions

# --- A. refusals -------------------------------------------------------------------------------------
refused 51 "$(head_of 51)" 409 "the fleet is latched" "a latched fleet"
# Unlatch: the state file as a resumed fleet leaves it.
node -e "const f='$STATE/state.json',fs=require('fs'),s=JSON.parse(fs.readFileSync(f,'utf8')); s.latched=null; fs.writeFileSync(f,JSON.stringify(s,null,2))"
refused 56 "$(head_of 56)" 409 "has no open PR" "a closed PR"
refused 51 "$(head_of 52)" 409 "moved since you looked" "a moved head"
refused 54 "$(head_of 54)" 409 "no session record" "no session record"
refused 53 "$(head_of 53)" 409 "its session is running" "a session that is running"
refused 58 "$(head_of 58)" 409 "its session is retry" "a session waiting on a retry"
refused 59 "$(head_of 59)" 409 "its session is parked" "a parked session"
refused 55 "$(head_of 55)" 409 "no agent-ready label" "no agent-ready"
refused 52 "$(head_of 52)" 409 "maxEscalations" "a package at maxEscalations"
refused 999 "$(head_of 51)" 404 "not a package" "an issue not of the epic"
# A head that moved after the list was read: the PR is read fresh.
node -e "
  const fs = require('fs'); const f = '$WEB/prs.json'; const prs = JSON.parse(fs.readFileSync(f, 'utf8'));
  prs.find(x => x.number === 551).headRefOid = 'e'.repeat(40); fs.writeFileSync(f, JSON.stringify(prs));
"
refused 51 "$(head_of 51)" 409 "moved since you looked" "a head that moved since the list was read"
node -e "
  const fs = require('fs'); const f = '$WEB/prs.json'; const prs = JSON.parse(fs.readFileSync(f, 'utf8'));
  prs.find(x => x.number === 551).headRefOid = '$(head_of 51)'; fs.writeFileSync(f, JSON.stringify(prs));
"
# A session in the cap's neighbor: two re-dispatches so far is the cap (maxEscalations 2).
assert_eq "0" "$(lines "$WRITES")" "A: no refusal wrote anything"

# --- B. a bad body ------------------------------------------------------------------------------------
H51=$(head_of 51)
bad() { # label body
  local w0 r; w0=$(lines "$WRITES"); r=$(post "$A/send-back" "$2")
  assert_eq "400" "$(status "$r")" "B: $1 is a 400"
  assert_eq "$w0" "$(lines "$WRITES")" "B: $1 comments nothing"
}
for prefix in 'REWORK: ken @ '"$H51" 'VERIFIED: suite @ '"$H51" 'REVIEWED: reviewer @ '"$H51" 'Review by reviewer failed at '"$H51"'.'; do
  bad "a note that starts with [${prefix%% *}]" "$(json_body 51 "$H51" "$prefix")"
  for term in '\n' '\r' '\r\n' '\u2028' '\u2029'; do
    note=$(node -e "console.log(JSON.stringify(process.argv[1] + JSON.parse('\"' + process.argv[2] + '\"') + process.argv[3]))" 'first line' "$term" "$prefix")
    bad "[${prefix%% *}] after $term" "{\"issue\":51,\"head\":\"$H51\",\"note\":$note}"
  done
done
bad "a missing note" "{\"issue\":51,\"head\":\"$H51\"}"
bad "a blank note" "$(json_body 51 "$H51" '   ')"
bad "a note that is not a string" "{\"issue\":51,\"head\":\"$H51\",\"note\":5}"
bad "a note of 2001 characters" "$(json_body 51 "$H51" "$(head -c 2001 < /dev/zero | tr '\0' x)")"
bad "a note with a NUL" "{\"issue\":51,\"head\":\"$H51\",\"note\":\"a\\u0000b\"}"
bad "an issue that is a string" "{\"issue\":\"51\",\"head\":\"$H51\",\"note\":\"x\"}"
bad "a short head" "{\"issue\":51,\"head\":\"abc123\",\"note\":\"x\"}"
bad "a body that is not JSON" "not json"
bad "no body" ""
assert_eq "0" "$(lines "$LOG")" "B: no refusal is in ui-actions.jsonl"
# A marker that does not start a line is the note's own words.
r=$(post "$A/send-back" "$(json_body 57 "$(head_of 57)" "please REWORK: the parser; VERIFIED: is not mine to say")")
assert_eq "200" "$(status "$r")" "B: a marker word inside a line is a note ($(body "$r" | head -c 200))"
node -e "
  const fs = require('fs'); const f = '$WEB/comments.json'; const all = JSON.parse(fs.readFileSync(f, 'utf8')); delete all['acme/web#557']; fs.writeFileSync(f, JSON.stringify(all));
"
: > "$WRITES"; : > "$LOG"

# --- C. the comment ------------------------------------------------------------------------------------
NOTE=$'The flaky test fails twice in three runs.\n\nMake it deterministic, then push.'
r=$(post "$A/send-back" "$(json_body 51 "$H51" "$NOTE")")
assert_eq "200" "$(status "$r")" "C: a send-back answers 200 ($(body "$r" | head -c 300))"
assert_eq "0" "$(body "$r" | js 'b.exit')" "C: gh exited 0"
case "$(body "$r")" in *"next cycle"*) _pass "C: the answer says the worker goes back at the next cycle" ;; *) _fail "C: the answer says the worker goes back at the next cycle" "$(body "$r")" ;; esac
assert_eq "comment acme/web 551" "$(paste -sd'|' < "$WRITES")" "C: one write at the stub, a comment on PR 551"
assert_eq "$NOTE"$'\n\n'"REWORK: coordinator @ $H51" "$(node -e "const c=JSON.parse(require('fs').readFileSync('$WEB/comments.json','utf8'))['acme/web#551']; process.stdout.write(c.length === 1 ? c[0].body.replace(/\n\$/, '') : 'comments: ' + c.length)")" "C: the comment is the note, a blank line, the marker"
node -e "const {currentRework}=require('$FLEET/src/rework.js'); const c=JSON.parse(require('fs').readFileSync('$WEB/comments.json','utf8'))['acme/web#551']; const m=currentRework({headSha:'$H51',comments:c.map(x=>x.body)}); process.exit(m && m.who==='coordinator' && m.n===1 ? 0 : 1)"
assert_eq "0" "$?" "C: src/rework.js reads the comment as one marker at the head"
assert_eq "1" "$(lines "$LOG")" "C: one line in ui-actions.jsonl"
assert_eq "send-back 0" "$(head -n 1 "$LOG" | js '[b.action, b.exit].join(" ")')" "C: that line is the send-back, exit 0"
# The comment is written by a synchronous child (tracker.prComment), so the server
# answers nothing else while it runs: two requests at once are two send-backs in turn.
H57=$(head_of 57)
( post "$A/send-back" "$(json_body 57 "$H57" "first at once")" > "$TMP/one.out" ) &
ONE=$!
r=$(post "$A/send-back" "$(json_body 57 "$H57" "second at once")")
wait "$ONE"
assert_eq "200 200" "$(status "$(cat "$TMP/one.out")") $(status "$r")" "C: two send-backs at once are each answered"
assert_eq "3" "$(lines "$LOG")" "C: each is one line in ui-actions.jsonl"
# gh refusing the comment is a failed action, not a success.
printf '#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = comment ]; then echo "gh: HTTP 403: comments are locked" >&2; exit 1; fi\nexec "%s" "$@"\n' "$FX/bin/gh" > "$TMP/gh-hold"
r=$(post "$A/send-back" "$(json_body 57 "$H57" "locked")")
assert_eq "200 1" "$(status "$r") $(body "$r" | js 'b.exit')" "C: a comment gh refuses answers its exit, 1"
case "$(body "$r")" in *"comments are locked"*) _pass "C: the refusal is in the output" ;; *) _fail "C: the refusal is in the output" "$(body "$r")" ;; esac
printf '#!/bin/sh\nexec "%s" "$@"\n' "$FX/bin/gh" > "$TMP/gh-hold"

# --- D. the next cycle sends the worker back ------------------------------------------------------------
git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init && git -C "$TMP/api" push -q -u origin main
fixture_standards "$TMP/api" && git -C "$TMP/api" push -q origin main
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
unset GH_STUB_ROOT
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE
BODY=$(printf '**Part of** #1 · **Phase 0 · x** · **Repo:** `acme/api`\n\n## Goal\nGoal of T1.1.\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"feat/t1-1","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' | base64 -w0)
node - "$TMP/gh" "$BODY" <<'JS'
const fs = require('fs'); const [dir, body] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 Package 1', body: Buffer.from(body, 'base64').toString(), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 8, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/dstate",
  "pluginRoot": "$PLUGIN", "maxEscalations": 3, "noMovementLimit": 9, "sessionTimeoutMinutes": 5
}
JSON
fleet() { node "$FLEET/bin/fleet.js" "$@" --config "$TMP/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); }
wait_exit() { local f="$TMP/dstate/logs/$1.exit" i=0; until [ -f "$f" ] || [ $i -ge 60 ]; do sleep 0.5; i=$((i + 1)); done; [ -f "$f" ]; }
jq_out() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }
launched() { jq_out "r.launched.filter(l=>l.issue===10).map(l=>l.tier+'|'+l.attempt).join()"; }
pr_head() { node -e "console.log(require('$TMP/gh/prs.json').find(x=>x.number===200).headRefOid)"; }
export CLAUDE_STUB_MODE_T1_1=pr
fleet launch 10 --apply >/dev/null 2>&1; wait_exit "10-1"
export CLAUDE_STUB_MODE_T1_1=silent
cycle
assert_eq "" "$(launched)" "D: a cycle with no send-back launches nothing"
start ui2 --config "$TMP/fleet.config.json"
HD=$(pr_head)
D=/api/fleets/fleet/actions
r=$(post "$D/send-back" "$(json_body 10 "$HD" "Address the review: the parser drops the last row.")")
assert_eq "200" "$(status "$r")" "D: the send-back answers 200 ($(body "$r" | head -c 300))"
assert_contains "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$TMP/gh/comments.json','utf8'))['acme/api#200'].map(c=>c.body).join('---'))")" "REWORK: coordinator @ $HD" "D: the marker is on the PR"
assert_eq "0" "$(ls "$TMP/claude-log" | grep -c 'T1.1.2')" "D: the route launched nothing itself"
cycle
assert_eq "default|2" "$(launched)" "D: the next cycle re-dispatches the worker, attempt 2"
assert_contains "$(node -e "console.log(require('$TMP/dstate/state.json').dispatches['T1.1'][1].reason)")" "review-failed: REWORK by coordinator at ${HD:0:7}" "D: the dispatch reason names the send-back"
wait_exit "10-2"
cycle   # reaps the closed session
assert_eq "" "$(launched)" "D: the reaping cycle launches nothing: the marker was acted on"
# The same head, a second send-back: a second re-dispatch.
r=$(post "$D/send-back" "$(json_body 10 "$HD" "Still wrong: see the last review.")")
assert_eq "200" "$(status "$r")" "D: a second send-back at the same head answers 200 ($(body "$r" | head -c 300))"
cycle
assert_eq "default|3" "$(launched)" "D: the second send-back re-dispatches a second time, attempt 3"
assert_eq "2" "$(node -e "console.log(require('$TMP/dstate/state.json').rework['acme/api']['200'].n)")" "D: two markers at the head are acted on"

finish
