#!/usr/bin/env bash
# The ready-for-review stage (src/ready.js, cycle.js): with readyForReview set,
# each cycle labels an open PR `ready-for-review` when a person is its next
# step and takes the label off when fleet is. Part 1 runs each classifier rule
# on a fixture PR through `node -e`, and a 300-PR list with comments, read from
# a file and never passed as an argument. Part 2 drives `fleet cycle` against a
# real git remote, the plugin scripts and the gh stub: add, remove once the
# head moves, the dry run, a write failure, and a config without the option.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
SRC="$(cd .. && pwd -P)/src"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
assert_file "$SRC/ready.js" "ready.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

H1=1111111111111111111111111111111111111111
H2=2222222222222222222222222222222222222222

# --- Part 1: each rule, first match wins -------------------------------------
# cls <pr-overrides-json> [ctx-overrides-json]: the classification of one PR
# that, with no overrides, is [READY], green, VERIFIED and REVIEWED at H1. The
# fixture goes through a file, so no list is ever a process argument.
cls() {
  printf '%s' "${1:-{\}}" > "$TMP/pr.json"; printf '%s' "${2:-{\}}" > "$TMP/ctx.json"
  node -e "
    const fs = require('fs'); const { classify } = require('$SRC/ready.js');
    const x = JSON.parse(fs.readFileSync('$TMP/pr.json', 'utf8')); const ctx = JSON.parse(fs.readFileSync('$TMP/ctx.json', 'utf8'));
    const pr = { number: 7, title: '[READY]: T1.1 done', headRefName: 'feat/t1-1', headRefOid: '$H1', labels: [],
      statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED' }, { name: 'lint', conclusion: 'SKIPPED' }, { context: 'ext', state: 'SUCCESS' }],
      comments: [{ body: 'VERIFIED: test @ $H1\n\ntest: ok' }, { body: 'REVIEWED: r1 @ $H1' }], ...x };
    const [row] = classify({ prs: [pr], live: [], held: [], records: {}, ...ctx });
    console.log((row.ready ? 'ready' : 'not') + ' | ' + row.state);"
}
NOREV='"comments":[{"body":"VERIFIED: test @ '$H1'\n\ntest: ok"}]'
assert_eq "not | marked [WIP]" "$(cls '{"title":"[WIP]: T1.1"}')" "R1: a [WIP] title is not ready"
assert_eq "not | marked [BLOCKED]" "$(cls '{"title":"[BLOCKED]: T1.1"}' '{"live":["feat/t1-1"]}')" "R1: a [BLOCKED] title is not ready, before a live worker"
assert_eq "not | worker running" "$(cls '{}' '{"live":["feat/t1-1"]}')" "R2: a live worker on the head branch is not ready"
assert_eq "ready | not a package PR (no CI checks)" "$(cls '{"title":"Bump deps","statusCheckRollup":[]}')" "R3: no [READY] and no checks is ready"
assert_eq "not | CI red" "$(cls '{"statusCheckRollup":[{"name":"t","conclusion":"FAILURE","status":"COMPLETED"},{"name":"u","status":"IN_PROGRESS","conclusion":""}]}')" "R4: a failed check is CI red"
assert_eq "not | CI red" "$(cls '{"statusCheckRollup":[{"context":"ext","state":"ERROR"}]}')" "R4: a status context in ERROR is CI red"
assert_eq "not | CI running" "$(cls '{"statusCheckRollup":[{"name":"t","status":"IN_PROGRESS","conclusion":""},{"name":"u","conclusion":"NEUTRAL"}]}')" "R4: a check in progress is CI running"
assert_eq "not | CI running" "$(cls '{"title":"Bump deps","statusCheckRollup":[{"context":"ext","state":"PENDING"}]}')" "R4: a pending status on a non-package PR is CI running"
assert_eq "ready | not a package PR" "$(cls '{"title":"Bump deps"}')" "R5: green and no [READY] is ready"
# R6 judges the stamp half of the rule, so its checks all skipped: no CI run
# that ran stands in for the stamp.
SKIPPED='"statusCheckRollup":[{"name":"lint","conclusion":"SKIPPED"}]'
assert_eq "not | no VERIFIED stamp at 1111111" "$(cls '{'"$SKIPPED"',"comments":[{"body":"VERIFIED: test @ '$H2'"},{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: a VERIFIED stamp at another head is not ready"
assert_eq "not | no VERIFIED stamp at 1111111" "$(cls '{'"$SKIPPED"',"comments":[{"body":"Evidence:\nVERIFIED: test @ '$H1'"},{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: a VERIFIED line that is not the comment's first is not a stamp"
# A green CI run at the head is the evidence (Q0.6): no stamp is needed.
assert_eq "ready | reviewer passed" "$(cls '{"comments":[{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: a green, unstamped [READY] PR is verified by CI"
assert_eq "ready | reviewer passed" "$(cls '{"comments":[{"body":"VERIFIED: test @ '$H2'"},{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: a stale stamp with green checks is verified by CI"
assert_eq "ready | reviewer passed" "$(cls '{"statusCheckRollup":[{"name":"READY PRs carry a current VERIFIED stamp","conclusion":"SUCCESS"},{"name":"test","conclusion":"SUCCESS"}],"comments":[{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: the stamp check, once green, beside a green check"
assert_eq "not | no VERIFIED stamp at 1111111" "$(cls '{"statusCheckRollup":[{"name":"READY PRs carry a current VERIFIED stamp","conclusion":"SUCCESS"}],"comments":[{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: the stamp check alone is not a CI run"
assert_eq "not | CI running" "$(cls '{"statusCheckRollup":[{"name":"test","status":"IN_PROGRESS","conclusion":""}],"comments":[{"body":"REVIEWED: r1 @ '$H1'"}]}')" "R6: an unstamped PR with a check pending waits on CI"
assert_eq "ready | reviewer passed" "$(cls)" "R7: REVIEWED at the head is ready"
assert_eq "ready | reviewer passed" "$(cls '{}' '{"records":{"7":{"r1":{"headSha":"'$H1'","kind":"failed"}}}}')" "R7: a pass at the head wins over a recorded failure"
FAILED='{"records":{"7":{"r1":{"headSha":"'$H1'","kind":"failed","reason":"x"}}}'
assert_eq "not | rework pending" "$(cls "{$NOREV}" "$FAILED}")" "R9: a review failed at the head, not held, is rework pending"
assert_eq "not | rework pending" "$(cls '{"comments":[{"body":"VERIFIED: test @ '$H1'"},{"body":"Review by r1 failed at '$H1'.\n\nFindings:\n- x"}]}')" "R9: a failure comment at the head counts as a failed review"
assert_contains "$(cls "{$NOREV}" "$FAILED,\"held\":[7]}")" "ready | review failed at 1111111; package held" "R8: a review failed at the head of a held package is ready"
assert_eq "not | reviewer not finished at head" "$(cls "{$NOREV}" '{"records":{"7":{"r1":{"headSha":"'$H2'","kind":"failed"}}}}')" "R9: a failure at an older head is not this head's"
for k in invalid timeout wrote; do
  assert_eq "ready | no valid review at head ($k); fleet will not review again" "$(cls "{$NOREV}" '{"records":{"7":{"r1":{"headSha":"'$H1'","kind":"'$k'"}}}}')" "R10: a review recorded $k at the head is ready"
