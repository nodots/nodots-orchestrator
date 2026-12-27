#!/usr/bin/env bash
# Fixture test for notices (src/notify.js, decisions N-D1, N-D2 and N-D4 on
# epic #445): `fleet cycle --apply` against the gh stub, with curl and the
# desktop notifier replaced by a recording stub, and a stub ntfy server.
#
# What is proved: an alarm, a parked package and the latch each send one ntfy
# message and one desktop notice, once per event and channel; the record is
# pruned only by a full cycle, so an event that recurs notifies again; a
# failed channel is retried alone and raises notice-failed, which is never a
# notice; the token reaches the server on curl's stdin only and lands in no
# argv and no state file; a dry run, a locked cycle and a config without
# notify send nothing and write no notified.json; a bad notify block fails
# loadConfig.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
SRC="$(cd .. && pwd -P)/src"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
REAL_CURL=$(command -v curl)
assert_nonempty "$REAL_CURL" "curl is installed (the recorder runs the real one)"

TMP=$(mktemp -d)
SERVER_PID=
trap '[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null; rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- a real remote and clone, as cycle.test.sh -------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

# --- stubs -------------------------------------------------------------------
STUB="$TMP/stub"; REC="$TMP/rec"; NTFY="$TMP/ntfy"
mkdir -p "$STUB" "$TMP/gh" "$REC" "$NTFY"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
# gh: the stub, except that while $TMP/fail-list exists the second
# `issue list` of a cycle (the cycle's own read, after the sync's) fails, so
# the cycle returns early with issues-failed.
cat > "$STUB/gh" <<SH
#!/usr/bin/env bash
if [ "\$1 \$2" = "issue list" ] && [ -f "$TMP/fail-list" ]; then
  n=\$(( \$(cat "$TMP/list-count" 2>/dev/null || echo 0) + 1 )); echo "\$n" > "$TMP/list-count"
  if [ "\$n" -ge 2 ]; then echo "gh: HTTP 502: Bad Gateway (stub)" >&2; exit 1; fi
fi
exec node "$STUB/gh.js" "\$@"
SH
chmod +x "$STUB/gh"
cp "$HERE/stubs/notify-recorder.sh" "$STUB/curl"; cp "$HERE/stubs/notify-recorder.sh" "$STUB/notifier"; chmod +x "$STUB/curl" "$STUB/notifier"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git"
export GH_BIN="$STUB/gh" CURL_BIN="$STUB/curl" FLEET_NOTIFIER_BIN="$STUB/notifier"
export NOTIFY_RECORDER_DIR="$REC" NOTIFY_RECORDER_CURL="$REAL_CURL"
# A fixture token, built at run time so no literal in the tree reads as a secret.
TOKEN=$(printf '%s_%s.%s-%s' tk fixture notreal "$$")
export FLEET_NTFY_TOKEN="$TOKEN"

node "$HERE/stubs/ntfy-server.js" "$NTFY" & SERVER_PID=$!
wait_for_file "$NTFY/port" 10 && _pass "the stub ntfy server listens" || _fail "the stub ntfy server listens" "no port file"
PORT=$(cat "$NTFY/port")

node - "$TMP/gh" <<'JS'
const fs = require('fs'); const dir = process.argv[2];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([{ number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] }], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

# config <file> <stateDir> <notify JSON or empty>
config() {
  local notify=""
  [ -n "$3" ] && notify=", \"notify\": $3"
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/worktrees", "stateDir": "$2",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 2$notify
}
JSON
}
NOTIFY='{ "desktop": true, "uiUrl": "http://127.0.0.1:4310/", "fleetId": "acme", "ntfy": { "server": "http://127.0.0.1:'"$PORT"'", "topic": "fleet-test", "tokenEnv": "FLEET_NTFY_TOKEN" } }'
CFG="$TMP/fleet.config.json"; ST="$TMP/state"
config "$CFG" "$ST" "$NOTIFY"

