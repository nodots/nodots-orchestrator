#!/usr/bin/env bash
# Fixture test for the Now view's package actions: src/ui/routes/package-actions.js.
#   merge         { issue } -> gh pr merge <n> --merge --match-head-commit <head>,
#                 only a PR open, not a draft, every check passed at the head
#   rerun-checks  { issue } -> gh run rerun <id> --failed per failed run on the head
#   relaunch      { issue, reason } -> fleet relaunch <issue> --reason <r> --apply
# Each through the action runner (one log line per run); each refusal (400, 404,
# 409) runs nothing and logs nothing. The fixture fleet of U0.3, a stub fleet
# command and the gh stub; no network.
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
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
lines() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }

FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
CFG="$FX/fleet/fleet.config.json"
STATE=$(node -e "console.log(require('$FLEET/src/config').loadConfig('$CFG').stateDir)")
LOG="$STATE/ui-actions.jsonl"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"

# A stub fleet command: records its argv, sleeps for the milliseconds in
# $STUB_SLEEP_FILE, and prints what `fleet launch <n> --apply` prints.
STUB="$TMP/fleet-stub.js"
export STUB_CALLS="$TMP/stub-calls.log" STUB_SLEEP_FILE="$TMP/sleep-ms"
: > "$STUB_CALLS"
echo 0 > "$STUB_SLEEP_FILE"
cat > "$STUB" <<'EOF'
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\n');
const wait = Number(fs.readFileSync(process.env.STUB_SLEEP_FILE, 'utf8').trim() || 0);
setTimeout(() => {
  if (['relaunch', 'fix-scope', 'lane', 'coordinate'].includes(argv[0])) { process.stdout.write('{}\n'); process.exit(0); }
  if (argv[0] === 'launch' || argv[0] === 'cycle') {
    const n = Number(argv[1]);
    process.stdout.write(JSON.stringify({ cycleId: '20261201T000000Z-cd34', launched: argv[0] === 'launch' ? [{ issue: n, id: 'P1.4' }] : [], alarms: [], dryRun: !argv.includes('--apply') }, null, 2) + '\n');
    process.exit(0);
  }
  process.exit(64);
}, wait);
EOF

