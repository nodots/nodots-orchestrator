#!/usr/bin/env bash
# Fixture test for the fleet-ui read API (U0.3): src/ui/model.js, the five routes
# under src/ui/routes/, the fixture fleet in fixtures/ui/ and its gh wrapper.
# The server runs on the fixture config with the wrapper as gh; no network.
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
# A throw prints "js error: <message>", so the assertion that reads it fails on its own terms.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

# --- the fixture fleet ------------------------------------------------------------
FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
ROOT="$FX/fleet"
CFG="$ROOT/fleet.config.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
CALLS="$GH_STUB_ROOT/calls.log"

assert_eq "feat/p1-2" "$(git -C "$ROOT/worktrees/api-p1-2" rev-parse --abbrev-ref HEAD 2>&1)" "worker a's worktree is on feat/p1-2"
assert_contains "$(git -C "$ROOT/api" worktree list 2>&1)" "$ROOT/worktrees/api-p1-2" "the worktree was made with git worktree add on the acme/api clone"
assert_eq '{"a":"local","b":"local","jack":"external"} [] ["a","b"]' \
  "$(node -e "const c = require('$FLEET/src/config').loadConfig('$CFG'); console.log(JSON.stringify(Object.fromEntries(Object.entries(c.workers).map(([k, w]) => [k, w.mode]))), JSON.stringify(c.coordinators), JSON.stringify(c.ownedIds))")" \
  "the fixture config: workers a, b local and jack external, no coordinators"
STATE=$(cat "$ROOT/state/state.json")
assert_eq "running $$ closed" "$(printf '%s' "$STATE" | js 'b.sessions[12].worker + "" === "a" && [b.sessions[12].status, b.sessions[12].pid, b.sessions[13].status].join(" ")')" "state.json: a live session for a (the caller's pid), a closed one for b"
assert_eq "b" "$(printf '%s' "$STATE" | js 'b.sessions[13].worker')" "state.json: the closed session is worker b's"
assert_eq "$ROOT/worktrees/api-p1-2" "$(printf '%s' "$STATE" | js 'b.sessions[12].worktree')" "state.json: @ROOT@ is replaced by the fixture's path"
assert_nonempty "$(printf '%s' "$STATE" | js 'b.latched && b.latched.reason || ""')" "state.json: a latched record with a reason"
assert_eq "3" "$(printf '%s' "$STATE" | js 'Object.keys(b.dispatches).length')" "state.json: a dispatch history"
assert_eq "5" "$(ls "$ROOT/state/cycles" | grep -c '\.json$')" "five cycle records"
assert_file "$ROOT/state/logs/12-1.log" "logs/12-1.log for worker a's session"
assert_ne "0" "$(bash "$FIX/setup.sh" "$FX" 2>/dev/null; echo $?)" "setup.sh refuses a destination that is not empty"

# --- the gh wrapper ------------------------------------------------------------------
assert_eq "token-x" "$("$GH_BIN" auth token -u x)" "gh auth token -u x answers token-x"
assert_eq "token-someone" "$("$GH_BIN" auth token -u someone)" "gh auth token -u someone answers token-someone"
HOST_ISSUES=$("$GH_BIN" issue list --repo acme/host --state all --json number | js 'b.map(i => i.number).join(",")')
API_ISSUES=$("$GH_BIN" issue list --repo acme/api --state all --json number | js 'b.map(i => i.number).join(",")')
WEB_ISSUES=$("$GH_BIN" issue list --repo acme/web --state all --json number | js 'b.map(i => i.number).join(",")')
assert_eq "1,11,12,13,14,15,16,17,18,19,20,21,22,30" "$HOST_ISSUES" "acme/host behind the wrapper returns its own issues"
assert_eq "501" "$API_ISSUES" "acme/api behind the wrapper returns its own issues"
assert_eq "601" "$WEB_ISSUES" "acme/web behind the wrapper returns its own issues"
assert_eq "201,202" "$("$GH_BIN" pr list --repo=acme/web --json number | js 'b.map(p => p.number).join(",")')" "--repo=<owner/repo> routes too"
assert_contains "$("$GH_BIN" api repos/acme/web/issues/201/comments --paginate --jq '.[] | {id, body, created_at} | @json')" "web-ci-81" "a gh api repos/<owner>/<repo>/... call routes by its path"
assert_ne "0" "$("$GH_BIN" issue list --repo acme/nowhere >/dev/null 2>&1; echo $?)" "a repo with no stub directory fails, never answers from another repo"
assert_ne "0" "$("$GH_BIN" issue list --repo ../acme__host >/dev/null 2>&1; echo $?)" "a --repo that is not owner/repo is refused"
assert_contains "$(cat "$CALLS")" '["auth","token","-u","x"]' "calls.log records each call's argv"
assert_eq "9" "$(wc -l < "$CALLS" | tr -d ' ')" "calls.log has one line per call"