fleet_with() { local c=$1; shift; node "$FLEET" "$@" --config "$c"; }
# cycle <config> [fail]: one applied cycle; "fail" makes it return early with issues-failed.
cycle() {
  rm -f "$TMP/list-count"
  if [ "${2:-}" = fail ]; then touch "$TMP/fail-list"; else rm -f "$TMP/fail-list"; fi
  OUT=$(fleet_with "$1" cycle --apply --json 2>"$TMP/cycle.err"); EXIT=$?
  rm -f "$TMP/fail-list"
}
posts() { [ -f "$NTFY/requests.jsonl" ] && wc -l < "$NTFY/requests.jsonl" | tr -d ' ' || echo 0; }
calls() { [ -f "$REC/calls.jsonl" ] && node -e 'const n=process.argv[2];console.log(require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).filter(c=>c.name===n).length)' "$REC/calls.jsonl" "$1" || echo 0; }
# req <n> <js expr over r>: a field of the n-th request the server saw (1-based).
req() { node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse);const r=l[Number(process.argv[2])-1];console.log(eval(process.argv[3]))' "$NTFY/requests.jsonl" "$1" "$2"; }
# lastcall <name> <js expr over c>: a field of the last recorded call of <name>.
lastcall() { node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).filter(c=>c.name===process.argv[2]);const c=l[l.length-1];console.log(eval(process.argv[3]))' "$REC/calls.jsonl" "$1" "$2"; }
out() { printf '%s' "$OUT" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(eval(process.argv[1]))' "$1"; }
notified() { node -e 'console.log(JSON.stringify(require(process.argv[1])))' "$ST/notified.json"; }

# --- A. a dry run sends nothing and writes nothing ----------------------------
touch "$TMP/fail-list"; rm -f "$TMP/list-count"
OUT=$(fleet_with "$CFG" cycle --json 2>/dev/null); EXIT=$?
rm -f "$TMP/fail-list"
assert_contains "$OUT" '"code": "issues-failed"' "the dry run returns early with issues-failed"
assert_eq 0 "$(posts)" "a dry run makes no POST"
assert_eq 0 "$(calls curl)" "a dry run runs no curl"
assert_eq 0 "$(calls notifier)" "a dry run runs no notifier"
[ -e "$ST/notified.json" ] && _fail "a dry run writes no notified.json" || _pass "a dry run writes no notified.json"

# --- B. a locked cycle sends nothing -----------------------------------------
mkdir -p "$ST"
printf '{"pid": 1, "host": "elsewhere.invalid", "bootId": "x", "startedAt": "%s"}' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$ST/cycle.lock"
cycle "$CFG" fail
assert_eq 79 "$EXIT" "a live lock refuses the cycle (exit 79)"
assert_eq 0 "$(posts)" "a locked cycle makes no POST"
assert_eq 0 "$(calls notifier)" "a locked cycle runs no notifier"
[ -e "$ST/notified.json" ] && _fail "a locked cycle writes no notified.json" || _pass "a locked cycle writes no notified.json"
rm -f "$ST/cycle.lock"

# --- C. a config without notify sends nothing ---------------------------------
CFG0="$TMP/plain.config.json"; config "$CFG0" "$TMP/state0" ""
cycle "$CFG0" fail
EXIT_PLAIN=$EXIT
assert_contains "$OUT" '"code": "issues-failed"' "without notify the cycle still returns early with issues-failed"
assert_eq 0 "$(calls curl)" "a config without notify runs no curl"
assert_eq 0 "$(calls notifier)" "a config without notify runs no notifier"
[ -e "$TMP/state0/notified.json" ] && _fail "a config without notify writes no notified.json" || _pass "a config without notify writes no notified.json"
assert_not_contains "$OUT" '"notices"' "a config without notify adds no notices to the report"

# --- D. an alarm: one notice per channel, once; again after a full cycle clears it
cycle "$CFG" fail
assert_eq "$EXIT_PLAIN" "$EXIT" "notices leave the exit code as it is without them"
assert_eq 1 "$(posts)" "the issues-failed alarm makes one POST"
assert_eq 1 "$(calls notifier)" "the issues-failed alarm makes one notifier call"
assert_eq POST "$(req 1 r.method)" "the ntfy request is a POST"
assert_eq /fleet-test "$(req 1 r.path)" "the POST goes to <server>/<topic>"
assert_nonempty "$(req 1 'r.headers.title || ""')" "the POST carries a Title"
assert_contains "$(req 1 r.body)" "issues-failed" "the POST body names the alarm code"
assert_eq "http://127.0.0.1:4310/#view=alarms&fleet=acme" "$(req 1 r.headers.click)" "the POST carries Click: <uiUrl>#view=alarms&fleet=<fleetId>"
assert_eq "$(node -e 'const { loadConfig } = require(process.argv[1] + "/config"); console.log(require(process.argv[1] + "/notify").ntfyTags(loadConfig(process.argv[2])))' "$SRC" "$CFG")" "$(req 1 r.headers.tags)" "the POST carries Tags: the fleet color (G0.5)"
assert_eq "Bearer $TOKEN" "$(req 1 r.headers.authorization)" "the server receives Authorization: Bearer <token>"
assert_contains "$(lastcall notifier 'c.argv.join(" ")')" "issues-failed" "the desktop notice names the alarm code"
assert_eq "alarm:issues-failed:-" "$(out 'r.notices.map(n=>n.key).filter((k,i,a)=>a.indexOf(k)===i).join(",")')" "r.notices records the event key"
assert_eq "ntfy:true,desktop:true" "$(out 'r.notices.map(n=>n.channel+":"+n.ok).sort().reverse().join(",")')" "r.notices records each channel's send"
assert_eq '{"alarm:issues-failed:-":{"ntfy":true,"desktop":true}}' "$(notified)" "notified.json records both channels for the key"
assert_eq 600 "$(node -e 'console.log((require("fs").statSync(process.argv[1]).mode & 0o777).toString(8))' "$ST/notified.json")" "notified.json is 0600"

cycle "$CFG" fail
assert_eq 1 "$(posts)" "a second identical cycle makes no POST"
assert_eq 1 "$(calls notifier)" "a second identical cycle runs no notifier"

cycle "$CFG"
assert_not_contains "$OUT" '"code": "issues-failed"' "the full cycle has no issues-failed"
assert_eq 1 "$(posts)" "a full cycle without the alarm makes no POST"
assert_eq '{}' "$(notified)" "the full cycle prunes the key that is no longer current"
CYCLE_FILE=$(ls -t "$ST/cycles/"*.json | head -1)
assert_contains "$(cat "$CYCLE_FILE")" '"notices": []' "the full cycle's file carries r.notices"

cycle "$CFG" fail
assert_eq 2 "$(posts)" "the alarm again after a full cycle makes one more POST"
assert_eq 2 "$(calls notifier)" "the alarm again after a full cycle makes one more notifier call"

# --- E. a parked package; the notifier fails and ntfy does not ----------------
node -e '
  const [f, wt] = process.argv.slice(1); const s = JSON.parse(require("fs").readFileSync(f, "utf8"));
  s.sessions["13"] = { issue: 13, id: "T1.4", status: "parked", outcome: "parked", worker: "a", attempt: 1, tier: "default", branch: "feat/t1-4-blocker", worktree: wt };
  require("fs").writeFileSync(f, JSON.stringify(s, null, 2));
' "$ST/state.json" "$TMP/worktrees/api-t1-4"
touch "$REC/notifier.fail"
cycle "$CFG" fail
assert_eq "$EXIT_PLAIN" "$EXIT" "a failed notice leaves the exit code as it is"
assert_eq 3 "$(posts)" "the parked package makes one POST"
assert_contains "$(req 3 r.headers.click)" "#view=board&fleet=acme" "the parked notice links to the board"
assert_contains "$(req 3 r.body)" "T1.4" "the parked notice names the package"
assert_eq 3 "$(calls notifier)" "the parked package tries the notifier once"
assert_contains "$OUT" '"code": "notice-failed"' "the failed desktop notice raises notice-failed"
assert_eq "parked:13/desktop:false" "$(out 'r.notices.filter(n=>!n.ok).map(n=>n.key+"/"+n.channel+":"+n.ok).join(",")')" "r.notices has the desktop send as ok:false"
assert_eq '{"ntfy":true,"desktop":false}' "$(node -e 'console.log(JSON.stringify(require(process.argv[1])["parked:13"]))' "$ST/notified.json")" "the record keeps ntfy sent and desktop unsent"
rm -f "$REC/notifier.fail"

cycle "$CFG" fail
assert_eq 3 "$(posts)" "the retry sends no second POST for the parked package"
assert_eq 4 "$(calls notifier)" "the retry runs the notifier only"
assert_contains "$(lastcall notifier 'c.argv.join(" ")')" "T1.4" "the retried desktop notice is the parked one"
assert_not_contains "$OUT" '"code": "notice-failed"' "the retry raises no notice-failed"
cycle "$CFG" fail
assert_eq 3 "$(posts)" "the parked package is noticed exactly once"
assert_eq 4 "$(calls notifier)" "the parked package's desktop notice is sent exactly once"
for k in $(seq 1 "$(posts)"); do assert_not_contains "$(req "$k" 'r.headers.title + r.body')" "notice-failed" "POST $k is not a notice for notice-failed"; done

# --- F. the latch, with ntfy answering 500 ------------------------------------
touch "$NTFY/fail"
cycle "$CFG"
assert_eq 78 "$EXIT" "the second idle full cycle latches the fleet (exit 78, unchanged by the failed notice)"
assert_eq exhaustion "$(out r.outcome)" "notice-failed does not change the cycle's outcome"
assert_eq 4 "$(posts)" "the latch makes one POST (answered 500)"
assert_eq 5 "$(calls notifier)" "the latch makes one notifier call"
assert_contains "$(lastcall notifier 'c.argv.join(" ")')" "latched" "the desktop notice is the latch"
CYCLE_FILE=$(ls -t "$ST/cycles/"*.json | head -1)
assert_contains "$(cat "$CYCLE_FILE")" '"code": "notice-failed"' "notice-failed is in the cycle file's alarms"
assert_contains "$(cat "$CYCLE_FILE")" '"channel": "ntfy"' "the cycle file carries r.notices"
assert_eq "latched/ntfy:false" "$(out 'r.notices.filter(n=>!n.ok).map(n=>n.key+"/"+n.channel+":"+n.ok).join(",")')" "r.notices has the ntfy send as ok:false"
assert_eq "alarms" "$(req 4 'r.headers.click.replace(/.*#view=([a-z]+).*/, "$1")')" "the latch notice links to the alarms view"
rm -f "$NTFY/fail"

cycle "$CFG"
assert_eq 78 "$EXIT" "the latched fleet refuses the next cycle"
assert_contains "$OUT" '"code": "latched"' "the refusal raises the latched alarm"
assert_eq 5 "$(posts)" "the next cycle resends the failed ntfy notice"
assert_eq 5 "$(calls notifier)" "the next cycle does not repeat the desktop notice"
assert_contains "$(req 5 r.body)" "consecutive cycles without movement" "the resent notice is the latch"
assert_not_contains "$(cat "$ST/notified.json")" "alarm:latched" "the latched alarm is never a notice key"
cycle "$CFG"
assert_eq 5 "$(posts)" "a later latched cycle makes no POST"
assert_eq 5 "$(calls notifier)" "a later latched cycle runs no notifier"

# --- G. token safety ----------------------------------------------------------
ARGV_ALL=$(node -e 'console.log(require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).map(c=>c.argv.join(" ")).join("\n"))' "$REC/calls.jsonl")
for part in "$TOKEN" "${TOKEN:0:8}" "${TOKEN: -8}" "notreal" "Bearer"; do
  assert_not_contains "$ARGV_ALL" "$part" "no recorded argv contains [$part]"
done
assert_contains "$(lastcall curl c.stdin)" "Bearer $TOKEN" "the token reaches curl on stdin"
assert_contains "$(lastcall curl 'c.argv.join(" ")')" "--data-raw" "curl sends the body with --data-raw"
assert_empty "$(grep -rl "$TOKEN" "$ST" "$TMP/state0" 2>/dev/null)" "no file under stateDir contains the token"
assert_empty "$(grep -rl "${TOKEN:0:8}" "$ST" "$TMP/state0" 2>/dev/null)" "no file under stateDir contains part of the token"

CFGB="$TMP/bad-token.config.json"; config "$CFGB" "$TMP/state-b" "$NOTIFY"
CURL_BEFORE=$(calls curl)
touch "$TMP/fail-list"; rm -f "$TMP/list-count"
OUT=$(FLEET_NTFY_TOKEN='tk"bad' fleet_with "$CFGB" cycle --apply --json 2>/dev/null); EXIT=$?
rm -f "$TMP/fail-list"
assert_eq "$CURL_BEFORE" "$(calls curl)" "a token containing a quote runs no curl"
assert_contains "$(out 'JSON.stringify(r.notices.filter(n=>n.channel==="ntfy"))')" '"ok":false' "a token containing a quote is refused as ok:false"
assert_contains "$(out 'r.notices.filter(n=>n.channel==="ntfy").map(n=>n.error).join()')" "refused" "the refusal says so"
assert_contains "$OUT" '"code": "notice-failed"' "the refused token raises notice-failed"
assert_not_contains "$OUT" 'tk\"bad' "the report does not carry the refused token"

PB=$(posts)
node -e '
  const { loadConfig } = require(process.argv[1] + "/config");
  const notify = require(process.argv[1] + "/notify");
  const cfg = loadConfig(process.argv[2]);
  const r = notify.sendNtfy(cfg, { title: "t", body: "@/etc/passwd", click: null });
  if (!r.ok) { console.error(r.error); process.exit(1); }
' "$SRC" "$CFG" && _pass "a send with an @ body succeeds" || _fail "a send with an @ body succeeds"
assert_eq $((PB + 1)) "$(posts)" "the @ body makes one POST"
assert_eq "@/etc/passwd" "$(req "$(posts)" r.body)" "a body starting with @ is sent as text"
assert_eq "" "$(req "$(posts)" 'r.headers.click || ""')" "a notice with no link sends no Click header"
node -e '
  const notify = require(process.argv[1] + "/notify");
  const { loadConfig } = require(process.argv[1] + "/config");
  const cfg = loadConfig(process.argv[2]);
  const r = notify.sendNtfy(cfg, { title: "a\r\nX-Injected: 1", body: "b", click: "http://h/#x\nY: 2" });
  if (!r.ok) { console.error(r.error); process.exit(1); }
' "$SRC" "$CFG" && _pass "a send with CR and LF in its headers succeeds" || _fail "a send with CR and LF in its headers succeeds"
assert_eq "undefined" "$(req "$(posts)" 'r.headers["x-injected"]')" "CR and LF in a header value inject no header"
assert_eq "aX-Injected: 1" "$(req "$(posts)" r.headers.title)" "CR and LF are removed from the Title value"

# --- H. eventsOf: the keys and the exclusions ---------------------------------
KEYS=$(node -e '
  const { eventsOf } = require(process.argv[1] + "/notify");
  const report = { alarms: [
    { code: "wip-cap", detail: "x", issue: 5 }, { code: "no-movement", detail: "x" }, { code: "locked", detail: "x" },
    { code: "latched", detail: "x" }, { code: "notice-failed", detail: "x" },
    { code: "pulls-failed", detail: "a" }, { code: "pulls-failed", detail: "b" }, { code: "blocker-overdue", detail: "d", issue: 13 },
  ], parked: [] };
  const state = { sessions: { 13: { issue: 13, id: "T1.4", status: "parked" }, 14: { issue: 14, id: "T1.5", status: "closed" } }, latched: { at: "t", streak: 3, reason: "r" } };
  const ev = eventsOf(report, state);
  console.log(ev.map(e => `${e.key}|${e.view}|${e.issue === undefined ? "" : e.issue}`).join(","));
' "$SRC")
assert_eq "alarm:pulls-failed:-|alarms|,alarm:blocker-overdue:13|alarms|13,parked:13|board|13,latched|alarms|" "$KEYS" "eventsOf: keys, views and issues; wip-cap, no-movement, locked, latched and notice-failed give none; a repeated key is one event"

# --- I. a bad notify block fails loadConfig -----------------------------------
bad() { # <label> <notify JSON>
  local c="$TMP/bad.config.json"
  config "$c" "$TMP/state-bad" "$2"
  local err; err=$(fleet_with "$c" cycle --json 2>&1 >/dev/null)
  assert_contains "$err" "fleet config: notify" "$1 fails loadConfig with fleet config: notify…"
}
bad "an unknown notify key" '{ "desktop": true, "sound": true }'
bad "a non-boolean desktop" '{ "desktop": "yes" }'
bad "a uiUrl that is not http(s)" '{ "desktop": true, "uiUrl": "file:///x" }'
bad "an empty fleetId" '{ "desktop": true, "fleetId": "" }'
bad "an ntfy topic with a slash" '{ "ntfy": { "server": "https://ntfy.sh", "topic": "a/b" } }'
bad "an ntfy server that is not http(s)" '{ "ntfy": { "server": "ftp://x", "topic": "t" } }'
bad "a lower-case tokenEnv" '{ "ntfy": { "server": "https://ntfy.sh", "topic": "t", "tokenEnv": "token" } }'
bad "an unknown ntfy key" '{ "ntfy": { "server": "https://ntfy.sh", "topic": "t", "token": "x" } }'
bad "a notify block that is not an object" '"on"'
bad "a notify block with no channel" '{ "uiUrl": "http://127.0.0.1:4310/" }'
node -e '
  const { loadConfig } = require(process.argv[1] + "/config");
  const c = loadConfig(process.argv[2]);
  if (c.bins.curl !== process.env.CURL_BIN || c.bins.notifier !== process.env.FLEET_NOTIFIER_BIN) process.exit(1);
' "$SRC" "$CFG" && _pass "bins.curl and bins.notifier come from CURL_BIN and FLEET_NOTIFIER_BIN" || _fail "bins.curl and bins.notifier come from CURL_BIN and FLEET_NOTIFIER_BIN"

finish
