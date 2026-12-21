#!/usr/bin/env bash
# `fleet close` and `fleet reopen` (#354): end a finished fleet, and undo it.
#
# What is proved, against a real remote, the plugin scripts and the gh stub:
#   A. usage: --force needs a --reason; reopen needs a --reason; an unknown
#      flag is refused.
#   B. a package PR that is open, and a package not cell:merged, refuse the
#      close, dry or applied, and nothing is written.
#   C. a live worker session refuses the close even with --force.
#   D. --force --reason overrides the open PR and the unmerged package, in a
#      dry run, which writes nothing.
#   E. with every package merged: the dry run writes nothing; --apply comments
#      on the epic, closes it and records state.closed; a second close has
#      nothing to do.
#   F. the cycle and launch refuse a closed fleet (exit 80, fleet-closed);
#      the daemon stops cycling it.
#   G. reopen reopens the epic, clears state.closed and records the reopen;
#      the cycle runs again.
#   H. an epic closed by hand, with no close recorded, is a closed fleet too.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
DPID=
trap '[ -n "$DPID" ] && kill "$DPID" 2>/dev/null; rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init
fixture_standards "$TMP/api" && git -C "$TMP/api" push -q -u origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" GH_BIN="$STUB/gh"

# Two packages: T1.1 (#10) merged by PR #200; T1.2 (#11) with PR #201 open.
node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = (id, branch) => `**Part of** #1 · **Phase 0 · x** · **Repo:** \`acme/api\`\n\n## Goal\nGoal of ${id}.\n\n### SCOPE.json\n\`\`\`json\n{"feature":"f","branch":"${branch}","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 Package 1', body: body('T1.1', 'feat/t1-1'), state: 'CLOSED', labels: ['agent-ready', 'cell:merged', 'worker:a'] },
  { number: 11, title: 'T1.2 Package 2', body: body('T1.2', 'feat/t1-2'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
], null, 2));
const pr = (number, id, branch, state) => ({ number, title: `[READY]: ${id} done`, body: '', state, headRefName: branch, headRefOid: String(number).repeat(14).slice(0, 40), isDraft: false, url: `https://example.invalid/acme/api/pull/${number}`, repo: 'acme/api', baseRefName: 'main' });
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([pr(200, 'T1.1', 'feat/t1-1', 'MERGED'), pr(201, 'T1.2', 'feat/t1-2', 'OPEN')], null, 2));
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 50
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
run_fleet() { OUT=$(fleet "$@" 2>"$TMP/err"); EXIT=$?; ERR=$(cat "$TMP/err"); }
epic_state() { node -e "console.log(require('$TMP/gh/issues.json').find(i=>i.number===1).state)"; }
writes() { cat "$TMP/gh/writes.log"; }
state_js() { node -e "const s=require('$TMP/state/state.json'); console.log($1)"; }
set_pr() { node -e "const f='$TMP/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===$1).state='$2';fs.writeFileSync(f,JSON.stringify(a,null,2))"; }
# set_issue <number> <state> [<cell label>]
set_issue() {
  node -e "const [n,st,cell]=process.argv.slice(1);const f='$TMP/gh/issues.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const i=a.find(x=>x.number===Number(n));i.state=st;if(cell)i.labels=i.labels.filter(l=>!l.startsWith('cell:')).concat(cell);fs.writeFileSync(f,JSON.stringify(a,null,2))" "$1" "$2" "${3:-}"
}

# --- A. usage ---------------------------------------------------------------
run_fleet close --force
assert_eq "64" "$EXIT" "close --force without --reason exits 64"
run_fleet close --force --reason "  "
assert_eq "64" "$EXIT" "close --force with a blank --reason exits 64"
run_fleet close --aply
assert_eq "64" "$EXIT" "close with an unknown flag exits 64"
assert_contains "$ERR" "unknown option --aply" "the unknown flag is named"
run_fleet reopen
assert_eq "64" "$EXIT" "reopen without --reason exits 64"

# --- B. an open PR and an unmerged package refuse -----------------------------
run_fleet close
assert_eq "1" "$EXIT" "a dry close with an open PR exits 1"
assert_contains "$ERR" "acme/api#201 (T1.2) is open" "the refusal names the open PR"
assert_contains "$ERR" "#11 T1.2 is cell:active, not cell:merged" "the refusal names the unmerged package"
run_fleet close --apply
assert_eq "1" "$EXIT" "close --apply with an open PR exits 1"
assert_eq "OPEN" "$(epic_state)" "the refused close leaves the epic open"
assert_empty "$(writes)" "the refused close writes nothing"

