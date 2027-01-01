#!/usr/bin/env bash
# The PR actions of the Now view (A1.1, #594): src/ui/routes/pr-actions.js.
#   POST /api/fleets/:id/actions/merge         { issue, head }  gh pr merge --merge --match-head-commit <head>
#   POST /api/fleets/:id/actions/rerun-checks  { issue, head }  gh run rerun --failed, per failed run of the head
# On the ui fixture fleet (repo acme/host, target acme/web) with fourteen
# packages whose PRs are built below, behind the gh stub (tests/stubs/gh.js).
#   A. a green PR is merged with --match-head-commit; a head with 60 runs, over
#      4096 characters of JSON, has each failed run rerun; runs that are not
#      JSON are a 502; a run gh refuses to rerun is a failed action, logged
#   B. refusals, each with its reason and no write at the stub: red, running,
#      draft, not [READY]:, closed, no checks, a moved head, another base, a
#      live worker, a review or lab outstanding, a bad issue or head
#   C. a second action while one runs is a 409; each run is one line in
#      ui-actions.jsonl and a refusal logs none
#   E. the PR is read fresh (isCrossRepository, headRefOid): a fork's PR, a failed
#      read, a read that is not JSON, no isCrossRepository and a moved head are
#      each refused for both routes, with no write
#   D. a Gitea PR is a 409 that names the forge, and gh is not called
# A peer's 403 for both routes is counted in gate-u3-fleets and gate-lv0-drop.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE="$(pwd -P)"
FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

export FLEET_UI_DIST="$TMP/no-dist"
unset GH_TOKEN GITHUB_TOKEN FLEET_CONFIG FLEET_DROP_STALE_MINUTES FLEET_FORGES FLEET_REAL_GH