done
assert_eq "not | reviewer not finished at head" "$(cls "{$NOREV}")" "R11: otherwise the reviewer is not finished"
assert_eq "not | rework pending" "$(cls "{$NOREV}" '{"records":{"7":{"r1":{"headSha":"'$H1'","kind":"invalid"},"r2":{"headSha":"'$H1'","kind":"failed"}}}}')" "R9 before R10: a failure at the head is rework, whatever else is recorded"

# 300 PRs, each with comments, read from a file: no argument-length failure.
node -e "
  const prs = [];
  for (let n = 1; n <= 300; n++) prs.push({ number: n, title: '[READY]: P' + n, headRefName: 'feat/p' + n, headRefOid: '$H1', labels: [],
    statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }],
    comments: Array.from({ length: 20 }, (_, i) => ({ body: (i === 0 ? 'VERIFIED: test @ $H1\n' : 'note ') + 'x'.repeat(2000) })).concat(n % 2 ? [{ body: 'REVIEWED: r @ $H1' }] : []) });
  require('fs').writeFileSync('$TMP/many.json', JSON.stringify(prs));"
assert_eq "12000000" "$(( $(wc -c < "$TMP/many.json") / 1000000 * 1000000 ))" "300: the fixture is about 12 MB, far over any argument limit"
OUT=$(node -e "const { classify } = require('$SRC/ready.js'); const rows = classify({ prs: JSON.parse(require('fs').readFileSync('$TMP/many.json', 'utf8')), live: [], held: [], records: {} }); console.log(rows.length, rows.filter(r => r.ready).length)" 2>&1)
assert_eq "300 150" "$OUT" "300: every PR is classified, half reviewed and ready"

