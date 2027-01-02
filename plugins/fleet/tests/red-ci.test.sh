#!/usr/bin/env bash
# A red CI after a passing review, and a package that must start again (#265).
#
#   A. red CI (src/red-ci.js): a required check that failed at the head of a
#      [READY] PR, stamped or not, sends its worker back at the same tier, once
#      per head, with the run and the failed step in the prompt. It counts
#      toward maxEscalations. Nothing is sent back while a check is pending, for
#      a check that is not required, for the stamp check, or for a PR that is
#      not [READY].
#      The checks are read only for a PR whose rollup in the PR list is red.
#   B. fleet release (src/release.js): a closed session of a package whose PR
#      was closed unmerged is released, with the reason recorded, and the next
#      cycle launches the package again on a lane re-cut from the issue.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- a real remote and clone, no review policy -------------------------------------
git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init && git -C "$TMP/api" push -q -u origin main
fixture_standards "$TMP/api" && git -C "$TMP/api" push -q origin main

# --- stubs -------------------------------------------------------------------
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE

# Five packages, T1.1..T1.5 (#10..#14), whose PRs are #200..#204.
scope_body() { # branch id
  printf '**Part of** #1 · **Phase 0 · x** · **Repo:** `acme/api`\n\n## Goal\nGoal of %s.\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$2" "$1"
}
node - "$TMP/gh" $(for k in 1 2 3 4 5; do printf '%s ' "$(scope_body "feat/t1-$k" "T1.$k" | base64 -w0)"; done) <<'JS'
const fs = require('fs'); const [dir, ...bodies] = process.argv.slice(2);
const q = (k, body) => ({ number: 9 + k, title: `T1.${k} Package ${k}`, body: Buffer.from(body, 'base64').toString(), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] });
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  ...bodies.map((b, i) => q(i + 1, b)),
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 8, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 1, "noMovementLimit": 5, "sessionTimeoutMinutes": 5
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); EXIT=$?; }
wait_exit() { local f="$TMP/state/logs/$1.exit" i=0; until [ -f "$f" ] || [ $i -ge 60 ]; do sleep 0.5; i=$((i + 1)); done; [ -f "$f" ]; }
pr_field() { node -e "const p=require('$TMP/gh/prs.json').find(x=>x.number===$1); console.log(p.$2)"; }
add_comment() { node -e "const f='$TMP/gh/comments.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const k='acme/api#$1';a[k]=[...(a[k]||[]),{id:Date.now(),body:process.argv[1],created_at:new Date().toISOString()}];fs.writeFileSync(f,JSON.stringify(a,null,2))" "$2"; }
jq_out() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }
alarm_codes() { jq_out "r.alarms.map(a=>a.code).join(' ')"; }
alarm_detail() { jq_out "r.alarms.filter(a=>a.code==='$1').map(a=>a.detail).join(' | ')"; }
dispatches() { node -e "const d=require('$TMP/state/state.json').dispatches['$1']||[]; console.log(JSON.stringify(d.map(x=>({n:x.n,tier:x.tier,reason:x.reason}))))"; }
launched_for() { jq_out "r.launched.filter(l=>l.issue===$1).map(l=>l.tier+'|'+l.attempt).join()"; }
argv_count() { compgen -G "$TMP/claude-log/$1.*.argv" | wc -l | tr -d ' '; }

