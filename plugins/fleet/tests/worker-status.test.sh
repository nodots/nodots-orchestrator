#!/usr/bin/env bash
# The worker status record (D0.1, #365; decisions D-D2 to D-D5 on #364):
# src/worker-status.js, the tracker's editComment, comment ids, the login on
# each comment row, listIssueCommentsMany, and the gh stub routes they use.
#   A. render/parse: every field round-trips; `-->` in a value does not end the
#      marker; an unknown field is refused; a bad marker is skipped and counted
#   B. runKey, hostLabel, trusted, workerLogins, HEARTBEAT_MS, isStale
#   C. tracker: comment() returns the new id; listComments rows carry login;
#      editComment PATCHes the body; listIssueCommentsMany returns login for two
#      issues in one GraphQL call; listCommentsMany rows are as before
#   D. upsert: creates, then edits (one create, one PATCH); with commentId no
#      list call; a stranger's record with the same run key is not edited; a
#      failing gh gives ok:false and does not throw
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
SRC="$(cd .. && pwd -P)/src"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
cat > "$STUB/gh" <<SH
#!/usr/bin/env bash
node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\n")' "$TMP/calls.log" "\$@"
exec node "$STUB/gh.js" "\$@"
SH
chmod +x "$STUB/gh"
export GH_STUB_DIR="$TMP/gh"
printf '[{"number":365,"title":"p","body":"","labels":[],"state":"OPEN"},{"number":366,"title":"q","body":"","labels":[],"state":"OPEN"}]\n' > "$GH_STUB_DIR/issues.json"
: > "$TMP/calls.log"

# node <<js>>: SRC, GH and the tracker in scope; prints what the script returns as JSON.
run_js() {
  SRC="$SRC" GH="$STUB/gh" node -e "
const ws = require(process.env.SRC + '/worker-status.js');
const { Tracker } = require(process.env.SRC + '/tracker.js');
const tracker = new Tracker({ gh: process.env.GH, git: 'git' });
let v; try { v = (() => { $1 })(); } catch (e) { v = 'threw: ' + e.message; }
console.log(typeof v === 'string' ? v : JSON.stringify(v));"
}

REC='{ v: 1, id: "365-1", issue: 365, worker: "r", attempt: 1, host: "box-a", state: "running",
  startedAt: "2027-01-02T10:00:00Z", lastSeenAt: "2027-01-02T10:05:00Z", beatMs: 300000,
  branch: "feat/d0-1-worker-status-record", exit: null }'

# --- A. render and parse ---------------------------------------------------------------------
assert_eq "true" "$(run_js "const r = $REC; const p = ws.parse('x\n' + ws.render(r) + '\ny'); return p.skipped === 0 && p.records.length === 1 && JSON.stringify(p.records[0]) === JSON.stringify(r);")" \
  "A: every field round-trips through render and parse"
assert_eq "true" "$(run_js "const r = { ...$REC, state: 'exited', exit: { code: 0, outcome: 'pr' } }; return JSON.stringify(ws.parse(ws.render(r)).records[0]) === JSON.stringify(r);")" \
  "A: an exited record with its exit { code, outcome } round-trips"
assert_eq "true" "$(run_js "const r = { ...$REC }; delete r.host; const s = ws.render(r); return !s.includes('host') && JSON.stringify(ws.parse(s).records[0]) === JSON.stringify(r);")" \
  "A: a record with no host renders without one and round-trips"