# --- the server on the fixture ---------------------------------------------------------
: > "$CALLS"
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

# --- /api/fleets --------------------------------------------------------------------------
FLEETS=$(get /api/fleets)
assert_eq "1" "$(printf '%s' "$FLEETS" | js 'b.fleets.length')" "/api/fleets lists the one fleet"
ID=$(printf '%s' "$FLEETS" | js 'b.fleets[0].id')
assert_eq "fleet" "$ID" "the fleet's id is its config file's name, without .config.json"
assert_eq "acme/host 1 acme/api,acme/web $CFG" "$(printf '%s' "$FLEETS" | js '[b.fleets[0].repo, b.fleets[0].epic, b.fleets[0].targets.join(","), b.fleets[0].file].join(" ")')" "/api/fleets: repo, epic, targets and config file"
assert_eq '{"a":"local","b":"local","jack":"external"}' "$(printf '%s' "$FLEETS" | js 'b.fleets[0].workers')" "/api/fleets: each worker's mode"
assert_eq "404" "$(code /api/fleets/nope/packages)" "an unknown fleet id: 404"
assert_eq "fleet-2,fleet,fleet-3,fleet-2-2" "$(node -e "console.log(require('$FLEET/src/ui/model').fleetIds(['x/fleet-2.config.json', 'a/fleet.config.json', 'b/fleet.config.json', 'y/fleet-2.json'].map(file => ({ file }))).join(','))")" "fleet ids stay unique when a suffixed id is already a config's name"
assert_eq "0" "$(wc -l < "$CALLS" | tr -d ' ')" "/api/fleets makes no tracker call"