# --- setup: five PRs, every worker session closed --------------------------------
for k in 1 2 3 4 5; do export "CLAUDE_STUB_MODE_T1_$k=pr"; done
for k in 1 2 3 4 5; do fleet launch $((9 + k)) --apply >/dev/null 2>&1; wait_exit "$((9 + k))-1"; done
assert_eq "[READY]: T1.1 done|[READY]: T1.3 done|[READY]: T1.5 done" "$(pr_field 200 title)|$(pr_field 202 title)|$(pr_field 204 title)" "setup: PRs #200 (T1.1) .. #204 (T1.5)"
for k in 1 2 3 4 5; do export "CLAUDE_STUB_MODE_T1_$k=silent"; done
H200=$(pr_field 200 headRefOid); H201=$(pr_field 201 headRefOid); H202=$(pr_field 202 headRefOid)
H203=$(pr_field 203 headRefOid); H204=$(pr_field 204 headRefOid)
review_rows() { jq_out "r.review.filter(x=>x.pr===$1).map(x=>x.action+': '+x.detail).join(' | ')"; }
stamp() { add_comment "$1" "VERIFIED: suite @ $(pr_field "$1" headRefOid)"; }
checks() { # <pr> <json>: what gh pr checks answers
  node -e "const f='$TMP/gh/checks.json',fs=require('fs');let a={};try{a=JSON.parse(fs.readFileSync(f,'utf8'))}catch{};a['acme/api#$1']=JSON.parse(process.argv[1]);fs.writeFileSync(f,JSON.stringify(a));
    const g='$TMP/gh/prs.json',p=JSON.parse(fs.readFileSync(g,'utf8')),red=a['acme/api#$1'].some(c=>c.bucket==='fail');
    p.find(x=>x.number===$1).commits={nodes:[{commit:{statusCheckRollup:{state:red?'FAILURE':'SUCCESS'}}}]};fs.writeFileSync(g,JSON.stringify(p))" "$2"
}
LINK='"link":"https://github.com/acme/api/actions/runs/777/job/888"'
RED='{"name":"image build","state":"FAILURE","bucket":"fail","required":true,'$LINK'}'
OK='{"name":"unit","state":"SUCCESS","bucket":"pass","required":true}'
echo '{"777":[{"databaseId":887,"steps":[{"name":"other","conclusion":"failure"}]},{"databaseId":888,"steps":[{"name":"Set up","conclusion":"success"},{"name":"docker build","conclusion":"failure"}]}]}' > "$TMP/gh/jobs.json"

# --- A. red CI -------------------------------------------------------------------
# #200 red and reviewed; #201 red with a check pending; #202 red on a check that
# is not required; #203 red on the stamp check alone; #204 red with no stamp.
for n in 200 201 202 203; do stamp $n; done
checks 200 "[$RED,$OK]"
checks 201 "[$RED,{\"name\":\"unit\",\"state\":\"PENDING\",\"bucket\":\"pending\",\"required\":true}]"
checks 202 "[{\"name\":\"lint\",\"state\":\"FAILURE\",\"bucket\":\"fail\"},$OK]"
checks 203 "[{\"name\":\"READY PRs carry a current VERIFIED stamp\",\"state\":\"FAILURE\",\"bucket\":\"fail\"}]"
checks 204 "[$RED]"
# The first cycle settles each session as its PR; the sessions are closed after it.
S0=$(cat "$TMP/state/state.json")
title() { node -e "const f='$TMP/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===$1).title=process.argv[1];fs.writeFileSync(f,JSON.stringify(a))" "$2"; }
title 204 "T1.5 work in progress"
: > "$TMP/gh/reads.log"
OUT=$(fleet cycle --json 2>/dev/null)
assert_empty "$(review_rows 204)" "A: a PR that is not [READY] is left alone"
assert_not_contains "$(cat "$TMP/gh/reads.log")" "checks acme/api 204" "A: and its checks are not read"
title 204 "[READY]: T1.5 done"
assert_contains "$(review_rows 200)" "would-ci-rework: T1.1" "A: a dry run says it would send T1.1 back"
assert_eq "$S0" "$(cat "$TMP/state/state.json")" "A: and changes no state"
cycle
assert_eq "default|2" "$(launched_for 10)" "A: a red required check sends the worker back at the same tier"
REASON=$(node -e "console.log(require('$TMP/state/state.json').dispatches['T1.1'][1].reason)")
assert_eq "ci-failed: image build failed at ${H200:0:7} (run 777, step docker build); fix it on PR #200" "$REASON" "A: the reason names the check, the head, the run, the failed step and the PR"
wait_exit "10-2"
assert_contains "$(cat "$TMP/claude-log/T1.1.2.argv")" "ci-failed: image build" "A: the worker prompt carries it"
assert_eq "" "$(launched_for 11)" "A: nothing is sent back while a check is pending"
assert_eq "" "$(launched_for 12)" "A: nor for a check that is not required"
assert_eq "" "$(launched_for 13)" "A: nor for the stamp check"
assert_eq "default|2" "$(launched_for 14)" "A: a red [READY] PR with no VERIFIED stamp goes back too"
wait_exit "14-2"
cycle
assert_eq "" "$(launched_for 10)" "A: once per head"