# --- Part 2: the cycle stage -------------------------------------------------
git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init && git -C "$TMP/api" push -q -u origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" GH_BIN="$STUB/gh"
unset CLAUDECODE

# One package T1.1 (#10) with PR #200 [READY], green, VERIFIED and REVIEWED at
# H1; PR #201 is someone's [WIP] that already carries the label; PR #202 is on
# another base and is never read.
node - "$TMP/gh" "$H1" <<'JS'
const fs = require('fs'); const [dir, h1] = process.argv.slice(2);
const body = '**Part of** #1 · **Phase 0 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"feat/t1-1","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n';
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 Package one', body, state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:x'] },
], null, 2));
const green = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const pr = (n, title, branch, x) => ({ number: n, title, body: 'Closes #10', state: 'OPEN', baseRefName: 'main', headRefName: branch, headRefOid: h1,
  isDraft: false, url: `https://example.invalid/pr/${n}`, repo: 'acme/api', statusCheckRollup: green, labels: [], ...x });
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([
  pr(200, '[READY]: T1.1 done', 'feat/t1-1'),
  pr(201, '[WIP]: experiments', 'exp', { labels: ['ready-for-review'] }),
  pr(202, 'Elsewhere', 'other', { baseRefName: 'release' }),
], null, 2));
fs.writeFileSync(`${dir}/comments.json`, JSON.stringify({ 'acme/api#200': [
  { id: 1, body: `VERIFIED: test @ ${h1}\n\ntest: true\nok`, created_at: '2026-11-16T00:00:00Z' },
  { id: 2, body: `REVIEWED: r1 @ ${h1}`, created_at: '2026-11-16T00:01:00Z' },
] }, null, 2));
fs.writeFileSync(`${dir}/writes.log`, ''); fs.writeFileSync(`${dir}/reads.log`, '');
JS

write_config() { # extra top-level json fields
  cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 99 $1
}
JSON
}
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
cycle() { OUT=$(fleet cycle "$@" --json 2>"$TMP/cycle.err"); EXIT=$?; }
jq_out() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }
labels_writes() { grep '^pr-label ' "$TMP/gh/writes.log" | sort | tr '\n' '|'; }
pr_labels() { node -e "console.log((JSON.parse(require('fs').readFileSync('$TMP/gh/prs.json','utf8')).find(x=>x.number===$1).labels||[]).join(','))"; }
ready_row() { jq_out "(r.ready||[]).filter(x=>x.pr===$1).map(x=>(x.ready?'ready':'not')+' | '+x.state+' | '+x.change).join()"; }
rendered() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(require('$SRC/report.js').render(r))"; }

# A. Without readyForReview: no PR list is read for review and no label written.
write_config ''
cycle --apply
assert_eq "0" "$EXIT" "A: the cycle exits 0"
assert_not_contains "$(cat "$TMP/gh/reads.log")" "pulls-for-review" "A: no PR list for review is read"
assert_eq "" "$(labels_writes)" "A: no PR label is written"
assert_eq "undefined" "$(jq_out 'typeof r.ready')" "A: the report has no ready section"
assert_not_contains "$(rendered)" "Ready for review" "A: the rendered report has no Ready for review section"

