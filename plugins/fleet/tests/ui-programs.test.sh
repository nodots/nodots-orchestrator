#!/usr/bin/env bash
# Fixture test for the fleet-of-fleets route (U3.3): GET /api/programs, one
# program per fleet's epic (local and peer) with merged/total counts, and the
# cross-program edges each epic body's **Depends on programs:** line declares
# (U-D7). The server runs on the ui fixture fleet (fixtures/ui/) and the peer
# fixture (fixtures/ui-peer/), each copied to a temp directory, where the epic
# bodies get their Depends on programs lines; the fixtures are not changed.
# One gh answers both: a call for a repo the peer fixture has goes to its gh,
# any other to the ui fixture's. No network.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# epic_line <issues.json> <epic> <line> -- append a line to the epic's body.
epic_line() { node -e "const f = process.argv[1]; const l = JSON.parse(require('fs').readFileSync(f, 'utf8')); const e = l.find(i => i.number === Number(process.argv[2])); e.body += '\n\n' + process.argv[3]; require('fs').writeFileSync(f, JSON.stringify(l));" "$1" "$2" "$3"; }

# --- the two fixtures, copied ---------------------------------------------------------------
FX="$TMP/fx"
bash "$FLEET/tests/fixtures/ui/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
PEER_ROOT="$TMP/peer-root"
cp -R "$FLEET/tests/fixtures/ui-peer/gh-root" "$PEER_ROOT"
epic_line "$FX/gh-root/acme__host/issues.json" 1 '**Depends on programs:** acme/fleet2#5, acme/other#7'
epic_line "$PEER_ROOT/acme__fleet2/issues.json" 5 '**Depends on programs:** `ACME/Quiet#9`, acme/fleet2#5, not-a-program, acme/other#7,'

mkdir -p "$TMP/bin"
cat > "$TMP/gh.js" <<EOF
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const argv = process.argv.slice(2);
const i = argv.indexOf('--repo');
const m = argv[0] === 'api' ? /^repos\/([^/]+)\/([^/]+)\//.exec(argv[1] || '') : null;
const v = k => { const f = argv.find((x, j) => argv[j - 1] === '-f' && x.startsWith(k + '=')); return f ? f.slice(k.length + 1) : null; };
const g = argv[0] === 'api' && argv[1] === 'graphql' && v('owner') && v('name') ? v('owner') + '/' + v('name') : null;
const repo = i >= 0 ? argv[i + 1] : m ? m[1] + '/' + m[2] : g;
const peer = (argv[0] === 'api' && argv[1] === 'user') || (repo && fs.existsSync(path.join('$PEER_ROOT', repo.replace('/', '__'))));
const gh = peer ? '$FLEET/tests/fixtures/ui-peer/gh' : '$FLEET/tests/fixtures/ui/gh';
const r = spawnSync(process.execPath, [gh, ...argv], { stdio: 'inherit' });
process.exit(r.status === null ? 70 : r.status);
EOF
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$TMP/gh.js" > "$TMP/bin/gh"
chmod 755 "$TMP/bin/gh"
unset GH_TOKEN GITHUB_TOKEN
export GH_BIN="$TMP/bin/gh" GH_STUB_ROOT="$FX/gh-root" GH_PEER_ROOT="$PEER_ROOT" GH_PEER_LOG="$TMP/peer-calls.log"
export FLEET_UI_DIST="$TMP/no-dist"
: > "$GH_PEER_LOG"

# start <args...> -- start fleet-ui, and set BASE and TOKEN.
start() {
  local out="$TMP/ui-$#-$RANDOM.out"
  node "$BIN" --port 0 "$@" > "$out" 2> "$out.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$out" 2>/dev/null && break; sleep 0.1; done
  URL=$(grep '^http://' "$out" | head -n 1)
  [ -n "$URL" ] || { _fail "fleet-ui starts ($*)" "$(cat "$out.err")"; finish; }
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
  TOKEN=${URL##*#token=}
  BASE="http://127.0.0.1:$PORT"
}
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }

# --- a local fleet and a peer -----------------------------------------------------------------
start --config "$FX/fleet/fleet.config.json" --peer 'acme/fleet2#5@x'
R=$(get /api/programs)
assert_eq "acme/host#1,acme/fleet2#5,acme/other#7,acme/quiet#9" "$(printf '%s' "$R" | js 'b.programs.map(p => p.id).join(",")')" "one program per fleet's epic, then each program a line names that no fleet here reads"
assert_eq "fleet false true" "$(printf '%s' "$R" | js '((p) => [p.fleet, p.peer, p.watched].join(" "))(b.programs[0])')" "the local fleet's program: its fleet id, not a peer"
assert_eq "peer-acme-fleet2-5 true true" "$(printf '%s' "$R" | js '((p) => [p.fleet, p.peer, p.watched].join(" "))(b.programs[1])')" "the peer's program: its fleet id, a peer"
assert_eq "Fixture epic: the ui fixture fleet" "$(printf '%s' "$R" | js 'b.programs[0].title')" "a program's title is its epic's"

# The counts are the packages route's rows.
PK=$(get /api/fleets/fleet/packages)
assert_eq "$(printf '%s' "$PK" | js '`${b.packages.filter(p => p.merged).length}/${b.packages.length}`')" "$(printf '%s' "$R" | js '`${b.programs[0].merged}/${b.programs[0].total}`')" "the local program's merged/total are its packages' counts"
assert_eq "1/3" "$(printf '%s' "$R" | js '`${b.programs[1].merged}/${b.programs[1].total}`')" "the peer's merged/total: Q1.1 merged of Q1.1, Q1.2, Q1.4"