OUT=$(run_js "return ws.render({ ...$REC, branch: 'a-->b<c>' });")
assert_contains "$OUT" "<!-- fleet-worker-status: " "A: the marker opens as D-D2 says"
assert_eq "1" "$(printf '%s' "$OUT" | grep -o -- '-->' | wc -l | tr -d ' ')" "A: --> in a value does not end the marker: the body holds one --> only"
assert_eq "a-->b<c>" "$(run_js "return ws.parse(ws.render({ ...$REC, branch: 'a-->b<c>' })).records[0].branch;")" "A: the value with --> and <> parses back whole"
assert_contains "$(run_js "return ws.render({ ...$REC, log: '/home/x/.claude/log' });")" "threw: " "A: render refuses an unknown field (a path cannot slip in)"
assert_contains "$(run_js "return ws.render({ ...$REC, exit: { code: 1, outcome: 'x', tail: 'log line' } });")" "threw: " "A: render refuses an unknown field in exit"
assert_contains "$(run_js "return ws.render({ ...$REC, state: 'dancing' });")" "threw: " "A: render refuses a state that is not running or exited"
assert_eq '{"n":1,"skipped":2}' "$(run_js "const bad1 = '<!-- fleet-worker-status: {not json} -->'; const bad2 = '<!-- fleet-worker-status: ' + JSON.stringify({ ...$REC, log: 'x' }) + ' -->'; const p = ws.parse([bad1, ws.render($REC), bad2].join('\n')); return { n: p.records.length, skipped: p.skipped };")" \
  "A: a marker whose JSON does not parse, and one with an unknown field, are skipped and counted"
assert_eq '{"records":[],"skipped":0}' "$(run_js "return ws.parse(null);")" "A: parse of no body is no records"

# --- B. key, host, trust, staleness ----------------------------------------------------------
assert_eq "365/r/1/2027-01-02T10:00:00Z" "$(run_js "return ws.runKey($REC);")" "B: runKey is issue/worker/attempt/startedAt"
assert_eq "cfg-box|env-box|null" "$(run_js "return [ws.hostLabel({ hostLabel: 'cfg-box' }, { FLEET_HOST_LABEL: 'env-box' }), ws.hostLabel({}, { FLEET_HOST_LABEL: 'env-box' }), String(ws.hostLabel({}, {}))].join('|');")" \
  "B: hostLabel is cfg.hostLabel, else FLEET_HOST_LABEL, else null (never the hostname)"
assert_eq '["r-bot","Q-Bot"]' "$(run_js "return ws.workerLogins({ workers: { r: { mode: 'local', login: 'r-bot' }, q: { mode: 'external', login: 'Q-Bot' }, s: { mode: 'local' } } });")" \
  "B: workerLogins reads workers.<id>.login, skipping a worker with none"
assert_eq "true|true|true|false|false" "$(run_js "const t = { coordinators: ['Coord'], workerLogins: ['q-bot'] }; return [ws.trusted('coord', t), ws.trusted('COORD', t), ws.trusted('Q-BOT', t), ws.trusted('stranger', t), ws.trusted(null, t)].join('|');")" \
  "B: trusted: a coordinator or a worker login, ignoring case; a stranger or no login is not"
assert_eq "true|true|false|false" "$(run_js "return [ws.trusted('fleet-app[bot]', { coordinators: ['fleet-app'] }), ws.trusted('Fleet-App', { workerLogins: ['fleet-app[bot]'] }), ws.trusted('c', { coordinators: 'abc' }), ws.trusted('x', { coordinators: null })].join('|');")" \
  "B: trusted: an app's [bot] suffix (REST) and its bare login (GraphQL) are one author; a list that is not an array trusts no one and does not throw"
assert_contains "$(run_js "return ws.render({ ...$REC, startedAt: '2027' });")" "threw: " "B: a time must be ISO 8601, not any string Date.parse takes"
assert_eq "300000" "$(FLEET_STATUS_HEARTBEAT_MS= run_js "return String(ws.HEARTBEAT_MS);")" "B: HEARTBEAT_MS is 5 minutes (an empty FLEET_STATUS_HEARTBEAT_MS is unset)"
assert_eq "60000" "$(FLEET_STATUS_HEARTBEAT_MS=60000 run_js "return String(ws.HEARTBEAT_MS);")" "B: FLEET_STATUS_HEARTBEAT_MS overrides it"
assert_eq "false|true" "$(run_js "const last = Date.parse('2027-01-02T10:05:00Z'); return [ws.isStale($REC, last + 900000), ws.isStale($REC, last + 900001)].join('|');")" \
  "B: isStale: lastSeenAt older than 3 x beatMs, not at exactly 3 x"

