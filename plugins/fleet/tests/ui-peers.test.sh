#!/usr/bin/env bash
# Fixture test for fleet-ui peers (U3.2): --peer <owner/repo>#<epic>[@<account>[:<login>,...]],
# src/ui/peers.js, and the 403 every action route answers for a peer (U-D5).
# The server runs on peers only, with fixtures/ui-peer/gh as gh; no network.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui-peer"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# calls <expression over c, the calls.log lines as objects> -- print the expression.
calls() { node -e "let v; try { const c = require('fs').readFileSync('$CALLS', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

# The stub gh, spawned directly, so it is made executable here whatever mode the checkout gave it.
mkdir -p "$TMP/bin"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$FIX/gh" > "$TMP/bin/gh"
chmod 755 "$TMP/bin/gh"
CALLS="$TMP/calls.log"
: > "$CALLS"
# No GH_TOKEN or GITHUB_TOKEN from the caller: what the stub sees is what fleet-ui set.
unset GH_TOKEN GITHUB_TOKEN
export GH_BIN="$TMP/bin/gh" GH_PEER_ROOT="$FIX/gh-root" GH_PEER_LOG="$CALLS"
# An action that got through would run this, and leave its mark.
printf '%s\n' "require('fs').writeFileSync('$TMP/fleet-ran', process.argv.slice(2).join(' '));" > "$TMP/fleet-stub.js"
export FLEET_UI_FLEET_BIN="$TMP/fleet-stub.js"
export FLEET_UI_DIST="$TMP/no-dist"

# --- --peer is parsed, and a malformed one is a usage error ----------------------------
for bad in 'acme/fleet2' 'acme/fleet2#' 'acme/fleet2#0' 'acme/fleet2#x' 'acme#5' 'a b/c#5' '../x/y#5' 'acme/fleet2#5@' 'acme/fleet2#5@x:' 'acme/fleet2#5@x:a,,b' 'acme/fleet2#5@x y' 'acme/fleet2#5@-x'; do
  OUT=$(node "$BIN" --peer "$bad" 2>&1); RC=$?
  assert_eq "64" "$RC" "--peer $bad is a usage error"
  assert_contains "$OUT" "--peer" "--peer $bad: the error names the flag"
done
OUT=$(node "$BIN" --peer 2>&1); RC=$?
assert_eq "64" "$RC" "--peer with no value is a usage error"
assert_contains "$(node "$BIN" --help 2>&1)" "--peer <owner/repo>#<epic>[@<account>[:<login>,...]]" "--help shows --peer"
assert_eq "0" "$(wc -l < "$CALLS" | tr -d ' ')" "a usage error runs no gh"

# --- the server on peers only ----------------------------------------------------------
# 1: under account x, coordinators default to x's own login (x), who posts the summaries.
# 2: no account: gh's own login (local-user) is the coordinator, and posted no summary.
# 3: a peer whose epic has no summary comment.
# 4: under account y, coordinators x and z named.
# 5: coordinator X, in another case than the comments' login x.
# 6: coordinator breaker, whose summary block does not parse.
node "$BIN" --port 0 --peer 'acme/fleet2#5@x' --peer 'acme/fleet2#5' --peer=acme/quiet#9@x --peer 'acme/fleet2#5@y:x,z' --peer 'acme/fleet2#5@y:X' --peer 'acme/quiet#9@y:breaker' > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on --peer alone, with no config" "$(cat "$TMP/ui.err")"; finish; fi
_pass "fleet-ui starts on --peer alone, with no config"
assert_eq "0" "$(wc -l < "$CALLS" | tr -d ' ')" "starting runs no gh: a peer is read when asked for"
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
send() { curl -s -w '\n%{http_code}' -X "$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data "$3" "$BASE$2"; }

# --- /api/fleets -------------------------------------------------------------------------
FLEETS=$(get /api/fleets)
assert_eq "6" "$(printf '%s' "$FLEETS" | js 'b.fleets.length')" "/api/fleets lists the six peers"
assert_eq "true,true,true,true,true,true" "$(printf '%s' "$FLEETS" | js 'b.fleets.map(f => f.peer).join(",")')" "every peer is peer: true"
assert_eq "peer-acme-fleet2-5,peer-acme-fleet2-5-2,peer-acme-quiet-9,peer-acme-fleet2-5-3,peer-acme-fleet2-5-4,peer-acme-quiet-9-2" "$(printf '%s' "$FLEETS" | js 'b.fleets.map(f => f.id).join(",")')" "a peer's id is peer-<owner>-<repo>-<epic>, unique"
assert_eq '["acme/fleet2",5,"x",null]' "$(printf '%s' "$FLEETS" | js '[b.fleets[0].repo, b.fleets[0].epic, b.fleets[0].account, b.fleets[0].coordinators]')" "peer 1: repo, epic, account, coordinators (the account's login)"
assert_eq 'null' "$(printf '%s' "$FLEETS" | js 'JSON.stringify(b.fleets[1].account)')" "peer 2 has no account"
assert_eq '["x","z"]' "$(printf '%s' "$FLEETS" | js 'b.fleets[3].coordinators')" "peer 4 names its coordinators"
assert_eq "0" "$(wc -l < "$CALLS" | tr -d ' ')" "/api/fleets runs no gh"
P1=peer-acme-fleet2-5 P2=peer-acme-fleet2-5-2 P3=peer-acme-quiet-9 P4=peer-acme-fleet2-5-3

# --- peer 1: packages and the newest coordinator summary --------------------------------
R=$(get "/api/fleets/$P1/packages")
assert_eq "Q1.1,Q1.2,Q1.4" "$(printf '%s' "$R" | js 'b.packages.map(p => p.id).join(",")')" "peer 1: the epic's packages, not another epic's"
assert_eq "$P1" "$(printf '%s' "$R" | js 'b.fleet')" "peer 1: the answer names the fleet"
assert_eq "acme/svc#301 MERGED true" "$(printf '%s' "$R" | js '((p) => `${p.pr.repo}#${p.pr.number} ${p.pr.state} ${p.merged}`)(b.packages[0])')" "peer 1: Q1.1's PR is read from its Repo line's repo, and it is merged"
assert_eq "ci-301 true" "$(printf '%s' "$R" | js '((s) => `${s.suite} ${s.current}`)(b.packages[0].stamp)')" "peer 1: Q1.1's last VERIFIED stamp, current at its head"
assert_eq "acme/fleet2#401 ci-401" "$(printf '%s' "$R" | js '((p) => `${p.pr.repo}#${p.pr.number} ${p.stamp.suite}`)(b.packages[2])')" "peer 1: Q1.4's PR in the peer's own repo"
assert_eq "cell:queued a true false false" "$(printf '%s' "$R" | js '((p) => [p.status, p.worker, p.depsMerged, p.launchable, p.session].join(" "))(b.packages[1])')" "peer 1: Q1.2 is queued with its dependency merged, and is never launchable from here"
assert_eq '[{"from":"Q1.1","to":"Q1.2"}]' "$(printf '%s' "$R" | js 'b.edges')" "peer 1: the dependsOn edge"
assert_eq "20261201T110000Z-bbb" "$(printf '%s' "$R" | js 'b.summary.cycleId')" "peer 1: the newest summary from a coordinator; mallory's newer one is not"
assert_eq '{"queued":1,"active":1,"merged":1}' "$(printf '%s' "$R" | js 'b.summary.counts')" "peer 1: the summary's counts"
assert_eq '[{"code":"stale-pr","issue":54},{"code":"budget","issue":null}]' "$(printf '%s' "$R" | js 'b.summary.alarms')" "peer 1: the summary's alarms"
assert_eq '[{"id":"Q1.4","issue":54,"worker":"b"}]' "$(printf '%s' "$R" | js 'b.summary.launched')" "peer 1: the summary's launches"
assert_eq '{"id":9002,"author":"x","at":"2026-12-01T11:00:00Z"}' "$(printf '%s' "$R" | js 'b.summary.comment')" "peer 1: the summary names its comment and author"
assert_eq '["x"]' "$(printf '%s' "$R" | js 'b.coordinators')" "peer 1: coordinators default to the account's own login"

# The token: gh auth token -u x ran with no GH_TOKEN; every other call saw token-x.
assert_eq '[{"argv":["auth","token","-u","x"],"ghToken":null}]' "$(calls 'c.filter(x => x.argv[0] === "auth")')" "peer 1: gh auth token -u x, run with no GH_TOKEN"
assert_eq "token-x" "$(calls '[...new Set(c.filter(x => x.argv[0] !== "auth").map(x => x.ghToken))].join(",")')" "peer 1: every read saw GH_TOKEN=token-x"
assert_contains "$(calls 'c.map(x => x.argv.join(" ")).join("\n")')" "api repos/acme/fleet2/issues/5/comments --paginate" "peer 1: the epic's comments read with gh api, so the author is known"
assert_eq "0" "$(calls 'c.filter(x => !["auth", "api", "issue", "pr"].includes(x.argv[0]) || (x.argv[0] === "issue" || x.argv[0] === "pr") && x.argv[1] !== "list").length')" "peer 1: only reads ran"
assert_eq "$(grep -c '' "$CALLS")" "$(get "/api/fleets/$P1/packages" > /dev/null; grep -c '' "$CALLS")" "peer 1: a second read inside 60 s is served from the cache"
N=$(grep -c '' "$CALLS")
get "/api/fleets/$P1/packages?refresh=1" > /dev/null
assert_ne "$N" "$(grep -c '' "$CALLS")" "peer 1: refresh=1 reads again"

# --- peer 2: no account ------------------------------------------------------------------
: > "$CALLS"
R=$(get "/api/fleets/$P2/packages")
assert_eq "Q1.1,Q1.2,Q1.4" "$(printf '%s' "$R" | js 'b.packages.map(p => p.id).join(",")')" "peer 2: packages served"
assert_eq "null" "$(printf '%s' "$R" | js 'JSON.stringify(b.summary)')" "peer 2: the summaries are x's, not a coordinator's (local-user): summary null"
assert_eq '["local-user"]' "$(printf '%s' "$R" | js 'b.coordinators')" "peer 2: the coordinator is gh's own login"
assert_eq "0" "$(calls 'c.filter(x => x.argv[0] === "auth").length')" "peer 2: no gh auth token"
assert_eq "null" "$(calls '[...new Set(c.map(x => JSON.stringify(x.ghToken)))].join(",")')" "peer 2: no call saw a GH_TOKEN"

# --- peer 3: no summary comment ------------------------------------------------------------
R=$(get "/api/fleets/$P3/packages")
assert_eq "Z1.1" "$(printf '%s' "$R" | js 'b.packages.map(p => p.id).join(",")')" "peer 3: packages served"
assert_eq "null" "$(printf '%s' "$R" | js 'JSON.stringify(b.summary)')" "peer 3: no summary comment: summary null"

# --- peer 4: named coordinators under another account ---------------------------------------
: > "$CALLS"
R=$(get "/api/fleets/$P4/packages")
assert_eq "20261201T110000Z-bbb" "$(printf '%s' "$R" | js 'b.summary.cycleId')" "peer 4: x is a named coordinator: x's newest summary"
assert_eq "token-y" "$(calls '[...new Set(c.filter(x => x.argv[0] !== "auth").map(x => x.ghToken))].join(",")')" "peer 4: every read saw GH_TOKEN=token-y"
assert_eq "0" "$(calls 'c.filter(x => x.argv[0] === "api" && x.argv[1] === "user").length')" "peer 4: named coordinators: no gh api user"

# --- peers 5 and 6: login case, and a summary that does not parse -----------------------------
R=$(get "/api/fleets/peer-acme-fleet2-5-4/packages")
assert_eq "20261201T110000Z-bbb" "$(printf '%s' "$R" | js 'b.summary && b.summary.cycleId')" "peer 5: coordinator X matches login x: logins compare without case"
R=$(get "/api/fleets/peer-acme-quiet-9-2/packages")
assert_eq "Z1.1" "$(printf '%s' "$R" | js 'b.packages.map(p => p.id).join(",")')" "peer 6: a summary that does not parse hides no package"
assert_eq "null" "$(printf '%s' "$R" | js 'JSON.stringify(b.summary)')" "peer 6: summary null"
assert_contains "$(printf '%s' "$R" | js 'b.summaryError')" "comment 9902 by breaker is not JSON" "peer 6: summaryError names the comment"
assert_eq "null" "$(get "/api/fleets/$P1/packages" | js 'JSON.stringify(b.summaryError)')" "peer 1: summaryError null when the summary parses"

# --- every action route: 403 for a peer, and nothing run ------------------------------------
: > "$CALLS"
for route in "POST actions/dry-run {}" "POST actions/cycle {}" 'POST actions/resume {"reason":"go"}' 'POST actions/launch {"issue":52}' 'POST actions/stop {"issue":54,"reason":"halt"}' 'PUT config {"repo":"acme/fleet2"}' "POST actions/resume {}"; do
  read -r method path body <<< "$route"
  OUT=$(send "$method" "/api/fleets/$P1/$path" "$body")
  assert_eq "403" "$(printf '%s' "$OUT" | tail -n 1)" "$method $path on a peer: 403"
  assert_contains "$(printf '%s' "$OUT" | head -n 1)" "read-only" "$method $path on a peer: the error says the peer is read-only"
done
for path in sessions cycles alarms config doctor workers/a; do
  assert_eq "404" "$(code "/api/fleets/$P1/$path")" "GET $path on a peer: 404, a peer has no local state"
done
assert_eq "0" "$(wc -l < "$CALLS" | tr -d ' ')" "the refused routes ran no gh"
if [ -e "$TMP/fleet-ran" ]; then _fail "the refused routes ran no fleet command" "it ran: $(cat "$TMP/fleet-ran")"; else _pass "the refused routes ran no fleet command"; fi
assert_eq "404" "$(code /api/fleets/peer-nowhere/packages)" "an id no fleet has is still a 404"

# --- a read that fails is an error, never an empty peer ----------------------------------------
kill "${PIDS[0]}" 2>/dev/null; wait "${PIDS[0]}" 2>/dev/null
node "$BIN" --port 0 --peer 'acme/missing#1@x' > "$TMP/ui2.out" 2> "$TMP/ui2.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui2.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui2.out" | head -n 1)
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#'); TOKEN=${URL##*#token=}; BASE="http://127.0.0.1:$PORT"
OUT=$(curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE/api/fleets/peer-acme-missing-1/packages")
assert_eq "502" "$(printf '%s' "$OUT" | tail -n 1)" "a peer whose repo cannot be read: 502"
assert_contains "$(printf '%s' "$OUT" | head -n 1)" "acme/missing" "the 502 names the repo"
assert_not_contains "$(printf '%s' "$OUT" | head -n 1)" "token-x" "the 502 does not carry the token"

finish
