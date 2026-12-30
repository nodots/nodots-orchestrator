#!/usr/bin/env bash
# The PR's checks on each package row (A0.1, #585): GET /api/fleets/:id/packages
# answers row.pr.base, row.pr.ci and row.pr.ready, built in src/ui/model.js from
# the head commit's check rollup that src/tracker.js PR_FIELDS adds to the
# batched PRs-by-head query.
#   A. a GitHub fleet (fixtures/ui-pr-checks over the ui fixture fleet): a
#      green, a red, a running and a no-checks PR give the four ci values; a
#      cancelled check is fail; an unknown state is pending; ready is false for
#      a draft, [WIP]: and [BLOCKED]:; the rollup rides on the batched query,
#      so the fleet makes as many gh calls as before the change
#   B. rowsOf on tracker data: the title rule of ready, and rollup shapes
#   C. a Gitea fleet: 200, ci null, and no commit-status request per PR
#   D. a drop fleet: a snapshot from before rows had the fields answers 200
#      with them null; a snapshot that has them keeps them
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE="$(pwd -P)"
FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
MINE="$FLEET/tests/fixtures/ui-pr-checks"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

export FLEET_UI_DIST="$TMP/no-dist"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES FLEET_FORGES FLEET_REAL_GH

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
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
# row <packages json> <id> <expression over p> -- the expression over the row with that id.
row() { printf '%s' "$1" | js "(p => $3)(b.packages.find(p => p.id === '$2'))"; }

# --- A. a GitHub fleet ---------------------------------------------------------------------------
# The ui fixture fleet (repo acme/host, targets acme/api and acme/web), with
# this test's issues and PRs in its copy of the gh stub directories.
FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
cp "$MINE/issues.json" "$FX/gh-root/acme__host/issues.json"
cp "$MINE/prs.json" "$FX/gh-root/acme__web/prs.json"
printf '[]\n' > "$FX/gh-root/acme__api/prs.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
CALLS="$GH_STUB_ROOT/calls.log"
start gh --config "$FX/fleet/fleet.config.json"

: > "$CALLS"
assert_eq "200" "$(code /api/fleets/fleet/packages)" "A: the packages route answers 200"
PK=$(get "/api/fleets/fleet/packages")
assert_eq "C1.1,C1.2,C1.3,C1.4,C1.5,C1.6,C1.7,C1.8" "$(printf '%s' "$PK" | js 'b.packages.map(p => p.id).join(",")')" "A: the fixture's eight packages"

assert_eq '{"repo":"acme/web","number":301,"head":"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1","state":"OPEN","isDraft":false,"url":"https://example.invalid/acme/web/pull/301","base":"development","ci":{"state":"SUCCESS","pass":6,"fail":0,"pending":0},"ready":true}' \
  "$(row "$PK" C1.1 'p.pr')" "A: a green PR: the whole pr object, with base, ci and ready (skipped and neutral count as pass)"
assert_eq '{"state":"FAILURE","pass":2,"fail":2,"pending":0}' "$(row "$PK" C1.2 'p.pr.ci')" "A: a red PR: a failed check run and an errored status are fail"
assert_eq '{"state":"PENDING","pass":1,"fail":0,"pending":3}' "$(row "$PK" C1.3 'p.pr.ci')" "A: a running PR: in-progress, queued and pending are pending"
assert_eq 'null' "$(row "$PK" C1.4 'p.pr.ci')" "A: a PR with no checks: ci is null"
assert_eq '{"state":"FAILURE","pass":1,"fail":3,"pending":0}' "$(row "$PK" C1.5 'p.pr.ci')" "A: cancelled, timed-out and action-required checks are fail"
assert_eq '{"state":"SUCCESS","pass":1,"fail":0,"pending":3}' "$(row "$PK" C1.6 'p.pr.ci')" "A: a state the map does not name is pending, never pass"
assert_eq 'null' "$(row "$PK" C1.8 'p.pr')" "A: a package with no PR: pr is null"