# --- /api/fleets/:id/packages ----------------------------------------------------------------
PK=$(get "/api/fleets/$ID/packages")
row() { printf '%s' "$PK" | js "(p => $2)(b.packages.find(p => p.id === '$1'))"; }
assert_eq "P1.1,P1.2,P1.3,P1.4,P1.5,P1.6,P1.7,P1.8,P1.9,P1.10,P1.11,P1.12" "$(printf '%s' "$PK" | js 'b.packages.map(p => p.id).join(",")')" "packages: every package of the epic, and only the epic's (not #1, not Q9.1 of epic #2)"
assert_eq "P1.4" "$(printf '%s' "$PK" | js 'b.packages.filter(p => p.launchable === true).map(p => p.id).join(",")')" "packages: the one launchable package is the only one with launchable: true"
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.every(p => typeof p.launchable === "boolean" && typeof p.depsMerged === "boolean")')" "packages: launchable and depsMerged are booleans on every row"
assert_eq '14 P1.4 Search cell:queued b feat/p1-4 ["feat/p1-1"] true' "$(row P1.4 '[p.issue, p.title, p.status, p.worker, p.branch, JSON.stringify(p.dependsOn), p.depsMerged].join(" ")')" "P1.4: issue, title, status, worker, branch, dependsOn, depsMerged"
assert_eq "cell:awaiting-review b" "$(row P1.3 '[p.status, p.worker].join(" ")')" "P1.3: status and worker"
assert_eq '{"repo":"acme/web","number":201,"head":"2222222222222222222222222222222222222222","state":"OPEN","isDraft":false,"url":"https://example.invalid/acme/web/pull/201","ci":{"state":"PENDING","pass":2,"fail":1,"pending":1}}' "$(row P1.3 'p.pr')" "P1.3: its PR, matched by head branch, with the head sha and its CI rollup (check runs and commit statuses counted)"
assert_eq "null" "$(row P1.8 'JSON.stringify(p.pr.ci)')" "P1.8: a PR with no check rollup: ci null"
assert_eq '{"suite":"web-ci-81","sha":"2222222222222222222222222222222222222222","current":true}' "$(row P1.3 'p.stamp')" "P1.3: the last VERIFIED stamp, current at the head"
assert_eq "101 MERGED api-ci-412 true" "$(row P1.1 '[p.pr.number, p.pr.state, p.stamp.suite, p.merged].join(" ")')" "P1.1: the newest PR on its branch (101, not the closed 99), its stamp, merged"
assert_eq "null null" "$(row P1.2 '[JSON.stringify(p.pr), JSON.stringify(p.stamp)].join(" ")')" "P1.2: no PR and no stamp"
assert_eq "Phase 2 · Features" "$(row P1.5 'p.phase')" "P1.5: the phase line"
assert_eq "false null" "$(row P1.7 '[p.launchable, JSON.stringify(p.worker)].join(" ")')" "P1.7: no worker label, not launchable"
assert_eq "false false" "$(row P1.5 '[p.depsMerged, p.launchable].join(" ")')" "P1.5: queued for owned worker a, but its dependency is not merged"
assert_eq "true false jack" "$(row P1.6 '[p.depsMerged, p.launchable, p.worker].join(" ")')" "P1.6: queued, deps merged, but worker jack is external"
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.every(p => p.package === true)')" "packages: every fixture row is a package (a SCOPE.json block or a cell: label)"
ROWS=$(FLEET="$FLEET" node <<'JS'
const { rowsOf } = require(process.env.FLEET + '/src/ui/model');
const issue = (number, labels, body) => ({ number, title: `X${number} t`, state: 'OPEN', labels, body });
const fence = '`'.repeat(3);
const data = { pulls: [], comments: {}, issues: [
  issue(1, ['admin'], 'a gate, no scope'),
  issue(2, ['cell:queued'], 'labelled, no scope'),
  issue(3, [], '## SCOPE.json\nnone here'),
  issue(4, [], `${fence}json\n{"branch":"feat/x"}\n${fence}`),
] };
const { rows } = rowsOf(data, { stampMod: { STAMP: /x^/ }, ownedIds: [], sessions: {} });
console.log(rows.map(r => r.package).join(' '));
JS
)
assert_eq "false true true true" "$ROWS" "rowsOf: an issue with no cell: label and no SCOPE.json is not a package; a label, a SCOPE.json heading or a block makes one"
assert_eq "false" "$(row P1.2 'p.launchable')" "P1.2: has a session, not launchable"
assert_eq "false false true" "$(row P1.9 '[p.depsMerged, p.launchable, p.problems.length > 0].join(" ")')" "P1.9: queued for owned worker a, but a SCOPE.json that does not parse: depsMerged and launchable false, the problem named"
# One package per launch-predicate clause, each failing only that clause.
assert_eq "OPEN cell:queued a null true true false" "$(row P1.10 '[p.state, p.status, p.worker, JSON.stringify(p.pr), p.depsMerged, p.session, p.launchable].join(" ")')" "P1.10: open, queued, owned, no PR, deps merged, but a session: not launchable"
assert_eq "CLOSED cell:queued a null true false false" "$(row P1.11 '[p.state, p.status, p.worker, JSON.stringify(p.pr), p.depsMerged, p.session, p.launchable].join(" ")')" "P1.11: queued, owned, no PR or session, deps merged, but closed: not launchable"
assert_eq "OPEN cell:blocked b null true false false" "$(row P1.12 '[p.state, p.status, p.worker, JSON.stringify(p.pr), p.depsMerged, p.session, p.launchable].join(" ")')" "P1.12: open, owned, no PR or session, deps merged, but cell:blocked, not cell:queued: not launchable"
assert_eq '202 true {"suite":"web-ci-90","sha":"7777777777777777777777777777777777777777","current":false}' "$(row P1.8 '[p.pr.number, p.pr.isDraft, JSON.stringify(p.stamp)].join(" ")')" "P1.8: a draft PR whose last stamp names an older sha: current false"
assert_eq '[{"branch":"feat/p1-3","id":"P1.3","issue":13,"merged":false},{"branch":"feat/p1-5","id":"P1.5","issue":15,"merged":false}]' "$(row P1.7 'p.deps')" "P1.7: its dependsOn branches mapped to package ids"
EDGES=$(printf '%s' "$PK" | js 'b.edges.map(e => e.from + ">" + e.to).sort().join(",")')
assert_eq "P1.1>P1.10,P1.1>P1.11,P1.1>P1.12,P1.1>P1.2,P1.1>P1.3,P1.1>P1.4,P1.1>P1.6,P1.2>P1.5,P1.3>P1.7,P1.5>P1.7,P1.7>P1.8" "$EDGES" "packages: the dependency edges, package id to package id"
# critical-path.json is the longest chain of unmerged packages along those edges.
CHAIN=$(printf '%s' "$PK" | js '(() => {
  const un = new Set(b.packages.filter(p => !p.merged).map(p => p.id));
  const next = id => b.edges.filter(e => e.from === id && un.has(e.to)).map(e => e.to);
  const pick = chains => chains.reduce((best, c) => (c.length > best.length ? c : best), []);
  const longest = id => [id, ...pick(next(id).map(longest))];
  return pick([...un].map(longest)).join(",");
})()')
assert_eq "$CHAIN" "$(js 'b.chain.join(",")' < "$FIX/critical-path.json")" "critical-path.json holds the longest unmerged chain of the fixture's edges ($CHAIN)"