# --- the fixture: issues and PRs for acme/web, in the ui fixture fleet's stub directories ----------
FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
WEB="$FX/gh-root/acme__web"
node - "$FX/gh-root/acme__host/issues.json" "$WEB/prs.json" "$WEB/runs.json" <<'JS'
const fs = require('fs');
const [issuesFile, prsFile, runsFile] = process.argv.slice(2);
const roll = (state, runs) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { checkRunCountsByState: runs, statusContextCountsByState: [] } } } }] });
const green = roll('SUCCESS', [{ state: 'SUCCESS', count: 3 }]);
const red = roll('FAILURE', [{ state: 'SUCCESS', count: 2 }, { state: 'FAILURE', count: 1 }]);
const running = roll('PENDING', [{ state: 'SUCCESS', count: 1 }, { state: 'IN_PROGRESS', count: 1 }]);
const none = { nodes: [{ commit: { statusCheckRollup: null } }] };
// issue, title, label, PR number, PR title, state, draft, base, checks
const rows = [
  [51, 'G1.1 Green', 'cell:awaiting-review', 401, '[READY]: G1.1', 'OPEN', false, null, green],
  [52, 'G1.2 Red', 'cell:awaiting-review', 402, '[READY]: G1.2', 'OPEN', false, null, red],
  [53, 'G1.3 Running', 'cell:awaiting-review', 403, '[READY]: G1.3', 'OPEN', false, null, running],
  [54, 'G1.4 Draft', 'cell:active', 404, '[READY]: G1.4', 'OPEN', true, null, green],
  [55, 'G1.5 Closed', 'cell:awaiting-review', 405, '[READY]: G1.5', 'CLOSED', false, null, green],
  [56, 'G1.6 No checks', 'cell:awaiting-review', 406, '[READY]: G1.6', 'OPEN', false, null, none],
  [57, 'G1.7 Other base', 'cell:awaiting-review', 407, '[READY]: G1.7', 'OPEN', false, 'release', green],
  [58, 'G1.8 Review outstanding', 'cell:awaiting-reviewer', 408, '[READY]: G1.8', 'OPEN', false, null, green],
  [59, 'G1.9 In the lab', 'cell:awaiting-lab', 409, '[READY]: G1.9', 'OPEN', false, null, green],
  [12, 'G1.10 Live worker', 'cell:active', 410, '[READY]: G1.10', 'OPEN', false, null, green],
  [13, 'G1.11 Worker closed', 'cell:awaiting-review', 411, '[READY]: G1.11', 'OPEN', false, null, green],
  [60, 'G1.12 Many runs', 'cell:awaiting-review', 412, '[READY]: G1.12', 'OPEN', false, null, red],
  [61, 'G1.13 Not ready', 'cell:active', 413, '[WIP]: G1.13', 'OPEN', false, null, green],
  [62, 'G1.14 Unparseable runs', 'cell:awaiting-review', 414, '[READY]: G1.14', 'OPEN', false, null, red],
  // Green PRs the fresh read refuses (A1.1b): a fork's, a read that fails, one that is not JSON, one with no isCrossRepository, a head that moved.
  [63, 'G1.15 From a fork', 'cell:awaiting-review', 415, '[READY]: G1.15', 'OPEN', false, null, green, { isCrossRepository: true }],
  [64, 'G1.16 Read fails', 'cell:awaiting-review', 416, '[READY]: G1.16', 'OPEN', false, null, green, { viewFail: true }],
  [65, 'G1.17 Read is not JSON', 'cell:awaiting-review', 417, '[READY]: G1.17', 'OPEN', false, null, green, { viewRaw: 'not json at all' }],
  [66, 'G1.18 No isCrossRepository', 'cell:awaiting-review', 418, '[READY]: G1.18', 'OPEN', false, null, green, { isCrossRepository: null }],
  [67, 'G1.19 Head moved', 'cell:awaiting-review', 419, '[READY]: G1.19', 'OPEN', false, null, green, { freshHeadRefOid: 'f'.repeat(40) }],
];
const head = n => String(n).padStart(2, '0').repeat(20);
const issues = [{ number: 1, title: 'Fixture epic: PR actions', state: 'OPEN', labels: ['epic'], body: 'The epic. It has no Part of line, so it is not a package.' }];
const prs = [];
rows.forEach(([n, title, label, pn, ptitle, state, draft, base, checks, extra], i) => {
  const branch = `feat/g1-${i + 1}`;
  const scope = JSON.stringify({ feature: `g1-${i + 1}`, branch, allowedPaths: ['src/**'], dependsOn: [], execution: { model: 'default', pattern: 'solo' } });
  issues.push({ number: n, title, state: 'OPEN', labels: ['agent-ready', label, 'worker:b'],
    body: `**Part of** #1 · **Phase 1 · Actions** · **Repo:** \`acme/web\`\n\n### SCOPE.json\n\`\`\`json\n${scope}\n\`\`\`\n` });
  const pr = { number: pn, title: ptitle, body: `Closes acme/host#${n}`, state, headRefName: branch, headRefOid: head(n), isDraft: draft, url: `https://example.invalid/acme/web/pull/${pn}`, commits: checks };
  if (base) pr.baseRefName = base;
  Object.assign(pr, extra);
  prs.push(pr);
});
// The runs of PR 412's head: sixty, a third of them red in each of four ways.
// `gh run list --json databaseId,conclusion,name` prints well over 4096 characters.
const conclusions = ['success', 'failure', 'success', 'timed_out', 'success', 'cancelled', 'success', 'startup_failure', 'success'];
const runs = Array.from({ length: 60 }, (_, i) => ({ databaseId: 7000 + i, conclusion: conclusions[i % conclusions.length], name: `workflow number ${i} with a long enough name to fill the output` }));
fs.writeFileSync(issuesFile, JSON.stringify(issues, null, 2));
fs.writeFileSync(prsFile, JSON.stringify(prs, null, 2));
fs.writeFileSync(runsFile, JSON.stringify({ [head(60)]: runs, [head(62)]: 'Showing 3 of 3 runs, which is not JSON', [head(52)]: [{ databaseId: 8001, conclusion: 'failure', name: 'only run' }],
  ...Object.fromEntries([63, 64, 65, 66, 67].map(n => [head(n), [{ databaseId: 9000 + n, conclusion: 'failure', name: 'a failed run' }]])) }, null, 2));
fs.writeFileSync(`${runsFile}.expected`, JSON.stringify({ chars: JSON.stringify(runs).length, failed: runs.filter(r => r.conclusion !== 'success').length, firstFailed: runs.find(r => r.conclusion !== 'success').databaseId }));
JS
printf '[]\n' > "$FX/gh-root/acme__api/prs.json"
EXPECT=$(cat "$WEB/runs.json.expected"); rm -f "$WEB/runs.json.expected"
assert_eq "true" "$(printf '%s' "$EXPECT" | js 'b.chars > 4096')" "the 60 runs are over 4096 characters of JSON ($(printf '%s' "$EXPECT" | js 'b.chars'))"
FAILED=$(printf '%s' "$EXPECT" | js 'b.failed')
head_of() { printf '%02d' "$1" | sed -E 's/(.*)/\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1\1/'; }