( FLEET_UI_FLEET_BIN="$STUB" FLEET_UI_DIST="$TMP/no-dist" exec node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" ) &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
post() {
  local args=(-s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE")
  [ $# -ge 2 ] && args+=(--data-binary "$2")
  curl "${args[@]}" "$BASE$1"
}
status() { printf '%s' "$1" | tail -n 1; }
body() { printf '%s' "$1" | sed '$d'; }
WEB="$FX/gh-root/acme__web"
writes() { cat "$WEB/writes.log" 2>/dev/null; }
# set_ci <state> <pass> <fail> <pending>: PR 201's head rollup (P1.3, #13).
set_ci() {
  node -e "const [st,p,f,q]=process.argv.slice(1);const fl='$WEB/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(fl,'utf8'));const x=a.find(y=>y.number===201);x.commits={nodes:[{commit:{statusCheckRollup:{state:st,contexts:{checkRunCountsByState:[{state:'SUCCESS',count:+p},{state:'FAILURE',count:+f},{state:'IN_PROGRESS',count:+q}],statusContextCountsByState:[]}}}}]};fs.writeFileSync(fl,JSON.stringify(a,null,2))" "$@"
}
HEAD201=$(node -e "console.log(require('$WEB/prs.json').find(p=>p.number===201).headRefOid)")
LOG0() { lines "$LOG"; }

# --- 400 and 404: nothing runs ---------------------------------------------------------
for a in merge rerun-checks relaunch fix-scope lane coordinate; do
  R=$(post "/api/fleets/fleet/actions/$a" '{}')
  assert_eq "400" "$(status "$R")" "$a without an issue: 400"
  R=$(post "/api/fleets/fleet/actions/$a" '{"issue":999,"reason":"r","allow":["x"]}')
  assert_eq "404" "$(status "$R")" "$a on an issue outside the epic: 404"
done
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":13}')
assert_eq "400" "$(status "$R")" "relaunch without a reason: 400"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":13,"reason":"  "}')
assert_eq "400" "$(status "$R")" "relaunch with a blank reason: 400"

# --- merge: refused unless every check passed ---------------------------------------------
set_ci PENDING 2 1 1
R=$(post /api/fleets/fleet/actions/merge '{"issue":13}')
assert_eq "409" "$(status "$R")" "merge with a check failing: 409"
assert_contains "$(body "$R" | js 'b.error')" "its checks are PENDING (2 pass, 1 fail, 1 pending)" "the 409 names the check counts"
R=$(post /api/fleets/fleet/actions/merge '{"issue":12}')
assert_eq "409" "$(status "$R")" "merge on a package with no PR: 409"
assert_contains "$(body "$R" | js 'b.error')" "has no open PR to merge" "the 409 says there is no PR"
R=$(post /api/fleets/fleet/actions/merge '{"issue":18}')
assert_eq "409" "$(status "$R")" "merge on a draft PR: 409"
assert_contains "$(body "$R" | js 'b.error')" "it is a draft" "the 409 says it is a draft"
assert_eq "0" "$(LOG0)" "no refused merge is logged"
assert_eq "" "$(writes | grep merge)" "no refused merge reaches gh"
set_ci SUCCESS 15 0 0
R=$(post /api/fleets/fleet/actions/merge '{"issue":13}')
assert_eq "200" "$(status "$R")" "merge with every check passed: 200"
assert_eq "0" "$(body "$R" | js 'b.exit')" "the merge exits 0"
assert_contains "$(writes)" "merge acme/web 201 --merge --match-head-commit $HEAD201" "gh pr merge ran at the head the model read"
assert_eq "merge" "$(tail -n 1 "$LOG" | js 'b.action')" "the merge is logged"

# --- rerun-checks: each failed run on the head ------------------------------------------
node -e "require('fs').writeFileSync('$WEB/runs.json', JSON.stringify({ ['$(node -e "console.log(require('$WEB/prs.json').find(p=>p.number===202).headRefOid)")']: [{ databaseId: 71, conclusion: 'failure', name: 'ci' }, { databaseId: 72, conclusion: 'success', name: 'lint' }, { databaseId: 73, conclusion: 'timed_out', name: 'e2e' }] }))"
R=$(post /api/fleets/fleet/actions/rerun-checks '{"issue":18}')
assert_eq "200 0" "$(status "$R") $(body "$R" | js 'b.exit')" "rerun-checks: 200, exit 0"
assert_eq "rerun acme/web 71 --failed|rerun acme/web 73 --failed" "$(writes | grep '^rerun' | paste -sd '|' -)" "the failed and timed-out runs are rerun, the passed one is not"
assert_contains "$(body "$R" | js 'b.stdoutTail')" "e2e (run 73): rerun requested" "the result names each run"
node -e "const f='$WEB/runs.json',fs=require('fs');const r=JSON.parse(fs.readFileSync(f,'utf8'));for(const k of Object.keys(r))r[k]=r[k].filter(x=>x.conclusion==='success');fs.writeFileSync(f,JSON.stringify(r))"
R=$(post /api/fleets/fleet/actions/rerun-checks '{"issue":18}')
assert_eq "1" "$(body "$R" | js 'b.exit')" "rerun-checks with no failed run on the head: exit 1"
assert_contains "$(body "$R" | js 'b.stderrTail')" "no failed workflow run on acme/web@" "the result says there was none"

# --- relaunch: fleet relaunch through the runner ------------------------------------------
: > "$STUB_CALLS"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":12,"reason":"x"}')
assert_eq "409" "$(status "$R")" "relaunch on a package with a live session: 409"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":11,"reason":"x"}')
assert_eq "409" "$(status "$R")" "relaunch on a merged package: 409"
assert_eq "0" "$(lines "$STUB_CALLS")" "no refused relaunch runs the fleet command"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":20,"reason":"its session ended"}')
assert_eq "200" "$(status "$R")" "relaunch on a package whose session record has ended (no live process): 200"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":15,"reason":"the session was lost"}')
assert_eq "200" "$(status "$R")" "relaunch: 200"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"relaunch","15","--reason","the session was lost","--apply"' "fleet relaunch ran with the issue, the reason and --apply"
assert_eq "relaunch" "$(tail -n 1 "$LOG" | js 'b.action')" "the relaunch is logged"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":15,"reason":"r","resetWorktree":"yes"}')
assert_eq "400" "$(status "$R")" "resetWorktree not a boolean: 400"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":15,"reason":"reset it","resetWorktree":true}')
assert_eq "200" "$(status "$R")" "relaunch with resetWorktree: 200"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"relaunch","15","--reason","reset it","--reset-worktree","--apply"' "fleet relaunch ran with --reset-worktree"

# --- fix-scope: only a package whose SCOPE.json has a problem ----------------------
: > "$STUB_CALLS"
R=$(post /api/fleets/fleet/actions/fix-scope '{"issue":14}')
assert_eq "409" "$(status "$R")" "fix-scope on a package with no SCOPE problem: 409"
assert_contains "$(body "$R" | js 'b.error')" "its SCOPE.json has no problem" "the 409 says why"
assert_eq "0" "$(lines "$STUB_CALLS")" "the refused fix-scope runs nothing"
R=$(post /api/fleets/fleet/actions/fix-scope '{"issue":19}')
assert_eq "200" "$(status "$R")" "fix-scope on the package whose SCOPE.json has a problem: 200"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"fix-scope","19","--apply"' "fleet fix-scope ran with the issue and --apply"
assert_eq "fix-scope" "$(tail -n 1 "$LOG" | js 'b.action')" "the fix-scope is logged"

# --- lane: the globs as flags, through the runner ---------------------------------
: > "$STUB_CALLS"
R=$(post /api/fleets/fleet/actions/lane '{"issue":15}')
assert_eq "400" "$(status "$R")" "lane with no glob: 400"
R=$(post /api/fleets/fleet/actions/lane '{"issue":15,"allow":["--apply"]}')
assert_eq "400" "$(status "$R")" "lane with a glob that reads as a flag: 400"
R=$(post /api/fleets/fleet/actions/lane '{"issue":15,"allow":"docs/**"}')
assert_eq "400" "$(status "$R")" "lane with allow not a list: 400"
R=$(post /api/fleets/fleet/actions/lane '{"issue":11,"allow":["x"]}')
assert_eq "409" "$(status "$R")" "lane on a merged package: 409"
assert_eq "0" "$(lines "$STUB_CALLS")" "no refused lane runs the fleet command"
R=$(post /api/fleets/fleet/actions/lane '{"issue":15,"allow":["docs/ui/x.json"],"unforbid":["docs/ui/**"],"reason":"blocker"}')
assert_eq "200" "$(status "$R")" "lane: 200"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"lane","15","--allow","docs/ui/x.json","--unforbid","docs/ui/**","--reason","blocker","--apply"' "fleet lane ran with each glob as its flag, the reason and --apply"
assert_eq "lane" "$(tail -n 1 "$LOG" | js 'b.action')" "the lane change is logged"

# --- coordinate: a reason, through the runner -----------------------------------
: > "$STUB_CALLS"
R=$(post /api/fleets/fleet/actions/coordinate '{"issue":15}')
assert_eq "400" "$(status "$R")" "coordinate without a reason: 400"
R=$(post /api/fleets/fleet/actions/coordinate '{"issue":11,"reason":"x"}')
assert_eq "409" "$(status "$R")" "coordinate on a merged package: 409"
assert_eq "0" "$(lines "$STUB_CALLS")" "no refused coordinate runs the fleet command"
R=$(post /api/fleets/fleet/actions/coordinate '{"issue":15,"reason":"fix the fixture on main"}')
assert_eq "200" "$(status "$R")" "coordinate: 200"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"coordinate","15","--reason","fix the fixture on main","--apply"' "fleet coordinate ran with the issue, the reason and --apply"
assert_eq "coordinate" "$(tail -n 1 "$LOG" | js 'b.action')" "the coordinate is logged"
R=$(post /api/fleets/fleet/actions/coordinate '{"issue":12,"reason":"x","onBranch":true}')
assert_eq "409" "$(status "$R")" "coordinate on the branch of a package whose worker is live: 409"
R=$(post /api/fleets/fleet/actions/coordinate '{"issue":15,"reason":"x","onBranch":"yes"}')
assert_eq "400" "$(status "$R")" "onBranch not a boolean: 400"
R=$(post /api/fleets/fleet/actions/coordinate '{"issue":15,"reason":"commit the images","onBranch":true}')
assert_eq "200" "$(status "$R")" "coordinate on the package branch: 200"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"coordinate","15","--reason","commit the images","--on-branch","--apply"' "fleet coordinate ran with --on-branch"

# --- the BLOCKER.md read: from origin/<branch>, parsed --------------------------------
getj() { curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
API="$FX/fleet/api"
git init -q --bare -b main "$TMP/api.git"
git -C "$API" remote add origin "$TMP/api.git" 2>/dev/null || git -C "$API" remote set-url origin "$TMP/api.git"
git -C "$API" push -q origin main 2>/dev/null
git -C "$API" checkout -q -b feat/p1-5
mkdir -p "$API/.agentic/cells/feat/p1-5"
cat > "$API/.agentic/cells/feat/p1-5/BLOCKER.md" <<'MD'
# BLOCKER: P1.5 — the report fixture is outside the lane

**Bucket:** on a decision
**Kind:** human-decision
**Reference:** #15
**Owner:** coordinator
**Un-blocks when:** `fixtures/report.json` is in the lane

## The ask

P1.5-a: How is the fixture updated? Options: (a) add `fixtures/report.json` to allowedPaths; (b) the coordinator commits it on main : recommend (a) — one file : decide-by the next relaunch : cost-of-waiting P1.6
MD
git -C "$API" -c user.name=f -c user.email=f@example.invalid add -A
git -C "$API" -c user.name=f -c user.email=f@example.invalid commit -qm "P1.5: blocker"
git -C "$API" push -q origin feat/p1-5 2>/dev/null
git -C "$API" checkout -q main && git -C "$API" branch -q -D feat/p1-5
git -C "$API" update-ref -d refs/remotes/origin/feat/p1-5
R=$(getj /api/fleets/fleet/packages/15/blocker)
assert_eq "200" "$(status "$R")" "blocker read: 200"
assert_eq "true" "$(body "$R" | js 'b.exists')" "the BLOCKER.md is read from origin/feat/p1-5, fetched for the read"
assert_eq "human-decision" "$(body "$R" | js 'b.blocker.kind')" "its Kind is parsed"
assert_eq "\`fixtures/report.json\` is in the lane" "$(body "$R" | js 'b.blocker.unblocksWhen')" "its Un-blocks when"
assert_eq '["a","b"]' "$(body "$R" | js 'b.blocker.asks[0].options.map(o=>o.key)')" "the ask's options"
assert_eq "0" "$(body "$R" | js 'String(b.blocker.asks[0].recommended)')" "the recommended option is (a)"
assert_eq "P1.6" "$(body "$R" | js 'b.blocker.asks[0].costOfWaiting')" "the cost of waiting"
assert_eq "{}" "$(body "$R" | js 'JSON.stringify(b.answered)')" "no answer given: answered is empty"
# An answer given after the file's commit counts; one before it, or one whose
# decision names another id, does not.
sleep 300 & COORD=$!
node -e "const f='$STATE/state.json',fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));
s.dispatches['P1.5']=[{reason:'relaunch',note:'BLOCKER.md answered: P1.5-a (b) old',ts:'2000-01-01T00:00:00.000Z'},{reason:'relaunch',note:'BLOCKER.md answered: P1.5-ab (a) other',ts:'2999-01-01T00:00:00.000Z'}];
s.coordinators={'15:branch':{issue:15,id:'P1.5',branch:'feat/p1-5',onBranch:true,pid:$COORD,startedAt:'2999-01-02T00:00:00.000Z',reason:'How is the fixture updated? Decided: P1.5-a (a) add it'}};
fs.writeFileSync(f,JSON.stringify(s))"
R=$(getj /api/fleets/fleet/packages/15/blocker)
assert_eq "coordinator on the branch|2999-01-02T00:00:00.000Z" "$(body "$R" | js "b.answered['P1.5-a'].how+'|'+b.answered['P1.5-a'].at")" "the coordinator's decision answers P1.5-a"
assert_eq "1" "$(body "$R" | js 'Object.keys(b.answered).length')" "and nothing else"
R=$(post /api/fleets/fleet/actions/relaunch '{"issue":15,"reason":"go"}')
assert_eq "409" "$(status "$R")" "relaunch while a coordinator works on the branch: 409"
assert_contains "$(body "$R" | js 'b.error')" "has a coordinator working on its branch" "the refusal names the coordinator"
kill "$COORD" 2>/dev/null; wait "$COORD" 2>/dev/null
R=$(getj /api/fleets/fleet/packages/14/blocker)
assert_eq "200 false" "$(status "$R") $(body "$R" | js 'String(b.exists)')" "a package with no BLOCKER.md: exists false"
R=$(getj /api/fleets/fleet/packages/999/blocker)
assert_eq "404" "$(status "$R")" "an issue outside the epic: 404"

# --- allow: a rule into targets[].workerAllow, then relaunch ---------------------------
: > "$STUB_CALLS"
R=$(post /api/fleets/fleet/actions/allow '{"repo":"acme/api","rules":["--dangerously-skip"]}')
assert_eq "400" "$(status "$R")" "allow with a rule that is not one: 400"
R=$(post /api/fleets/fleet/actions/allow '{"repo":"acme/nope","rules":["Bash(gh run download *)"]}')
assert_eq "400" "$(status "$R")" "allow on a repo that is not a target: 400"
R=$(post /api/fleets/fleet/actions/allow '{"repo":"acme/api","rules":["Bash(gh run download *)"],"issue":12,"reason":"r"}')
assert_eq "409" "$(status "$R")" "allow and relaunch on a package with a live session: 409"
assert_eq "0" "$(lines "$STUB_CALLS")" "no refused allow runs the fleet command"
assert_eq "[]" "$(node -e "console.log(JSON.stringify(require('$CFG').targets[0].workerAllow||[]))")" "and the config is unchanged"
R=$(post /api/fleets/fleet/actions/allow '{"repo":"acme/api","rules":["Bash(gh run download *)"],"issue":20,"reason":"BLOCKER.md answered: allow it"}')
assert_eq "200" "$(status "$R")" "allow and relaunch: 200"
assert_eq '["Bash(gh run download *)"]' "$(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync('$CFG','utf8')).targets[0].workerAllow))")" "the rule is in the config's targets[0].workerAllow"
assert_eq "1" "$(ls "$CFG".bak-* 2>/dev/null | wc -l | tr -d ' ')" "the config was backed up first"
assert_contains "$(tail -n 1 "$STUB_CALLS")" '"relaunch","20","--reason","BLOCKER.md answered: allow it","--apply"' "then fleet relaunch ran"
assert_contains "$(body "$R" | js 'b.stdoutTail')" "acme/api: workers may now run Bash(gh run download *)" "the result names the rule"
assert_eq "allow" "$(tail -n 1 "$LOG" | js 'b.action')" "the allow is logged"
R=$(post /api/fleets/fleet/actions/allow '{"repo":"acme/api","rules":["Bash(gh run download *)"]}')
assert_contains "$(body "$R" | js 'b.stdoutTail')" "workers already have" "a rule already there is not added twice"
assert_eq "1" "$(ls "$CFG".bak-* 2>/dev/null | wc -l | tr -d ' ')" "and nothing is written"

finish