# --- PR comments: one batched query per repo, not one call per PR ---------------------------
assert_eq "0" "$(grep -c '/comments"' "$CALLS")" "packages: no per-PR comments call"
assert_eq "$(grep -c 'pullRequest(number:' "$CALLS")" "$(grep 'pullRequest(number:' "$CALLS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=new Set();for(const l of s.split("\n").filter(Boolean)){const a=JSON.parse(l);r.add(a.find(x=>x.startsWith("owner="))+"/"+a.find(x=>x.startsWith("name=")))}console.log(r.size)})')" "packages: one comment query per repo"
assert_ne "0" "$(grep -c 'pullRequest(number:' "$CALLS")" "packages: the comments are read"

# --- the 30 s cache ------------------------------------------------------------------------
N1=$(wc -l < "$CALLS" | tr -d ' ')
assert_ne "0" "$N1" "the first packages request reads the tracker"
get "/api/fleets/$ID/packages" > /dev/null
assert_eq "$N1" "$(wc -l < "$CALLS" | tr -d ' ')" "a second request inside 30 s adds no line to calls.log"
assert_eq "P1.4" "$(get "/api/fleets/$ID/packages?refresh=1" | js 'b.packages.filter(p => p.launchable).map(p => p.id).join(",")')" "?refresh=1 answers the same packages"
N2=$(wc -l < "$CALLS" | tr -d ' ')
assert_eq "true" "$([ "$N2" -gt "$N1" ] && echo true || echo false)" "?refresh=1 drops the cache: calls.log grows ($N1 -> $N2)"
# The expiry, on a model with a fake clock: a read at 29 999 ms is a hit, one at 30 000 ms reads again.
assert_eq "0 true" "$(node -e "
  const fs = require('fs');
  const { loadConfig } = require('$FLEET/src/config');
  const { createModel } = require('$FLEET/src/ui/model');
  let t = 1000000;
  const m = createModel({ now: () => t });
  const f = m.fleetById([{ file: '$CFG', config: loadConfig('$CFG') }], 'fleet');
  const n = () => fs.readFileSync('$CALLS', 'utf8').split('\n').filter(Boolean).length;
  (async () => {
    await m.packages(f); const a = n();
    t += 29999; await m.packages(f); const b = n();
    t += 1; await m.packages(f); const c = n();
    console.log(b - a, c > b);
  })();
" 2>&1)" "the cache: a hit at 29 999 ms adds no call, a read at 30 000 ms adds calls"