# The edges, from the program depended on to the one that depends on it.
assert_eq '[{"from":"acme/fleet2#5","to":"acme/host#1"},{"from":"acme/other#7","to":"acme/host#1"},{"from":"acme/quiet#9","to":"acme/fleet2#5"},{"from":"acme/other#7","to":"acme/fleet2#5"}]' "$(printf '%s' "$R" | js 'b.edges')" "an epic with **Depends on programs:** acme/other#7 yields an edge to that program"
assert_eq '["acme/fleet2#5","acme/other#7"]' "$(printf '%s' "$R" | js 'b.programs[0].dependsOn')" "the local epic's line, in its order"
assert_eq "acme/fleet2#5" "$(printf '%s' "$R" | js 'b.edges[0].from')" "the cross-fleet edge: the local program depends on the peer's"
assert_eq '{"watched":false,"fleet":null,"merged":null,"total":null}' "$(printf '%s' "$R" | js '((p) => ({ watched: p.watched, fleet: p.fleet, merged: p.merged, total: p.total }))(b.programs[2])')" "an unwatched program carries no counts, never zero"
assert_eq "acme/quiet#9" "$(printf '%s' "$R" | js 'b.programs[3].id')" "\`ACME/Quiet#9\` is one entry, its backticks dropped, its id lower-cased"
assert_eq '["acme/fleet2#5 names its own program","not-a-program is not <owner/repo>#<epic>"]' "$(printf '%s' "$R" | js 'b.programs[1].problems')" "an entry that names no program, or its own, is a problem, never an edge"
assert_eq "[]" "$(printf '%s' "$R" | js 'b.programs[0].problems')" "the local line has no problem"

# Cached with the fleets' reads; refresh=1 reads again.
N=$(grep -c '' "$GH_PEER_LOG")
get /api/programs > /dev/null
assert_eq "$N" "$(grep -c '' "$GH_PEER_LOG")" "a second read inside the TTL is served from the cache"
get '/api/programs?refresh=1' > /dev/null
assert_ne "$N" "$(grep -c '' "$GH_PEER_LOG")" "refresh=1 reads again"
assert_eq "token-x" "$(node -e "const c = require('fs').readFileSync('$GH_PEER_LOG', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); console.log([...new Set(c.filter(x => x.argv[0] !== 'auth').map(x => x.ghToken))].join(','))")" "every peer read, the epic's too, ran under the peer's account"
assert_not_contains "$(get /api/programs)" "token-x" "no token in the answer"
assert_eq "405" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data '{}' "$BASE/api/programs")" "POST /api/programs: 405, the route reads only"
kill "${PIDS[0]}" 2>/dev/null; wait "${PIDS[0]}" 2>/dev/null

# --- one epic watched twice is one program; a fleet that fails is its error ----------------------
start --peer 'acme/fleet2#5@x' --peer 'acme/fleet2#5' --peer 'acme/missing#1@x'
R=$(get /api/programs)
assert_eq "200" "$(code /api/programs)" "a fleet that cannot be read does not fail the others"
assert_eq "acme/fleet2#5,acme/missing#1,acme/quiet#9,acme/other#7" "$(printf '%s' "$R" | js 'b.programs.map(p => p.id).join(",")')" "acme/fleet2#5, watched twice, is one program"
assert_eq '["peer-acme-fleet2-5","peer-acme-fleet2-5-2"]' "$(printf '%s' "$R" | js 'b.programs[0].fleets')" "the program names every fleet that reads it"
assert_contains "$(printf '%s' "$R" | js 'b.programs[1].error')" "acme/missing" "the fleet that failed: its node carries the error, naming the repo"
assert_eq "null null" "$(printf '%s' "$R" | js '`${b.programs[1].merged} ${b.programs[1].total}`')" "the fleet that failed has no counts, never zero"
kill "${PIDS[1]}" 2>/dev/null; wait "${PIDS[1]}" 2>/dev/null

# --- an epic with no line, and an epic the issue list lacks ---------------------------------------
start --peer 'acme/quiet#9@x' --peer 'acme/svc#4@x'
R=$(get /api/programs)
assert_eq "[] []" "$(printf '%s' "$R" | js '`${JSON.stringify(b.programs[0].dependsOn)} ${JSON.stringify(b.edges)}`')" "an epic with no Depends on programs line has no edge"
assert_contains "$(printf '%s' "$R" | js 'String(b.programs[1].error)')" "epic #4" "an epic the issue list lacks is an error naming it"
kill "${PIDS[2]}" 2>/dev/null; wait "${PIDS[2]}" 2>/dev/null

# --- two epics that name each other: the edge that closes the cycle is a problem ------------------
epic_line "$PEER_ROOT/acme__quiet/issues.json" 9 '**Depends on programs:** acme/fleet2#5'
start --peer 'acme/fleet2#5@x' --peer 'acme/quiet#9@x'
R=$(get /api/programs)
assert_eq '[{"from":"acme/quiet#9","to":"acme/fleet2#5"},{"from":"acme/other#7","to":"acme/fleet2#5"}]' "$(printf '%s' "$R" | js 'b.edges')" "a cycle of programs: the edge that would close it is not drawn"
assert_eq '["acme/fleet2#5 -> acme/quiet#9 closes a cycle of programs; not drawn"]' "$(printf '%s' "$R" | js 'b.programs[1].problems')" "the edge that closes the cycle is the dependent's problem"

finish