# --- C. a live session refuses even with --force -----------------------------
sleep 300 & LIVE=$!
mkdir -p "$TMP/state"
node -e "require('fs').writeFileSync('$TMP/state/state.json', JSON.stringify({version:1,sessions:{11:{issue:11,id:'T1.2',status:'running',pid:$LIVE,branch:'feat/t1-2'}},dispatches:{},streak:0,latched:null,lastCycleId:null,unposted:[]}))"
run_fleet close --apply --force --reason "abandon T1.2"
assert_eq "1" "$EXIT" "close --force with a live worker session exits 1"
assert_contains "$ERR" "worker session for #11 T1.2 is live (pid $LIVE)" "the refusal names the live session"
assert_eq "OPEN" "$(epic_state)" "the epic stays open"
kill "$LIVE" 2>/dev/null; wait "$LIVE" 2>/dev/null
rm -f "$TMP/state/state.json"

# --- D. --force overrides the open PR, in a dry run -------------------------
run_fleet close --force --reason "abandon T1.2"
assert_eq "0" "$EXIT" "a dry close --force exits 0"
assert_contains "$ERR" "overriding 2 refusal(s)" "the dry run says what it overrides"
assert_contains "$(printf '%s' "$OUT" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).overridden.join('|'))")" "acme/api#201 (T1.2) is open" "the report lists the overridden refusals"
assert_eq "OPEN" "$(epic_state)" "the dry run leaves the epic open"
assert_empty "$(writes)" "the dry run writes nothing"

# --- E. every package merged: close -----------------------------------------
set_pr 201 MERGED
set_issue 11 CLOSED cell:merged
run_fleet close
assert_eq "0" "$EXIT" "a dry close with every package merged exits 0"
assert_contains "$ERR" "dry run: would sync, comment on and close epic #1" "the dry run says what it would do"
assert_empty "$(writes)" "the dry run writes nothing"
run_fleet close --apply
assert_eq "0" "$EXIT" "close --apply exits 0"
assert_eq "CLOSED" "$(epic_state)" "the epic is closed"
assert_contains "$(writes)" "comment acme/host 1" "the epic is commented"
assert_contains "$(writes)" "close 1" "the epic close is written"
assert_contains "$(node -e "console.log(require('$TMP/gh/comments.json')['acme/host#1'][0].body)")" "**Fleet closed** by coordinator" "the comment names who closed it"
assert_eq "coordinator false" "$(state_js "s.closed.by+' '+s.closed.forced")" "state.closed records who, not forced"
assert_file "$TMP/state/state.json" "the state directory is kept"
run_fleet close --apply
assert_eq "0" "$EXIT" "a second close exits 0"
assert_contains "$ERR" "already closed; nothing to do" "a second close has nothing to do"

# --- F. the cycle, launch and the daemon refuse a closed fleet ----------------
run_fleet cycle --json
assert_eq "80" "$EXIT" "a dry cycle on a closed fleet exits 80"
assert_contains "$OUT" "fleet-closed" "the cycle raises fleet-closed"
run_fleet cycle --apply --json
assert_eq "80" "$EXIT" "an applied cycle on a closed fleet exits 80"
run_fleet launch 11 --apply
assert_eq "80" "$EXIT" "launch on a closed fleet exits 80"
FLEET_DAEMON_INTERVAL_MS=200 FLEET_DAEMON_POLL_MS=100 node "$FLEET" daemon --config "$TMP/fleet.config.json" > "$TMP/daemon.out" 2>&1 &
DPID=$!
for _ in $(seq 1 50); do grep -q CLOSED "$TMP/daemon.out" && break; sleep 0.2; done
sleep 1
assert_contains "$(cat "$TMP/daemon.out")" "CLOSED the fleet is closed" "the daemon logs the closed config"
assert_eq "1" "$(grep -c 'fleet.config.json ALARM ' "$TMP/daemon.out")" "the daemon ran one cycle for the closed config, then no more"
kill "$DPID" 2>/dev/null; wait "$DPID" 2>/dev/null; DPID=

# --- G. reopen -------------------------------------------------------------
run_fleet reopen --reason "one more package"
assert_eq "0" "$EXIT" "reopen exits 0"
assert_eq "OPEN" "$(epic_state)" "the epic is open"
assert_contains "$(writes)" "reopen 1" "the reopen is written"
assert_eq "null 1 one more package" "$(state_js "s.closed+' '+s.reopens.length+' '+s.reopens[0].reason")" "state.closed is cleared and the reopen recorded"
run_fleet cycle --json
assert_ne "80" "$EXIT" "the cycle runs on a reopened fleet"
assert_not_contains "$OUT" "fleet-closed" "no fleet-closed alarm after the reopen"
run_fleet reopen --reason "again"
assert_eq "0" "$EXIT" "a reopen of an open fleet exits 0"
assert_contains "$ERR" "nothing to do" "a reopen of an open fleet has nothing to do"

# --- H. an epic closed by hand ------------------------------------------------
set_issue 1 CLOSED
run_fleet cycle --json
assert_eq "80" "$EXIT" "a cycle on a fleet whose epic was closed by hand exits 80"
assert_contains "$OUT" "epic #1 is closed" "the alarm says the epic is closed"