checks 201 "[$RED,$OK]"
export CLAUDE_STUB_MODE_T1_2=pr-update
cycle
assert_eq "default|2" "$(launched_for 11)" "A: it goes back once the pending check has finished"
wait_exit "11-2"
stamp 201
cycle
assert_eq "" "$(launched_for 11)" "A: a new head that is red again is past maxEscalations 1"
assert_contains "$(alarm_detail escalation-cap)" "ci-failed: image build" "A: and escalation-cap names the check"

# No required check is set on the branch: every check counts.
checks 202 "[{\"name\":\"lint\",\"state\":\"FAILURE\",\"bucket\":\"fail\"}]"
cycle
assert_eq "default|2" "$(launched_for 12)" "A: with no required check, any red check sends the worker back"
wait_exit "12-2"
assert_contains "$(node -e "console.log(require('$TMP/state/state.json').dispatches['T1.3'][1].reason)")" "ci-failed: lint failed at" "A: a check with no run link is named alone"

# No session on this machine: an alarm, once per head.
node -e "const f='$TMP/state/state.json',fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));delete s.sessions['13'];fs.writeFileSync(f,JSON.stringify(s))"
checks 203 "[$RED]"
cycle
assert_contains "$(alarm_detail ci-redispatch-failed)" "T1.4" "A: a red PR with no session here raises ci-redispatch-failed"
cycle
assert_not_contains "$(alarm_codes)" "ci-redispatch-failed" "A: once per head"

# --- B. release --------------------------------------------------------------------
release() { OUT=$(fleet release "$@" 2>"$TMP/err"); EXIT=$?; }
st() { node -e "const s=require('$TMP/state/state.json'); console.log($1)"; }
set_pr() { node -e "const f='$TMP/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===$1).state='$2';fs.writeFileSync(f,JSON.stringify(a))"; }
release 14 --apply
assert_eq "64" "$EXIT" "B: a release needs a reason"
release 14 --apply --reason "lane was wrong"
assert_eq "1" "$EXIT" "B: a package with an open PR is refused"
assert_contains "$(cat "$TMP/err")" "#204 is open" "B: and the refusal names the PR"
set_pr 204 CLOSED
# The lane is widened in the issue.
node -e "const f='$TMP/gh/issues.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const i=a.find(x=>x.number===14);i.body=i.body.replace('[\"src/**\"]','[\"src/**\",\"Dockerfile\"]');fs.writeFileSync(f,JSON.stringify(a))"
cycle
assert_eq "" "$(launched_for 14)" "B: a closed session alone launches nothing"
release 14 --reason "lane was wrong"
assert_eq "0 true" "$EXIT $(st "Boolean(s.sessions[14])")" "B: a dry run keeps the session"
release 14 --apply --reason "lane was wrong"
assert_eq "0 false" "$EXIT $(st "Boolean(s.sessions[14])")" "B: --apply takes the session record away"
assert_eq "T1.5 14 2 lane was wrong" "$(st "(x=>[x.id,x.issue,x.attempt,x.reason].join(' '))(s.releases[0])")" "B: and records what was released and why"
cycle
assert_eq "default|3" "$(launched_for 14)" "B: the next cycle launches the package again, as attempt 3"
LANE=$(node -e "console.log(JSON.parse(require('fs').readFileSync(require('$TMP/state/state.json').sessions[14].worktree+'/.agentic/cells/feat/t1-5/SCOPE.json','utf8')).allowedPaths.join())")
assert_eq "src/**,Dockerfile" "$LANE" "B: on the lane the issue names now"
release 14 --apply --reason again
assert_eq "1" "$EXIT" "B: a running session is refused"
release 99 --apply --reason x
assert_eq "1" "$EXIT" "B: an issue with no session is refused"
set_pr 202 MERGED
release 12 --apply --reason x
assert_contains "$(cat "$TMP/err")" "merged" "B: a merged package is refused"

finish