assert_eq "true true" "$(row "$PK" C1.1 'p.pr.ready') $(row "$PK" C1.2 'p.pr.ready')" "A: ready is true for a [READY]: PR that is no draft, whatever its checks"
assert_eq "false" "$(row "$PK" C1.3 'p.pr.ready')" "A: ready is false for [WIP]:"
assert_eq "false" "$(row "$PK" C1.4 'p.pr.ready')" "A: ready is false for [BLOCKED]:"
assert_eq 'true false {"state":"SUCCESS","pass":2,"fail":0,"pending":0}' "$(row "$PK" C1.7 '[p.pr.isDraft, p.pr.ready, JSON.stringify(p.pr.ci)].join(" ")')" "A: ready is false for a draft titled [READY]:, green or not"
assert_eq "development main" "$(row "$PK" C1.1 'p.pr.base') $(row "$PK" C1.2 'p.pr.base')" "A: base is the branch the PR targets"

# The gh calls of one packages read: the count before the change, six. One
# issue list, one PR query per target, one comment query, one activity query
# per repo with something to date.
N=$(wc -l < "$CALLS" | tr -d ' ')
assert_eq "6" "$N" "A: the fleet makes as many gh calls as before the change ($(tr '\n' ' ' < "$CALLS" | head -c 600))"
# calls <expression over c, the calls.log lines as argv arrays> -- print the expression.
calls() { node -e "const c = require('fs').readFileSync('$CALLS', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); const v = ($1); console.log(typeof v === 'string' ? v : JSON.stringify(v));" 2>&1; }
assert_eq "2" "$(calls 'c.filter(a => a.some(x => /pullRequests\(headRefName:/.test(x) && /statusCheckRollup/.test(x))).length')" "A: the rollup rides on the PRs-by-head query, one per target"
assert_eq "0" "$(calls 'c.filter(a => a[0] === "pr" || a[0] === "run" || a.some(x => /check-runs|\/status(es)?\b/.test(x))).length')" "A: no call per PR: no gh pr, no gh run, no status endpoint"
assert_eq "1 3" "$(node -e "
  const { pullsByHeadArgs } = require('$FLEET/src/tracker');
  const args = pullsByHeadArgs('acme/web', ['a', 'b', 'c']);
  const q = args.filter(x => x.startsWith('query='));
  console.log(q.length, (q[0].match(/statusCheckRollup\{state contexts\(first:1\)\{checkRunCountsByState\{state count\} statusContextCountsByState\{state count\}\}\}/g) || []).length);
" 2>&1)" "A: three branches are one query, with the rollup's state and counts asked for on each"

# --- B. rowsOf on tracker data ---------------------------------------------------------------------
# prs <pulls json> <expression over p, each row's pr> -- rowsOf for acme/host issues 7.. on feat/f7..
prs() {
  node -e "
    const { rowsOf } = require('$FLEET/src/ui/model');
    const body = n => '**Part of** #1\n\n### SCOPE.json\n\`\`\`json\n{\"feature\":\"f' + n + '\",\"project\":\"p\",\"branch\":\"feat/f' + n + '\",\"baseBranch\":\"main\",\"allowedPaths\":[\"a/**\"],\"forbiddenPaths\":[],\"dependsOn\":[]}\n\`\`\`\n';
    const given = JSON.parse(process.argv[1]);
    const pulls = given.map((p, i) => ({ repo: 'acme/web', number: 70 + i, state: 'OPEN', headRefName: 'feat/f' + (7 + i), headRefOid: 'f'.repeat(40), isDraft: false, url: 'u', title: 't', ...p }));
    const data = { issues: given.map((_, i) => ({ number: 7 + i, title: 'F' + (7 + i) + ' t', state: 'OPEN', labels: ['cell:queued'], body: body(7 + i) })), pulls, comments: {} };
    const { rows } = rowsOf(data, { stampMod: { STAMP: /^VERIFIED: (\S+) @ ([0-9a-f]{40})\$/ }, ownedIds: [], sessions: {}, tracker: { repo: 'acme/host' } });
    console.log(rows.map(r => JSON.stringify((p => $2)(r.pr))).join(' '));
  " "$1" 2>&1
}
assert_eq 'true false false false false false false' \
  "$(prs '[{"title":"[READY]: A0.1 x"},{"title":"[READY] no colon"},{"title":" [READY]: leading space"},{"title":"[ready]: lower case"},{"title":"[VERIFY]: x"},{"title":"x [READY]: later"},{"title":"[READY]: x","isDraft":true}]' 'p.ready')" \
  "B: ready is the title starting [READY]: and the PR not a draft, nothing looser"