# A gh that holds `pr merge` for the seconds in $TMP/hold, so a second action can arrive while it runs.
printf '#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = merge ] && [ -s "%s" ]; then : > "%s"; sleep "$(cat "%s")"; fi\nexec "%s" "$@"\n' "$TMP/hold" "$TMP/holding" "$TMP/hold" "$FX/bin/gh" > "$TMP/gh-hold"
chmod 755 "$TMP/gh-hold"
export GH_BIN="$TMP/gh-hold" GH_STUB_ROOT="$FX/gh-root"
CALLS="$GH_STUB_ROOT/calls.log"
WRITES="$WEB/writes.log"
CFG="$FX/fleet/fleet.config.json"
STATE=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG').stateDir)")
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
# refused <action> <issue> <head> <status> <text the reason holds> <label> -- one refusal: its status and reason, no write, no log line.
refused() {
  local w0 l0 g0 r
  w0=$(lines "$WRITES"); l0=$(lines "$LOG")
  r=$(post "/api/fleets/fleet/actions/$1" "{\"issue\":$2,\"head\":\"$3\"}")
  assert_eq "$4" "$(status "$r")" "$6: $1 is a $4"
  case "$(body "$r")" in *"$5"*) _pass "$6: the reason holds [$5]" ;; *) _fail "$6: the reason holds [$5]" "$(body "$r")" ;; esac
  assert_eq "$w0" "$(lines "$WRITES")" "$6: the stub's log shows no write"
  assert_eq "$l0" "$(lines "$LOG")" "$6: nothing is logged"
}

start gh --config "$CFG"
A=/api/fleets/fleet/actions
H51=$(head_of 51)

# --- B. refusals ------------------------------------------------------------------------------------
: > "$CALLS"
refused merge 52 "$(head_of 52)" 409 "FAILURE (2 pass, 1 fail, 0 pending)" "red"
refused merge 53 "$(head_of 53)" 409 "PENDING" "running"
refused merge 54 "$(head_of 54)" 409 "it is a draft" "draft"
refused merge 61 "$(head_of 61)" 409 "does not start [READY]:" "not [READY]:"
refused merge 55 "$(head_of 55)" 409 "has no open PR" "closed"
refused merge 56 "$(head_of 56)" 409 "no check result is known" "no checks"
refused merge 51 "$(head_of 52)" 409 "moved since you looked" "a moved head"
refused merge 57 "$(head_of 57)" 409 "targets release, not main" "another base"
refused merge 12 "$(head_of 12)" 409 "a worker is live on it" "a live worker"
refused merge 58 "$(head_of 58)" 409 "cell:awaiting-reviewer" "a review outstanding"
refused merge 59 "$(head_of 59)" 409 "cell:awaiting-lab" "a lab outstanding"
refused merge 999 "$H51" 404 "not a package" "an issue not of the epic"
refused merge 53 "$H51" 409 "moved since you looked" "a head that is another PR's"
refused rerun-checks 55 "$(head_of 55)" 409 "has no open PR" "rerun on a closed PR"
refused rerun-checks 60 "$H51" 409 "moved since you looked" "rerun on a moved head"
refused rerun-checks 999 "$H51" 404 "not a package" "rerun on an issue not of the epic"
for bad in '{"issue":0,"head":"'"$H51"'"}' '{"issue":-3,"head":"'"$H51"'"}' '{"issue":"51","head":"'"$H51"'"}' '{"issue":51.5,"head":"'"$H51"'"}' '{"head":"'"$H51"'"}' \
           '{"issue":51}' '{"issue":51,"head":"abc123"}' '{"issue":51,"head":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}' '{"issue":51,"head":"'"$H51"'; rm -rf /"}' '{"issue":51,"head":"--force"}' '{"issue":51,"head":null}' '[]' 'not json'; do
  for action in merge rerun-checks; do
    w0=$(lines "$WRITES"); r=$(post "$A/$action" "$bad")
    assert_eq "400" "$(status "$r")" "B: $action with the body $bad is a 400"
    assert_eq "$w0" "$(lines "$WRITES")" "B: $action with that body writes nothing"
  done
done
r=$(post "$A/merge")
assert_eq "400" "$(status "$r")" "B: merge with no body is a 400"
assert_eq "0" "$(lines "$WRITES")" "B: no refusal wrote anything"
assert_eq "0" "$(lines "$LOG")" "B: no refusal is in ui-actions.jsonl"
assert_eq "0" "$(grep -c '"merge"\|"rerun"' "$CALLS")" "B: no gh pr merge and no gh run rerun was called by a refusal"

