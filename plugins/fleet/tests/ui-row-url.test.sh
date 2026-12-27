#!/usr/bin/env bash
# The issue's tracker URL on each package row (G0.8, #517): GET
# /api/fleets/:id/packages answers row.url, built in src/ui/model.js as
# src/unblock.js builds an unblock item's url (issueUrl).
#   A. the ui fixture fleet (GitHub): every row's url is its issue on
#      github.com, and equals the url of the unblock items for that issue
#   B. a repo on a Gitea forge: the url is under the forge's url; a forge
#      entry of another repo, or one with no url, leaves github.com
#   C. a drop fleet: a snapshot row's url is kept; a snapshot from before rows
#      had a url answers null, never a URL made up here
#   D. a GitHub peer's rows: the issue on github.com, in the peer's repo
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

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

export FLEET_UI_DIST="$TMP/no-dist"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES

# start <name> [args...] -- fleet-ui in $TMP/cwd-<name>; sets BASE and TOKEN, or fails the test.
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
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
# row <packages json> <id> <expression over p> -- the expression over the row with that id.
row() { printf '%s' "$1" | js "(p => $3)(b.packages.find(p => p.id === '$2'))"; }

# --- A. the ui fixture fleet ------------------------------------------------------------------
FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
start ui --config "$FX/fleet/fleet.config.json"

PK=$(get "/api/fleets/fleet/packages")
assert_eq "https://github.com/acme/host/issues/19" "$(row "$PK" P1.9 'p.url')" "A: P1.9 (a SCOPE.json that does not parse) carries its issue's URL"
assert_eq "https://github.com/acme/host/issues/15" "$(row "$PK" P1.5 'p.url')" "A: P1.5 carries its issue's URL"
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.length > 0 && b.packages.every(p => p.url === "https://github.com/acme/host/issues/" + p.issue)')" "A: every row's url is its issue in the tracker repo on github.com"
# The unblock list builds the same URL (src/unblock.js issueUrl): the two agree.
UB=$(get "/api/fleets/fleet/unblock")
PAIRS=$(node -e "
  const pk = JSON.parse(process.argv[1]), ub = JSON.parse(process.argv[2]);
  const byIssue = new Map(pk.packages.map(p => [p.issue, p.url]));
  const items = (ub.items || []).filter(i => i.issue && i.url);
  console.log(items.length > 0 && items.every(i => byIssue.get(i.issue) === i.url) ? 'agree' : 'differ: ' + JSON.stringify(items.map(i => [i.issue, i.url, byIssue.get(i.issue)])));
" "$PK" "$UB" 2>&1)
assert_eq "agree" "$PAIRS" "A: a row's url equals the url of each unblock item for its issue"

# --- B. a Gitea forge (rowsOf, on tracker data of one issue) --------------------------------------
rows() { # <forges json> -- the urls of rowsOf for acme/host issues 7 and 8
  node -e "
    const { rowsOf } = require('$FLEET/src/ui/model');
    const body = n => '**Part of** #1\n\n### SCOPE.json\n\`\`\`json\n{\"feature\":\"f' + n + '\",\"project\":\"p\",\"branch\":\"feat/f' + n + '\",\"baseBranch\":\"main\",\"allowedPaths\":[\"a/**\"],\"forbiddenPaths\":[],\"dependsOn\":[]}\n\`\`\`\n';
    const data = { issues: [7, 8].map(n => ({ number: n, title: 'F' + n + ' t', state: 'OPEN', labels: ['cell:queued'], body: body(n) })), pulls: [], comments: {} };
    const { rows } = rowsOf(data, { stampMod: null, ownedIds: [], sessions: {}, tracker: { repo: 'acme/host', forges: JSON.parse(process.argv[1]) } });
    console.log(rows.map(r => r.url).join(' '));
  " "$1" 2>&1
}
assert_eq "http://127.0.0.1:3000/acme/host/issues/7 http://127.0.0.1:3000/acme/host/issues/8" "$(rows '{"acme/host":{"type":"gitea","url":"http://127.0.0.1:3000","bases":[]}}')" "B: a tracker repo on Gitea: the url is under the forge's url"
assert_eq "https://github.com/acme/host/issues/7 https://github.com/acme/host/issues/8" "$(rows '{"acme/api":{"type":"gitea","url":"http://127.0.0.1:3000","bases":[]}}')" "B: a Gitea forge of another repo: the tracker repo's url stays on github.com"
assert_eq "https://github.com/acme/host/issues/7 https://github.com/acme/host/issues/8" "$(rows '{"acme/host":{"type":"gitea"}}')" "B: a forge entry with no url: github.com, as unblock.js answers"
assert_eq "https://github.com/acme/host/issues/7 https://github.com/acme/host/issues/8" "$(rows '{}')" "B: no forges: github.com"
assert_contains "$(node -e "
  const { rowsOf } = require('$FLEET/src/ui/model');
  try { rowsOf({ issues: [{ number: 7, title: 't', state: 'OPEN', labels: [], body: '' }], pulls: [], comments: {} }, { stampMod: null, ownedIds: [], sessions: {} }); console.log('no throw'); }
  catch (e) { console.log('threw: ' + e.message); }
" 2>&1)" "threw: " "B: rowsOf with no tracker repo throws; it does not answer rows with no url"

# --- C. a drop fleet ---------------------------------------------------------------------------
start drop --drop "$FLEET/tests/fixtures/ui-drop/valid#lab"
PK=$(get "/api/fleets/drop-lab/packages")
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.length > 0 && b.packages.every(p => p.url === null)')" "C: a snapshot from before rows had a url: every row's url is null"
mkdir -p "$TMP/drop-url"
node -e "
  const fs = require('fs');
  const s = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  for (const r of s.packages.packages) r.url = 'http://127.0.0.1:3000/lab/host/issues/' + r.issue;
  fs.writeFileSync(process.argv[2], JSON.stringify(s));
" "$FLEET/tests/fixtures/ui-drop/valid/snapshot.json" "$TMP/drop-url/snapshot.json"
start drop2 --drop "$TMP/drop-url#lab2"
PK=$(get "/api/fleets/drop-lab2/packages")
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.length > 0 && b.packages.every(p => p.url === "http://127.0.0.1:3000/lab/host/issues/" + p.issue)')" "C: a snapshot row's url is kept as the fleet's machine built it ($(printf '%s' "$PK" | head -c 200))"

# --- D. a GitHub peer ----------------------------------------------------------------------------
PFIX="$FLEET/tests/fixtures/ui-peer"
mkdir -p "$TMP/bin"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$PFIX/gh" > "$TMP/bin/gh"
chmod 755 "$TMP/bin/gh"
GH_BIN="$TMP/bin/gh" GH_PEER_ROOT="$PFIX/gh-root" GH_PEER_LOG="$TMP/peer-calls.log" start peer --peer 'acme/fleet2#5@x'
PK=$(get "/api/fleets/peer-acme-fleet2-5/packages")
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.length > 0 && b.packages.every(p => p.url === "https://github.com/acme/fleet2/issues/" + p.issue)')" "D: a GitHub peer's rows carry the issue's URL in the peer's repo"

finish