# B. Dry run: r.ready recorded, nothing written.
write_config ', "readyForReview": true'
: > "$TMP/gh/reads.log"
cycle
assert_eq "0" "$EXIT" "B: the dry run exits 0"
assert_contains "$(cat "$TMP/gh/reads.log")" "pulls-for-review acme/api main" "B: the PRs open against the base ref are read"
assert_eq "ready | reviewer passed | would-add" "$(ready_row 200)" "B: #200 would gain the label"
assert_eq "not | marked [WIP] | would-remove" "$(ready_row 201)" "B: #201 would lose it"
assert_eq "" "$(ready_row 202)" "B: a PR on another base is not classified"
assert_eq "" "$(labels_writes)" "B: the dry run writes no label"
assert_eq "" "$(pr_labels 200)" "B: #200 carries no label"

# C. Apply: added to #200, removed from #201.
cycle --apply
assert_eq "0" "$EXIT" "C: the cycle exits 0"
assert_eq "pr-label 200 +ready-for-review|pr-label 201 -ready-for-review|" "$(labels_writes)" "C: one add and one remove"
assert_eq "ready-for-review" "$(pr_labels 200)" "C: #200 carries ready-for-review"
assert_eq "" "$(pr_labels 201)" "C: #201 no longer does"
assert_eq "ready | reviewer passed | added" "$(ready_row 200)" "C: r.ready records the add"
R=$(rendered)
assert_contains "$R" "**Ready for review**" "C: the rendered report has a Ready for review section"
assert_contains "$R" "acme/api#200: reviewer passed" "C: it lists the ready PR and its state"
assert_not_contains "$R" "acme/api#201" "C: and not the PR that is not ready"

# D. A second cycle changes nothing.
: > "$TMP/gh/writes.log"
cycle --apply
assert_eq "" "$(labels_writes)" "D: a label already right is not rewritten"
assert_eq "ready | reviewer passed | none" "$(ready_row 200)" "D: r.ready says no change"

# E. The head moves: the stamps are void and the label comes off. At the new
# head no check but the stamp check ran, so CI does not verify it either.
node -e "const f='$TMP/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const p=a.find(x=>x.number===200);p.headRefOid='$H2';p.statusCheckRollup=[{__typename:'CheckRun',name:'READY PRs carry a current VERIFIED stamp',status:'COMPLETED',conclusion:'SUCCESS'},{__typename:'CheckRun',name:'lint',status:'COMPLETED',conclusion:'SKIPPED'}];fs.writeFileSync(f,JSON.stringify(a,null,2))"
: > "$TMP/gh/writes.log"
cycle --apply
assert_eq "pr-label 200 -ready-for-review|" "$(labels_writes)" "E: the label is removed once the head moves"
assert_eq "not | no VERIFIED stamp at 2222222 | removed" "$(ready_row 200)" "E: r.ready says why"
assert_eq "" "$(pr_labels 200)" "E: #200 no longer carries it"

# F. A label write failure raises ready-label-write-failed and exits labelWriteFailed.
node -e "const f='$TMP/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const p=a.find(x=>x.number===200);p.headRefOid='$H1';p.labelFail=true;fs.writeFileSync(f,JSON.stringify(a,null,2))"
cycle --apply
assert_eq "1" "$EXIT" "F: the cycle exits labelWriteFailed (1)"
assert_contains "$(jq_out "r.alarms.map(a=>a.code).join(' ')")" "ready-label-write-failed" "F: ready-label-write-failed is raised"
assert_contains "$(jq_out "r.alarms.filter(a=>a.code==='ready-label-write-failed').map(a=>a.detail).join()")" "acme/api#200" "F: the alarm names the PR"
assert_eq "ready | reviewer passed | failed" "$(ready_row 200)" "F: r.ready records the failed write"