# --- C. the tracker ---------------------------------------------------------------------------
C1=$(FLEET_STUB_LOGIN=r-bot run_js "return tracker.comment('acme/host', 365, 'hello');")
assert_eq "true" "$(printf '%s' "$C1" | node -e "const c = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(c.ok && Number.isInteger(c.id) && c.url.endsWith('#issuecomment-' + c.id))")" \
  "C: comment() returns the new comment's id, parsed from its #issuecomment-<id> URL ($C1)"
C2=$(FLEET_STUB_LOGIN=q-bot run_js "return tracker.comment('acme/host', 366, 'other');")
assert_ne "$(printf '%s' "$C1" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")" "$(printf '%s' "$C2" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")" \
  "C: the stub gives each comment its own id"
assert_eq '["hello","r-bot",true]' "$(run_js "const l = tracker.listComments('acme/host', 365); const c = l.comments[0]; return [c.body, c.login, Number.isInteger(c.id) && typeof c.created_at === 'string'];")" \
  "C: listComments rows carry id, body, created_at and login"
assert_contains "$(grep -F '/comments","--paginate"' "$TMP/calls.log" | tail -n 1)" '.[] | {id, body, created_at, login: .user.login} | @json' "C: listComments asks for the projection peers.js uses"
ID1=$(printf '%s' "$C1" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")
assert_eq "{\"ok\":true,\"id\":$ID1}" "$(run_js "return tracker.editComment('acme/host', $ID1, 'edited -- body');")" "C: editComment returns { ok, id }"
assert_eq "edited -- body" "$(run_js "return tracker.listComments('acme/host', 365).comments[0].body;")" "C: editComment replaced the body"
assert_contains "$(tail -n 1 "$GH_STUB_DIR/writes.log")" "edit-comment acme/host $ID1" "C: the stub logs the PATCH"
assert_contains "$(grep -F 'PATCH' "$TMP/calls.log" | tail -n 1)" "\"api\",\"-X\",\"PATCH\",\"repos/acme/host/issues/comments/$ID1\",\"-F\",\"body=@-\"" "C: editComment is gh api -X PATCH .../issues/comments/<id> -F body=@-, the body on stdin"
assert_contains "$(run_js "return tracker.editComment('acme/host', '1/../../x', 'b');")" '"ok":false' "C: editComment refuses an id that is not a number"
: > "$TMP/calls.log"
assert_eq '[["hello-edited-no","r-bot"],["other","q-bot"]]' "$(run_js "tracker.editComment('acme/host', $ID1, 'hello-edited-no'); const m = tracker.listIssueCommentsMany('acme/host', [365, 366]); return m.ok ? [365, 366].map(n => [m.comments[n][0].body, m.comments[n][0].login]) : m;")" \
  "C: listIssueCommentsMany returns body and login for two issues"
assert_eq "1" "$(grep -c 'issue(number:' "$TMP/calls.log")" "C: listIssueCommentsMany is one GraphQL call with issue(number:)"
assert_eq '["id","body","created_at"]' "$(run_js "const m = tracker.listCommentsMany('acme/host', [365]); return Object.keys(m.comments[365][0]);")" \
  "C: listCommentsMany rows keep the fields they had"

# --- D. upsert --------------------------------------------------------------------------------
rm -f "$GH_STUB_DIR/writes.log" "$GH_STUB_DIR/comments.json"; : > "$TMP/calls.log"
U1=$(FLEET_STUB_LOGIN=r-bot run_js "return ws.upsert(tracker, 'acme/host', $REC);")
assert_contains "$U1" '"created":true' "D: the first upsert creates ($U1)"
U2=$(FLEET_STUB_LOGIN=r-bot run_js "return ws.upsert(tracker, 'acme/host', { ...$REC, lastSeenAt: '2027-01-02T10:10:00Z' });")
assert_contains "$U2" '"edited":true' "D: the second upsert of the same run edits ($U2)"
assert_eq "$(printf '%s' "$U1" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")" "$(printf '%s' "$U2" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")" "D: it edits the comment it created"
assert_eq "1|1" "$(grep -c '^comment ' "$GH_STUB_DIR/writes.log")|$(grep -c '^edit-comment ' "$GH_STUB_DIR/writes.log")" "D: the stub log holds one create and one PATCH"
assert_eq "2027-01-02T10:10:00Z" "$(run_js "return ws.parse(tracker.listComments('acme/host', 365).comments[0].body).records[0].lastSeenAt;")" "D: the comment holds the newer record"
UID1=$(printf '%s' "$U1" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")
: > "$TMP/calls.log"
U3=$(FLEET_STUB_LOGIN=r-bot run_js "return ws.upsert(tracker, 'acme/host', { ...$REC, state: 'exited', exit: { code: 0, outcome: 'pr' } }, { commentId: $UID1 });")
assert_contains "$U3" '"edited":true' "D: upsert with commentId edits it ($U3)"
assert_eq "0" "$(grep -c '/comments","--paginate"' "$TMP/calls.log")" "D: upsert with commentId makes no list call"
# A stranger posts a record with the same run key; r-bot's next upsert of a new run key is irrelevant here:
# the stranger's comment must not be edited by r-bot.
rm -f "$GH_STUB_DIR/writes.log" "$GH_STUB_DIR/comments.json"
FLEET_STUB_LOGIN=stranger run_js "return tracker.comment('acme/host', 365, ws.render($REC));" > /dev/null
U4=$(FLEET_STUB_LOGIN=r-bot run_js "return ws.upsert(tracker, 'acme/host', $REC);")
assert_contains "$U4" '"created":true' "D: a stranger's record with the same run key is not edited: upsert creates its own ($U4)"
assert_eq "0" "$(grep -c '^edit-comment ' "$GH_STUB_DIR/writes.log")" "D: no PATCH touched the stranger's comment"
assert_eq '["stranger","r-bot"]' "$(run_js "return tracker.listComments('acme/host', 365).comments.map(c => c.login);")" "D: both comments stand, each by its own login"
# A failing gh: ok:false, no throw.
F1=$(SRC="$SRC" node -e "
const ws = require(process.env.SRC + '/worker-status.js');
const { Tracker } = require(process.env.SRC + '/tracker.js');
let v; try { v = ws.upsert(new Tracker({ gh: '$TMP/no-such-gh', git: 'git' }), 'acme/host', $REC); } catch (e) { v = 'threw: ' + e.message; }
console.log(typeof v === 'string' ? v : JSON.stringify(v));")
assert_contains "$F1" '"ok":false' "D: a failing gh gives ok:false ($F1)"
assert_not_contains "$F1" "threw" "D: and does not throw"
printf '{"edit-comment": true}\n' > "$GH_STUB_DIR/fail.json"
F2=$(FLEET_STUB_LOGIN=r-bot run_js "return ws.upsert(tracker, 'acme/host', $REC, { commentId: 1 });")
assert_contains "$F2" '"ok":false' "D: a failing PATCH gives ok:false ($F2)"
G1=$(run_js "let made = 0; const t = { login: () => ({ ok: true, login: 'r-bot' }), listComments: () => ({ ok: true, comments: [{ id: 9, body: ws.render($REC), created_at: 'x' }] }),
  comment: () => { made += 1; return { ok: true, id: 10 }; }, editComment: () => { made += 1; return { ok: true, id: 9 }; } };
  const r = ws.upsert(t, 'acme/host', $REC); return { ok: r.ok, made, error: r.error };")
assert_contains "$G1" '"ok":false,"made":0' "D: comment rows with no login (Gitea before D0.2): upsert refuses and posts nothing, not a new comment per heartbeat ($G1)"
F3=$(run_js "return ws.upsert(tracker, 'acme/host', { ...$REC, log: 'x' });")
assert_contains "$F3" '"ok":false' "D: an invalid record gives ok:false, not a throw ($F3)"

finish