# --- E. the fresh read of the PR: a fork is refused -------------------------------------------------------
for action in merge rerun-checks; do
  refused "$action" 63 "$(head_of 63)" 409 "from a fork" "E: a green fork PR, $action"
  refused "$action" 64 "$(head_of 64)" 502 "could not be read" "E: a failed read, $action"
  refused "$action" 65 "$(head_of 65)" 502 "not JSON" "E: a read that is not JSON, $action"
  refused "$action" 66 "$(head_of 66)" 409 "from a fork" "E: no isCrossRepository, $action"
  refused "$action" 67 "$(head_of 67)" 409 "moved since you looked" "E: a head that moved at the fresh read, $action"
done
assert_eq "0" "$(lines "$WRITES")" "E: no refusal wrote"

# --- A. the merge ------------------------------------------------------------------------------------
r=$(post "$A/merge" "{\"issue\":51,\"head\":\"$H51\"}")
assert_eq "200" "$(status "$r")" "A: merging the green PR answers 200 ($(body "$r" | head -c 300))"
assert_eq "0 true" "$(body "$r" | js '[b.exit, b.args.includes("--match-head-commit") && b.args[b.args.indexOf("--match-head-commit") + 1] === "'"$H51"'"].join(" ")')" "A: gh exited 0 with --match-head-commit at the head"
assert_eq "merge-attempt acme/web 401 --merge --match-head-commit $H51|merge acme/web 401 --merge --match-head-commit $H51" "$(paste -sd'|' < "$WRITES")" "A: the stub's one merge, of PR 401, with --match-head-commit at the head"
assert_eq "MERGED" "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$WEB/prs.json','utf8')).find(p => p.number === 401).state)")" "A: the PR is merged"
assert_eq "1" "$(lines "$LOG")" "A: the merge is one line in ui-actions.jsonl"
assert_eq "merge 0" "$(head -n 1 "$LOG" | js '[b.action, b.exit].join(" ")')" "A: that line is the merge, exit 0"
assert_eq "600" "$(stat -c '%a' "$LOG")" "A: the log is mode 0600"
# A worker whose session closed is not live: its package merges.
H13=$(head_of 13)
r=$(post "$A/merge" "{\"issue\":13,\"head\":\"$H13\"}")
assert_eq "200" "$(status "$r")" "A: a package whose session is closed is merged too ($(body "$r" | head -c 200))"
assert_eq "2" "$(lines "$LOG")" "A: two actions, two lines"
# Merged: the PR is not open now.
refused merge 51 "$H51" 409 "has no open PR" "a PR merged a moment ago"