# --- /api/fleets/:id/sessions --------------------------------------------------------------
SS=$(get "/api/fleets/$ID/sessions")
STATUS=$(node "$FLEET/bin/fleet.js" status --json --config "$CFG")
assert_eq "$(printf '%s' "$STATUS" | js 'b')" "$(printf '%s' "$SS" | js 'b')" "sessions is the fleet status --json view"
assert_eq "12:true 13:false 20:false" "$(printf '%s' "$SS" | js 'b.sessions.map(s => s.issue + ":" + s.alive).join(" ")')" "sessions: a's session is alive, b's is not"
assert_nonempty "$(printf '%s' "$SS" | js 'b.latched.reason')" "sessions: the latched reason"

# --- /api/fleets/:id/cycles ---------------------------------------------------------------
assert_eq "20261128T080000Z-0005,20261127T080000Z-0004" "$(get "/api/fleets/$ID/cycles?limit=2" | js 'b.cycles.map(c => c.cycleId).join(",")')" "cycles?limit=2 returns the two newest records, newest first"
assert_eq "5" "$(get "/api/fleets/$ID/cycles" | js 'b.cycles.length')" "cycles without a limit returns every record"
assert_eq "400" "$(code "/api/fleets/$ID/cycles?limit=0")" "cycles?limit=0: 400"
assert_eq "400" "$(code "/api/fleets/$ID/cycles?limit=two")" "cycles?limit=two: 400"

# --- /api/fleets/:id/alarms -----------------------------------------------------------------
AL=$(get "/api/fleets/$ID/alarms")
assert_eq "20261128T080000Z-0005" "$(printf '%s' "$AL" | js 'b.newest')" "alarms: judged against the newest record"
assert_eq "escalation-cap#13@20261127T080000Z-0004,latched#@20261128T080000Z-0005,unlaunchable#18@20261125T080000Z-0002" \
  "$(printf '%s' "$AL" | js 'b.open.map(a => a.code + "#" + (a.issue ?? "") + "@" + a.firstSeen).sort().join(",")')" \
  "alarms: each alarm in the newest record is open, with the first cycle it appeared in"
assert_eq "pulls-failed#@20261124T080000Z-0001,wip-cap#14@20261125T080000Z-0002,worker-vanished#12@20261126T080000Z-0003" \
  "$(printf '%s' "$AL" | js 'b.resolved.map(a => a.code + "#" + (a.issue ?? "") + "@" + a.lastSeen).sort().join(",")')" \
  "alarms: one only in older records is resolved, with the last cycle it appeared in"
assert_eq "20261124T080000Z-0001" "$(printf '%s' "$AL" | js 'b.resolved.find(a => a.code === "wip-cap").firstSeen')" "alarms: a resolved alarm keeps its first cycle"

# --- every route needs the token --------------------------------------------------------------
for r in /api/fleets "/api/fleets/$ID/packages" "/api/fleets/$ID/sessions" "/api/fleets/$ID/cycles" "/api/fleets/$ID/alarms"; do
  assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE$r")" "$r without the token: 401"
  assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer wrong" "$BASE$r")" "$r with a wrong token: 401"
done

# --- no tracker write ---------------------------------------------------------------------
for r in /api/fleets "/api/fleets/$ID/packages?refresh=1" "/api/fleets/$ID/sessions" "/api/fleets/$ID/cycles" "/api/fleets/$ID/alarms"; do get "$r" > /dev/null; done
WRITES=$(cat "$GH_STUB_ROOT"/*/writes.log "$GH_STUB_ROOT/writes.log" 2>/dev/null)
assert_empty "$WRITES" "no tracker write: every stub writes.log is empty after every route"
assert_not_contains "$(cat "$CALLS")" '"edit"' "calls.log holds no edit"
assert_not_contains "$(cat "$CALLS")" '"comment"' "calls.log holds no comment"
assert_not_contains "$(cat "$CALLS")" '"merge"' "calls.log holds no merge"

# --- a tracker read that fails is an error, never an empty fleet -----------------------------
mv "$GH_STUB_ROOT/acme__web" "$GH_STUB_ROOT/acme__web.off"
assert_eq "502" "$(code "/api/fleets/$ID/packages?refresh=1")" "a failed PR list: packages is 502"
assert_contains "$(get "/api/fleets/$ID/packages?refresh=1")" "acme/web" "the 502 names the repo whose read failed"
mv "$GH_STUB_ROOT/acme__web.off" "$GH_STUB_ROOT/acme__web"

finish
