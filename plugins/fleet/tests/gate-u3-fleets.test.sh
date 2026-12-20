#!/usr/bin/env bash
# UV3 gate, server half: a local fleet and a peer fleet in one fleet-ui, with a
# cross-program edge and no action on the peer. Two fleets, from
# fixtures/uv3/setup.sh, behind one gh (fixtures/uv3/gh.js); no network:
#   local  the ui fixture fleet, acme/host#1, whose epic depends on acme/other#7
#   peer   acme/other#7, read under the account peer-account; its own fleet is
#          set up beside it, as its machine has it, and a real cycle runs there
#
#   1. A cycle on the peer's fixture fleet posts an epic comment whose summary
#      JSON the peer reader parses back: /api/fleets/<peer>/packages answers the
#      summary that was posted, field for field (round trip through the stub).
#   2. The peer's gh calls carry GH_TOKEN for peer-account (its gh auth token
#      call itself none); the local fleet's carry none.
#   3. GET /api/programs: two lanes, one per fleet, and the cross-program edge
#      acme/other#7 -> acme/host#1 from the epic line.
#   4. Every action route of the server, for the peer: 403; the stub fleet
#      command records nothing and no gh runs. The same stub records a local
#      dry run, so its silence is the guard's.
#   5. fleet ui --help names --peer.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
UV3="$FLEET/tests/fixtures/uv3"
UI="$FLEET/bin/fleet-ui.js"
CLI="$FLEET/bin/fleet.js"
PEER=peer-acme-other-7

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# calls <expression over c, the calls.log lines as objects> -- print the expression.
calls() { node -e "let v; try { const c = require('fs').readFileSync('$CALLS', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

FX="$TMP/fx"
bash "$UV3/setup.sh" "$FX" "$$" > "$TMP/setup.out" 2>&1 || { _fail "fixtures/uv3/setup.sh sets the two fleets up" "$(cat "$TMP/setup.out")"; finish; }
CALLS="$FX/calls.log"
# No GH_TOKEN or GITHUB_TOKEN from the caller: what gh sees is what fleet set.
unset GH_TOKEN GITHUB_TOKEN
export GH_BIN="$FX/bin/gh"

# --- 5. fleet ui --help names --peer ------------------------------------------------------
assert_contains "$(node "$CLI" ui --help 2>&1)" "--peer <owner/repo>#<epic>[@<account>[:<login>,...]]" "fleet ui --help names --peer"

# --- 1. a cycle on the peer's fleet posts its summary ----------------------------------------
OUT=$(node "$CLI" cycle --apply --json --config "$FX/other/fleet.config.json" 2> "$TMP/cycle.err"); RC=$?
assert_eq "0" "$RC" "fleet cycle --apply on the peer's fixture fleet exits 0"
CYCLE=$(printf '%s' "$OUT" | js 'b.cycleId')
assert_contains "$CYCLE" "Z-" "the cycle names its id"
assert_contains "$(cat "$FX/other/gh/writes.log")" "comment acme/other 7" "the cycle wrote one comment to the epic, acme/other#7"
# The summary block in what the stub holds, as JSON.
POSTED=$(node -e "
  const all = JSON.parse(require('fs').readFileSync('$FX/other/gh/comments.json', 'utf8'))['acme/other#7'] || [];
  const blocks = all.flatMap(c => [...c.body.matchAll(/<!-- fleet-cycle-summary: (.*?) -->/gs)].map(m => m[1]));
  if (all.length !== 1 || blocks.length !== 1) { console.log('comments ' + all.length + ', summary blocks ' + blocks.length); process.exit(0); }
  console.log(JSON.stringify(JSON.parse(blocks[0])));
")
assert_eq "$CYCLE" "$(printf '%s' "$POSTED" | js 'b.cycleId')" "the epic holds one comment, whose one summary block parses and names the cycle"
assert_eq "0" "$(calls 'c.filter(x => x.ghToken !== null).length')" "the cycle's gh calls carried no GH_TOKEN"

# --- the server: the local fleet and the peer ---------------------------------------------------
: > "$CALLS"
export STUB_CALLS="$TMP/stub-calls.log"
: > "$STUB_CALLS"
FLEET_UI_FLEET_BIN="$FLEET/tests/fixtures/uv2/fleet-stub.cjs" FLEET_UI_DIST="$TMP/no-dist" \
  node "$UI" --config "$FX/local/fleet/fleet.config.json" --peer "acme/other#7@peer-account" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts with --config <local> --peer acme/other#7@peer-account" "$(cat "$TMP/ui.err")"; finish; fi
_pass "fleet-ui starts with --config <local> --peer acme/other#7@peer-account"
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
send() { curl -s -w '\n%{http_code}' -X "$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data-binary "$3" "$BASE$2"; }

assert_eq "fleet:false $PEER:true" "$(get /api/fleets | js 'b.fleets.map(f => f.id + ":" + f.peer).join(" ")')" "/api/fleets: the local fleet, then the peer"

# --- 1. the peer reader parses the posted summary back ------------------------------------------
R=$(get "/api/fleets/$PEER/packages")
assert_eq "O1.1,O1.2" "$(printf '%s' "$R" | js 'b.packages.map(p => p.id).join(",")')" "the peer's packages, from acme/other"
assert_eq "$POSTED" "$(printf '%s' "$R" | js '((s) => { if (!s) return "summary " + JSON.stringify(s) + ", error " + b.summaryError; const { comment, ...rest } = s; return JSON.stringify(rest); })(b.summary)')" \
  "round trip: the peer's summary is the posted one, field for field"
assert_eq "peer-account" "$(printf '%s' "$R" | js 'b.summary && b.summary.comment.author')" "the summary is read as peer-account's comment"
assert_eq '["peer-account"]' "$(printf '%s' "$R" | js 'b.coordinators')" "the peer's coordinator is the account's own login"

# --- 2. tokens: the peer's calls under peer-account, the local fleet's under none ----------------
get /api/fleets/fleet/packages > /dev/null
assert_eq '[{"argv":["auth","token","-u","peer-account"],"ghToken":null}]' "$(calls 'c.filter(x => x.argv[0] === "auth").map(({ argv, ghToken }) => ({ argv, ghToken }))')" \
  "the peer's gh auth token -u peer-account ran, with no GH_TOKEN"
assert_ne "0" "$(calls 'c.filter(x => x.side === "peer" && x.argv[0] !== "auth").length')" "the peer's reads ran"
assert_eq "token-peer-account" "$(calls '[...new Set(c.filter(x => x.side === "peer" && x.argv[0] !== "auth").map(x => x.ghToken))].join(",")')" \
  "every peer read carried GH_TOKEN for peer-account"
assert_ne "0" "$(calls 'c.filter(x => x.side === "local").length')" "the local fleet's reads ran"
assert_eq "null" "$(calls '[...new Set(c.filter(x => x.side === "local").map(x => JSON.stringify(x.ghToken)))].join(",")')" \
  "no local read carried a GH_TOKEN"

# --- 3. all fleets: two lanes and the cross-program edge ----------------------------------------
R=$(get /api/programs)
assert_eq "acme/host#1:fleet:false acme/other#7:$PEER:true" "$(printf '%s' "$R" | js 'b.programs.map(p => [p.id, p.fleet, p.peer].join(":")).join(" ")')" \
  "/api/programs: two programs, one lane per fleet"
assert_eq '[{"from":"acme/other#7","to":"acme/host#1"}]' "$(printf '%s' "$R" | js 'b.edges')" "the cross-program edge, from the local epic's line"
assert_eq "1/2" "$(printf '%s' "$R" | js '`${b.programs[1].merged}/${b.programs[1].total}`')" "the peer's program counts: O1.1 merged of O1.1, O1.2"
assert_eq "[] []" "$(printf '%s' "$R" | js 'b.programs.map(p => JSON.stringify(p.problems)).join(" ")')" "neither program has a problem"
assert_eq "true" "$(calls 'c.filter(x => x.side === "peer" && x.argv[0] !== "auth").every(x => x.ghToken === "token-peer-account") && c.filter(x => x.side === "local").every(x => x.ghToken === null)')" \
  "/api/programs read each fleet under its own token, too"

# --- 4. every action route, for the peer: 403, and nothing runs --------------------------------
: > "$CALLS"
WRITES0=$(lines "$FX/other/gh/writes.log")
# Every route the server loads that is not a read, under /api/fleets/:id/: its method, its path for the peer, a body it would take.
mapfile -t ROUTES < <(node -e "
  const routes = require('$FLEET/src/ui/server').loadRoutes().filter(r => r.path.startsWith('/api/fleets/:id/') && !['GET', 'HEAD'].includes(r.method));
  const body = { resume: { reason: 'UV3 gate' }, reopen: { reason: 'UV3 gate' }, launch: { issue: 72 }, merge: { issue: 72 }, 'rerun-checks': { issue: 72 }, relaunch: { issue: 72, reason: 'UV3 gate' }, 'fix-scope': { issue: 72 }, lane: { issue: 72, allow: ['x'] }, coordinate: { issue: 72, reason: 'UV3 gate' }, allow: { repo: 'x/y', rules: ['Read'] }, stop: { issue: 72, reason: 'UV3 gate' }, config: JSON.parse(require('fs').readFileSync('$FX/other/fleet.config.json', 'utf8')), preview: { item: 'held:72', option: 'ready' }, apply: { item: 'held:72', option: 'ready' } };
  for (const r of routes) console.log([r.method, r.path.replace(':id', '$PEER'), JSON.stringify(body[r.path.split('/').pop()] || {})].join(' '));
")
assert_eq "18" "${#ROUTES[@]}" "the server has eighteen action routes: dry-run, cycle, resume, close-check, close, reopen, launch, merge, rerun-checks, fix-scope, lane, coordinate, allow, relaunch, stop, config save, unblock preview, unblock apply"
for route in "${ROUTES[@]}"; do
  read -r method path body <<< "$route"
  OUT=$(send "$method" "$path" "$body")
  assert_eq "403" "$(printf '%s' "$OUT" | tail -n 1)" "$method $path: 403"
done
assert_eq "0" "$(lines "$STUB_CALLS")" "the stub fleet command recorded nothing"
assert_eq "0" "$(lines "$CALLS")" "no gh ran"
assert_eq "$WRITES0" "$(lines "$FX/other/gh/writes.log")" "the peer's GitHub took no write"
OUT=$(send POST /api/fleets/fleet/actions/dry-run '{}')
assert_eq "200 1" "$(printf '%s' "$OUT" | tail -n 1) $(lines "$STUB_CALLS")" "the same stub records the local fleet's dry run: the peer's silence is the guard's"

finish