# --- I. GET /api/fleet-status reads the closed mark from the epic ---------------
status_of() {
  node -e "
    const { loadConfig } = require('$FLEET_DIR/src/config');
    const [route] = require('$FLEET_DIR/src/ui/routes/fleet-status.js');
    const file = '$TMP/fleet.config.json';
    const fleets = [{ file, config: loadConfig(file) }];
    Promise.resolve(route.handler({ fleets, query: new URLSearchParams('refresh=1') })).then(r => console.log(JSON.stringify(r)));"
}
FLEET_DIR="$(cd .. && pwd -P)"
assert_eq '{"fleets":{"fleet":{"closed":true,"error":null}}}' "$(status_of)" "fleet-status: a closed epic is a closed fleet"
set_issue 1 OPEN
assert_eq '{"fleets":{"fleet":{"closed":false,"error":null}}}' "$(status_of)" "fleet-status: an open epic is an open fleet"
node -e "const f='$TMP/gh/issues.json',fs=require('fs');fs.writeFileSync(f,JSON.stringify(JSON.parse(fs.readFileSync(f,'utf8')).filter(i=>i.number!==1)))"
assert_contains "$(status_of)" '"closed":null,"error":"epic #1 in acme/host cannot be read' "fleet-status: an epic that cannot be read is null, with the error"

# --- J. the UI's close-check, close and reopen actions -----------------------------
node -e "const f='$TMP/gh/issues.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.unshift({number:1,title:'Epic: program T',body:'',state:'OPEN',labels:['epic']});fs.writeFileSync(f,JSON.stringify(a,null,2))"
set_pr 201 OPEN
: > "$TMP/gh/writes.log"
FLEET_UI_DIST="$TMP/no-dist" node "$FLEET_DIR/bin/fleet-ui.js" --config "$TMP/fleet.config.json" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
UPID=$!
trap '[ -n "$DPID" ] && kill "$DPID" 2>/dev/null; kill "$UPID" 2>/dev/null; rm -rf "$TMP"' EXIT
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
BASE=${URL%%/#*}; TOKEN=${URL##*#token=}
post() { curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data-binary "$2" "$BASE/api/fleets/fleet/actions/$1"; }
code() { printf '%s' "$1" | tail -n 1; }
body_js() { printf '%s' "$1" | sed '$d' | node -e "const b=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($2)"; }

assert_eq "400" "$(code "$(post close '{"force":"yes"}')")" "UI close: a force that is not a boolean is a 400"
assert_eq "400" "$(code "$(post close '{"force":true}')")" "UI close: force without a reason is a 400"
assert_eq "400" "$(code "$(post close '{"reason":"  "}')")" "UI close: a blank reason is a 400"
assert_eq "400" "$(code "$(post reopen '{}')")" "UI reopen: no reason is a 400"
assert_empty "$(writes)" "the 400s write nothing"

R=$(post close-check '{}')
assert_eq "200" "$(code "$R")" "UI close-check answers 200"
assert_eq "[] #11 T1.2 is cell:active, not cell:merged|acme/api#201 (T1.2) is open" "$(body_js "$R" "JSON.stringify(b.report.refusals)+' '+b.report.overridden.join('|')")" "UI close-check: no refusal that holds with force; the cell:active package and the open PR are what force overrides"
assert_eq "OPEN" "$(epic_state)" "UI close-check is a dry run: the epic stays open"
R=$(post close '{}')
assert_eq "200 1" "$(code "$R") $(body_js "$R" b.exit)" "UI close without force, with an open PR: the run exits 1"
assert_eq "OPEN" "$(epic_state)" "the refused close leaves the epic open"
R=$(post close '{"force":true,"reason":"T1.2 abandoned"}')
assert_eq "200 0" "$(code "$R") $(body_js "$R" b.exit)" "UI close with force and a reason: the run exits 0"
assert_eq "CLOSED" "$(epic_state)" "UI close: the epic is closed"
assert_eq "true T1.2 abandoned" "$(state_js "s.closed.forced+' '+s.closed.reason")" "UI close: state.closed records the force and the reason"
GSTAT=$(curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/fleet-status?refresh=1")
assert_eq "true" "$(printf '%s' "$GSTAT" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).fleets.fleet.closed)")" "fleet-status?refresh=1 reads the close"
R=$(post reopen '{"reason":"T1.2 back"}')
assert_eq "200 0" "$(code "$R") $(body_js "$R" b.exit)" "UI reopen: the run exits 0"
assert_eq "OPEN" "$(epic_state)" "UI reopen: the epic is open"
assert_eq "close-check close close reopen" "$(node -e "console.log(require('fs').readFileSync('$TMP/state/ui-actions.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l).action).join(' '))")" "each UI action is logged"
kill "$UPID" 2>/dev/null; wait "$UPID" 2>/dev/null

finish