# H. Held, read by the cycle: #200 has only its VERIFIED stamp and a review
# recorded failed at its head in state.review. Dry runs, so nothing relaunches.
node -e "
  const fs = require('fs');
  const f = '$TMP/gh/prs.json'; const a = JSON.parse(fs.readFileSync(f, 'utf8')); const p = a.find(x => x.number === 200); delete p.labelFail; p.labels = []; fs.writeFileSync(f, JSON.stringify(a, null, 2));
  const c = '$TMP/gh/comments.json'; const cm = JSON.parse(fs.readFileSync(c, 'utf8')); cm['acme/api#200'] = cm['acme/api#200'].filter(x => /^VERIFIED/.test(x.body)); fs.writeFileSync(c, JSON.stringify(cm, null, 2));"
state_set() { # js mutating s
  node -e "const fs=require('fs'),f='$TMP/state/state.json';const s=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{};s.sessions=s.sessions||{};s.dispatches=s.dispatches||{};$1;fs.writeFileSync(f,JSON.stringify(s,null,2))"
}
write_config ', "readyForReview": true'
state_set "s.review={'acme/api':{inFlight:[],failed:{'200':{r1:{headSha:'$H1',kind:'failed',reason:'x'}}}}}"
cycle
assert_eq "not | rework pending | none" "$(ready_row 200)" "H1: a review failed at head, package not held: rework pending"
state_set "s.dispatches['T1.1']=[{n:1},{n:2},{n:3}]"
cycle
assert_contains "$(ready_row 200)" "ready | review failed at 1111111; package held" "H2: re-dispatched maxEscalations (2) times: held, ready"
state_set "s.dispatches={}; s.sessions['10']={issue:10,id:'T1.1',worker:'a',status:'retry',attempt:2,tier:'default',branch:'feat/t1-1',retry:{next:'review-failed',reason:'review-failed: x',why:'wip-cap'}}"
cycle
assert_eq "not | rework pending | none" "$(ready_row 200)" "H3: a retry waiting on capacity is not a hold"
state_set "s.sessions['10'].retry.why='no-progress: the last 3 reworks did not converge'"
cycle
assert_contains "$(ready_row 200)" "ready | review failed at 1111111; package held" "H4: a retry held by the progress check is held, ready"
state_set "delete s.sessions['10']"
node -e "const fs=require('fs');fs.writeFileSync('$TMP/gh/labels.json',JSON.stringify({10:['cell:active','worker:x']}))"
cycle
assert_contains "$(ready_row 200)" "ready | review failed at 1111111; package held" "H5: a package without agent-ready is held, ready"
node -e "require('fs').writeFileSync('$TMP/gh/labels.json','{}')"

# I. The 300-PR list through tracker.listOpenPullsForReview and the gh stub:
# about 12 MB read from gh's stdout, classified, no argument-length failure.
mkdir -p "$TMP/gh300"
node -e "
  const fs = require('fs'); const prs = JSON.parse(fs.readFileSync('$TMP/many.json', 'utf8')); const comments = {};
  for (const p of prs) { comments['acme/api#' + p.number] = p.comments; delete p.comments; Object.assign(p, { state: 'OPEN', repo: 'acme/api' }); }
  fs.writeFileSync('$TMP/gh300/prs.json', JSON.stringify(prs)); fs.writeFileSync('$TMP/gh300/comments.json', JSON.stringify(comments));"
OUT=$(GH_STUB_DIR="$TMP/gh300" node -e "
  const { Tracker } = require('$SRC/tracker.js'); const { classify } = require('$SRC/ready.js');
  const l = new Tracker({ gh: '$STUB/gh', git: 'git' }).listOpenPullsForReview('acme/api', 'main');
  if (!l.ok) { console.log('list failed: ' + l.error); process.exit(0); }
  const rows = classify({ prs: l.pulls, live: [], held: [], records: {} }); console.log(rows.length, rows.filter(r => r.ready).length)" 2>&1)
assert_eq "300 150" "$OUT" "I: 300 PRs with comments read through the tracker classify without an argument-length failure"

# G. readyForReview must be a boolean.
write_config ', "readyForReview": "yes"'
cycle
assert_eq "64" "$EXIT" "G: a non-boolean readyForReview is a config error"
assert_contains "$(cat "$TMP/cycle.err")" "readyForReview" "G: the error names the field"

finish