assert_eq 'false' "$(prs '[{}]' 'p.ready')" "B: ready is a boolean on a PR whose title holds no prefix"
ROLL='{"commits":{"nodes":[{"commit":{"statusCheckRollup":%s}}]}}'
assert_eq 'null null null null' \
  "$(prs "[{},{\"commits\":{\"nodes\":[]}},$(printf "$ROLL" null),{\"commits\":null}]" 'p.ci')" \
  "B: no commits field (Gitea, an older read), no commit, no rollup: ci is null"
assert_eq '{"state":"EXPECTED","pass":0,"fail":0,"pending":2}' \
  "$(prs "[$(printf "$ROLL" '{"state":"EXPECTED","contexts":{"checkRunCountsByState":[{"state":"WAITING","count":1}],"statusContextCountsByState":[{"state":"EXPECTED","count":1}]}}')]" 'p.ci')" \
  "B: waiting and expected are pending"
assert_eq '{"state":"FAILURE","pass":0,"fail":2,"pending":1}' \
  "$(prs "[$(printf "$ROLL" '{"state":"FAILURE","contexts":{"checkRunCountsByState":[{"state":"STARTUP_FAILURE","count":1},{"state":"STALE","count":1},{"state":"COMPLETED","count":1}],"statusContextCountsByState":[]}}')]" 'p.ci')" \
  "B: startup-failure and stale are fail; completed with no conclusion is not named, so pending"
assert_eq '{"state":"PENDING","pass":0,"fail":0,"pending":0}' \
  "$(prs "[$(printf "$ROLL" '{"state":"PENDING"}')]" 'p.ci')" \
  "B: a rollup with a state and no counts keeps its state"
assert_eq '"main" null' "$(prs '[{"baseRefName":"main"},{}]' 'p.base')" "B: base is baseRefName, null when the read has none"

# --- C. a Gitea fleet ------------------------------------------------------------------------------
export GITEA_STUB_DIR="$TMP/gitea"; mkdir -p "$GITEA_STUB_DIR"
node - "$GITEA_STUB_DIR/state.json" <<'JS'
const fs = require('fs');
const body = (epic, branch) => `**Part of** #${epic} · **Phase 1 · x** · **Repo:** \`acme/prog\`\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ branch, allowedPaths: ['src/**'], execution: { model: 'cheapest', verifiedBy: 'true' } })}\n\`\`\`\n`;
const names = ['epic', 'agent-ready', 'cell:queued', 'cell:active', 'cell:awaiting-review', 'cell:blocked', 'cell:merged', 'cell:contract-change', 'worker:a'];
fs.writeFileSync(process.argv[2], JSON.stringify({ token: 'tok-1', login: 'coordinator', repos: { 'acme/prog': {
  default_branch: 'main', labels: names.map((name, i) => ({ id: i + 1, name })),
  issues: [
    { number: 1, title: 'Epic: program G', body: '', state: 'open', labels: ['epic'] },
    { number: 2, title: 'G1.1 Hello', body: body(1, 'feat/g1-1'), state: 'open', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
  ],
  pulls: [
    { number: 10, title: '[READY]: G1.1', body: 'Closes #2', state: 'open', merged: false, head: { ref: 'feat/g1-1', sha: 'd'.repeat(40) }, base: { ref: 'main' }, mergeable: true },
  ],
  comments: {}, timeline: {},
  statuses: { ['d'.repeat(40)]: [{ context: 'ci / test', status: 'success' }] },
  branches: ['main', 'feat/g1-1'], files: {}, workflows: [{ state: 'active' }], runs: [],
} } }, null, 2));
JS
node "$HERE/stubs/gitea-server.js" > "$TMP/gitea.out" 2>&1 &
PIDS+=("$!")
for _ in $(seq 1 50); do grep -q '^listening' "$TMP/gitea.out" && break; sleep 0.1; done
GURL="http://127.0.0.1:$(awk '/^listening/ {print $2}' "$TMP/gitea.out")"
mkdir -p "$TMP/gt"
git init -q -b main "$TMP/gt/clone"
cat > "$TMP/gt/gitea.config.json" <<JSON
{ "repo": "acme/prog", "epic": 1, "forge": { "type": "gitea", "url": "$GURL" },
  "targets": [{ "repo": "acme/prog", "localPath": "$TMP/gt/clone", "defaultBranch": "main", "forge": { "type": "gitea", "url": "$GURL" } }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/gt/worktrees", "stateDir": "$TMP/gt/state" }
JSON
printf '#!/bin/sh\necho "$@" >> "%s"\nexit 1\n' "$TMP/gt/realgh.log" > "$TMP/gt/realgh"; chmod 755 "$TMP/gt/realgh"
: > "$TMP/gt/realgh.log"
GH_BIN="$TMP/gt/realgh" FLEET_GITEA_TOKEN=tok-1 start gitea --config "$TMP/gt/gitea.config.json"
: > "$GITEA_STUB_DIR/requests.log"
R=$(curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE/api/fleets/gitea/packages")
GPK=${R%$'\n'*}
assert_eq "200" "${R##*$'\n'}" "C: a Gitea fleet's packages answer 200 ($(printf '%s' "$GPK" | head -c 300))"
assert_eq '10 "main" null true' "$(row "$GPK" G1.1 '[p.pr.number, JSON.stringify(p.pr.base), JSON.stringify(p.pr.ci), p.pr.ready].join(" ")')" "C: a Gitea PR: base and ready, and ci null"
assert_nonempty "$(grep 'pulls' "$GITEA_STUB_DIR/requests.log")" "C: the PR was read from Gitea"
assert_empty "$(grep -E '/commits/[0-9a-f]+/status' "$GITEA_STUB_DIR/requests.log")" "C: no commit-status request per PR"
assert_empty "$(cat "$TMP/gt/realgh.log")" "C: no call to gh"

# --- D. a drop fleet -------------------------------------------------------------------------------
SNAP="$FLEET/tests/fixtures/ui-drop/valid/snapshot.json"
assert_eq "0" "$(grep -c '"ci"\|"ready"\|"base"' "$SNAP")" "D: the fixture snapshot is from before rows had the fields"
start drop --drop "$FLEET/tests/fixtures/ui-drop/valid#lab"
assert_eq "200" "$(code /api/fleets/drop-lab/packages)" "D: a snapshot without the fields answers 200"
DPK=$(get "/api/fleets/drop-lab/packages")
assert_eq "2" "$(printf '%s' "$DPK" | js 'b.packages.filter(p => p.pr).length')" "D: the snapshot has two rows with a PR"
assert_eq "true" "$(printf '%s' "$DPK" | js 'b.packages.filter(p => p.pr).every(p => p.pr.ci === null && p.pr.ready === null && p.pr.base === null)')" "D: their ci, ready and base are null: not known here, never made up"
assert_eq "6,7" "$(printf '%s' "$DPK" | js 'b.packages.filter(p => p.pr).map(p => p.pr.number).join(",")')" "D: the rest of each pr is the snapshot's"
assert_eq "true" "$(printf '%s' "$DPK" | js 'b.packages.filter(p => !p.pr).every(p => p.pr === null)')" "D: a row with no PR keeps pr null"
mkdir -p "$TMP/drop-ci"
node -e "
  const fs = require('fs');
  const s = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  for (const r of s.packages.packages) if (r.pr) Object.assign(r.pr, { base: 'development', ci: { state: 'FAILURE', pass: 4, fail: 1, pending: 0 }, ready: true });
  fs.writeFileSync(process.argv[2], JSON.stringify(s));
" "$SNAP" "$TMP/drop-ci/snapshot.json"
start drop2 --drop "$TMP/drop-ci#lab2"
DPK=$(get "/api/fleets/drop-lab2/packages")
assert_eq 'development {"state":"FAILURE","pass":4,"fail":1,"pending":0} true' "$(printf '%s' "$DPK" | js '(p => [p.pr.base, JSON.stringify(p.pr.ci), p.pr.ready].join(" "))(b.packages.find(p => p.pr && p.pr.number === 7))')" "D: a snapshot row that has the fields keeps them"

finish