# --- A. rerun-checks -----------------------------------------------------------------------------------
W0=$(lines "$WRITES")
H60=$(head_of 60)
r=$(post "$A/rerun-checks" "{\"issue\":60,\"head\":\"$H60\"}")
assert_eq "200" "$(status "$r")" "A: rerun-checks on the head with 60 runs answers 200 ($(body "$r" | head -c 300))"
assert_eq "0" "$(body "$r" | js 'b.exit')" "A: every rerun was requested: exit 0"
assert_eq "$FAILED" "$(grep -c '^rerun acme/web ' "$WRITES")" "A: each of the $FAILED failed runs was rerun"
assert_eq "$(printf '%s' "$EXPECT" | js 'b.firstFailed')" "$(grep '^rerun acme/web ' "$WRITES" | head -n 1 | awk '{print $3}')" "A: the first failed run is the first rerun"
assert_eq "$FAILED" "$(grep '^rerun acme/web ' "$WRITES" | sort -u | wc -l | tr -d ' ')" "A: no run was rerun twice, and the last run's tail was parsed"
assert_eq "0" "$(grep '^rerun' "$WRITES" | awk '{print $3}' | while read -r id; do node -e "const i = $id - 7000; const c = ['success','failure','success','timed_out','success','cancelled','success','startup_failure','success'][i % 9]; if (c === 'success') console.log(1)"; done | wc -l | tr -d ' ')" "A: no run that succeeded was rerun"
assert_eq "3" "$(lines "$LOG")" "A: the rerun is one more line in ui-actions.jsonl"
assert_eq "rerun-checks 0" "$(tail -n 1 "$LOG" | js '[b.action, b.exit].join(" ")')" "A: that line is rerun-checks, exit 0"
# A rerun gh refuses is a failed action, not a success.
printf '[8001]\n' > "$WEB/rerun-fail.json"
r=$(post "$A/rerun-checks" "{\"issue\":52,\"head\":\"$(head_of 52)\"}")
assert_eq "200 1" "$(status "$r") $(body "$r" | js 'b.exit')" "A: a run gh refuses to rerun: the action answers its exit, 1"
case "$(body "$r")" in *"only run (run 8001): failed: gh: HTTP 403"*) _pass "A: the refusal is in the output" ;; *) _fail "A: the refusal is in the output" "$(body "$r")" ;; esac
assert_eq "4" "$(lines "$LOG")" "A: and it is logged"
# A head with no failed run.
H53=$(head_of 53)
r=$(post "$A/rerun-checks" "{\"issue\":53,\"head\":\"$H53\"}")
assert_eq "200 1" "$(status "$r") $(body "$r" | js 'b.exit')" "A: a head with no run at all: exit 1"
case "$(body "$r")" in *"no failed workflow run"*) _pass "A: it says so" ;; *) _fail "A: it says so" "$(body "$r")" ;; esac
# Runs that are not JSON: 502, logged with the error, nothing rerun.
W1=$(lines "$WRITES")
r=$(post "$A/rerun-checks" "{\"issue\":62,\"head\":\"$(head_of 62)\"}")
assert_eq "502" "$(status "$r")" "A: gh run list that is not JSON is a 502"
case "$(body "$r")" in *"answered no JSON"*) _pass "A: the 502 says so" ;; *) _fail "A: the 502 says so" "$(body "$r")" ;; esac
assert_eq "$W1" "$(lines "$WRITES")" "A: nothing was rerun"
assert_eq "6" "$(lines "$LOG")" "A: both are logged"
assert_eq "null" "$(tail -n 1 "$LOG" | js 'b.exit')" "A: the 502 is logged with no exit"
assert_eq "true" "$(tail -n 1 "$LOG" | js '/no JSON/.test(b.error)')" "A: and its error"

# --- C. one action at a time ---------------------------------------------------------------------------
# Every green PR is merged or held by now but the draft: take the draft out of draft, and hold its merge.
node -e "
  const fs = require('fs'); const f = '$WEB/prs.json'; const prs = JSON.parse(fs.readFileSync(f, 'utf8'));
  prs.find(x => x.number === 404).isDraft = false; fs.writeFileSync(f, JSON.stringify(prs));
"
echo 3 > "$TMP/hold"
H54=$(head_of 54)
L0=$(lines "$LOG")
( post "$A/merge" "{\"issue\":54,\"head\":\"$H54\"}" > "$TMP/slow.out" ) &
SLOW=$!
until [ -e "$TMP/holding" ]; do sleep 0.1; done   # gh pr merge is running, held
r=$(post "$A/rerun-checks" "{\"issue\":60,\"head\":\"$H60\"}")
assert_eq "409" "$(status "$r")" "C: a second action while the merge runs is a 409"
case "$(body "$r")" in *"merge is running"*) _pass "C: it names the running action" ;; *) _fail "C: it names the running action" "$(body "$r")" ;; esac
r=$(post "$A/merge" "{\"issue\":54,\"head\":\"$H54\"}")
assert_eq "409" "$(status "$r")" "C: a second merge while one runs is a 409"
wait "$SLOW"
assert_eq "200" "$(status "$(cat "$TMP/slow.out")")" "C: the first merge finished 200"
assert_eq "$((L0 + 1))" "$(lines "$LOG")" "C: the two refusals logged nothing; the merge is one line"
: > "$TMP/hold"

# --- D. a Gitea PR -----------------------------------------------------------------------------------------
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
HD=$(printf 'd%.0s' $(seq 1 40))
for action in merge rerun-checks; do
  r=$(post "/api/fleets/gitea/actions/$action" "{\"issue\":2,\"head\":\"$HD\"}")
  assert_eq "409" "$(status "$r")" "D: $action on a Gitea PR is a 409 ($(body "$r" | head -c 200))"
  case "$(body "$r")" in *"acme/prog is on Gitea"*) _pass "D: $action names the forge" ;; *) _fail "D: $action names the forge" "$(body "$r")" ;; esac
done
assert_empty "$(cat "$TMP/gt/realgh.log")" "D: no call to gh"
assert_eq "0" "$(lines "$TMP/gt/state/ui-actions.jsonl")" "D: nothing is logged"

finish
