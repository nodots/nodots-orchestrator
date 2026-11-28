#!/usr/bin/env bash
# The progress check (src/progress.js): a review-failed package whose reworks
# stop converging is held before re-dispatch: agent-ready removed, one comment
# per head on the package issue, alarm no-progress, no worker launched. A
# person who re-adds agent-ready overrules the hold until the PR has a new head.
#
# Unit cases for each of the seven rules and the verdict history through
# `node -e`; then cycles end to end through `fleet cycle` with the gh, claude
# and reviewer stubs, as review-stage.test.sh drives them.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
SRC="$(cd .. && pwd -P)/src"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
assert_file "$SRC/progress.js" "progress.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- decide: one fixture history per rule ----------------------------------------
dec() { node -e "const p=require('$SRC/progress.js'); const F=(file,claim)=>({file,line:1,claim}); const V=(verdict,...findings)=>({head:'a'.repeat(40),verdict,findings}); const d=p.decide([$1]); console.log(d.decision+' '+d.rule)" 2>&1; }
assert_eq "continue passed" "$(dec "V('fail',F('a.js','the guard is inverted')),V('pass',F('a.js','checked it'))")" "rule 1 passed: the latest verdict is pass"
assert_eq "hold needs-decision" "$(dec "V('fail',F('a.js','The package issue does not say which field wins'))")" "rule 2 needs-decision: the package issue does not say"
assert_eq "hold needs-decision" "$(dec "V('fail',F('a.js','retry policy is NOT YET DECIDED'))")" "rule 2 needs-decision: case-insensitive"
assert_eq "hold needs-decision" "$(dec "V('fail',F('a.js','fixtures are hand-written'))")" "rule 2 needs-decision: an EDI-specific term, ported as-is"
assert_eq "hold repeat" "$(dec "V('fail',F('src/widget.js','counter overflows boundary checking')),V('fail',F('lib/widget.js','the counter overflows when boundary is reached'))")" "rule 3 repeat: same basename, half the smaller word set shared, line ignored"
assert_eq "continue converging" "$(dec "V('fail',F('a.js','counter overflows boundary'),F('b.js','x')),V('fail',F('c.js','counter overflows boundary'))")" "rule 3: a different basename is no repeat"
assert_eq "continue flat" "$(dec "V('fail',F('a.js','counter overflows boundary')),V('fail',F('a.js','missing translation strings'))")" "rule 3: the same file with other words is no repeat"
assert_eq "continue first-review" "$(dec "V('fail',F('a.js','the guard is inverted'))")" "rule 4 first-review: one verdict"
assert_eq "hold not-converging" "$(dec "V('fail',F('a.js','alpha1 alpha2')),V('fail',F('b.js','bravo1 bravo2')),V('fail',F('c.js','charlie1 charlie2'))")" "rule 5 not-converging: three verdicts, latest count >= two rounds earlier"
assert_eq "continue converging" "$(dec "V('fail',F('a.js','alpha1 alpha2'),F('b.js','bravo1 bravo2')),V('fail',F('c.js','charlie1 charlie2'))")" "rule 6 converging: latest count < previous"
assert_eq "continue flat" "$(dec "V('fail',F('a.js','alpha1 alpha2')),V('fail',F('b.js','bravo1 bravo2'))")" "rule 7 flat"
assert_eq "true" "$(node -e "const p=require('$SRC/progress.js'); console.log(!p.words('about these widgets').has('about') && p.words('about these widgets').has('widgets'))")" "significant words drop the stop list"
assert_eq "2,1" "$(node -e "const p=require('$SRC/progress.js'); console.log(p.decide([{head:'a',verdict:'fail',findings:[{file:'a',line:1,claim:'x'},{file:'b',line:1,claim:'y'}]},{head:'b',verdict:'fail',findings:[{file:'c',line:1,claim:'z'}]}]).counts.join())")" "counts: findings per review, oldest first"

# --- history: one entry per head, from the review stage's files -----------------
H=$TMP/hist; mkdir -p "$H/review"
SHA_A=$(printf 'a%.0s' $(seq 40)); SHA_B=$(printf 'b%.0s' $(seq 40))
plant() { # dir repo pr sha verdict-json age-seconds
  mkdir -p "$H/review/$1"
  printf '# Review of %s PR #%s at %s\n\nrest\n' "$2" "$3" "$4" > "$H/review/$1/prompt.md"
  printf '%s\n' "$5" > "$H/review/$1/verdict.json"
  node -e "const t=Date.now()/1000-$6; require('fs').utimesSync('$H/review/$1/verdict.json',t,t)"
}
FAIL1='{"verdict":"fail","findings":[{"file":"a.js","line":1,"claim":"one","evidence":"e"}]}'
FAIL2='{"verdict":"fail","findings":[{"file":"a.js","line":1,"claim":"one","evidence":"e"},{"file":"b.js","line":2,"claim":"two","evidence":"e"}]}'
PASS='{"verdict":"pass","findings":[{"file":"a.js","line":1,"claim":"ok","evidence":"e"}]}'
plant "api-200-r1-aaaaaaa" acme/api 200 "$SHA_A" "$FAIL2" 300
plant "api-200-r2-aaaaaaa" acme/api 200 "$SHA_A" "$FAIL1" 200
plant "api-200-r3-aaaaaaa" acme/api 200 "$SHA_A" "$PASS" 100
plant "api-200-r1-bbbbbbb" acme/api 200 "$SHA_B" "$PASS" 50
plant "api-200-r9-ccccccc" acme/api 200 "$SHA_B" 'not json' 40
# Head c: first verdict before b's, last after it, so first-mtime order (a, c, b) is not last-mtime order (a, b, c).
SHA_C=$(printf 'c%.0s' $(seq 40))
plant "api-200-r1-ccccccc" acme/api 200 "$SHA_C" "$FAIL2" 250
plant "api-200-r2-ccccccc" acme/api 200 "$SHA_C" "$PASS" 5
plant "api-2000-r1-aaaaaaa" acme/api 2000 "$SHA_A" "$FAIL2" 10
plant "api-200-x-aaaaaaa" other/api 200 "$SHA_A" "$FAIL2" 10
hist() { node -e "const p=require('$SRC/progress.js'); console.log(JSON.stringify(p.history({stateDir:'$H'},'acme/api',200).map(v=>[v.head.slice(0,1),v.verdict,v.findings.length])))"; }
assert_eq '[["a","fail",1],["c","fail",2],["b","pass",1]]' "$(hist)" "history: two reviewers failing at one head are one round (the latest fail); heads by first mtime; unparseable, other-PR and other-repo files skipped"
assert_eq "[]" "$(node -e "console.log(JSON.stringify(require('$SRC/progress.js').history({stateDir:'$TMP/none'},'acme/api',200)))")" "history: no review dir is an empty history"

# --- cycles: a real remote, a review policy, the stubs -----------------------------
git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init && git -C "$TMP/api" push -q -u origin main
fixture_standards "$TMP/api"
printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": [], "review": {"passes": 1}}\n' > "$TMP/api/.claude/standards.json"
git -C "$TMP/api" commit -qam "fixture: review policy" && git -C "$TMP/api" push -q origin main

STUB="$TMP/stub"; RLOG="$TMP/reviewer-log"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
cp "$HERE/stubs/reviewer.sh" "$STUB/reviewer"; chmod +x "$STUB/reviewer"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" REVIEWER_STUB_LOG="$RLOG" REVIEWER_STUB_VERDICT=fail
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE

# T1.1 (#10, PR #200): a local worker. T1.2 (#11, PR #201): an external worker, no session record.
scope_body() { # branch
  printf '**Part of** #1 · **Phase 0 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"
}
node - "$TMP/gh" "$(scope_body feat/t1-1 | base64 | tr -d '\n')" "$(scope_body feat/t1-2 | base64 | tr -d '\n')" <<'JS'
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
  "pluginRoot": "$PLUGIN", "maxEscalations": 5, "noMovementLimit": 50, "sessionTimeoutMinutes": 5,
  "reviewers": [{ "name": "stub-a", "argv": ["$STUB/reviewer", "{prompt}", "{worktree}", "{out}"] }]
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); EXIT=$?; }
wait_exit() { local f="$TMP/state/logs/$1.exit" i=0; until [ -f "$f" ] || [ $i -ge 60 ]; do sleep 0.5; i=$((i + 1)); done; [ -f "$f" ]; }
jq_out() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }
alarm_codes() { jq_out "r.alarms.map(a=>a.code).join(' ')"; }
alarm_detail() { jq_out "r.alarms.filter(a=>a.code==='$1').map(a=>a.detail).join(' | ')"; }
pr_head() { node -e "console.log(require('$TMP/gh/prs.json').find(x=>x.number===$1).headRefOid)"; }
add_verified() { node -e "const f='$TMP/gh/comments.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const k='acme/api#$1';a[k]=[...(a[k]||[]),{id:Date.now(),body:'VERIFIED: test @ '+process.argv[1]+'\n\ntest: true\nok',created_at:new Date().toISOString()}];fs.writeFileSync(f,JSON.stringify(a,null,2))" "$(pr_head $1)"; }
issue_comments() { node -e "const c=require('$TMP/gh/comments.json')['acme/host#$1']||[]; process.stdout.write(c.map(x=>x.body).join('\n<<>>\n'))"; }
hold_count() { node -e "const c=require('$TMP/gh/comments.json')['acme/host#$1']||[]; console.log(c.filter(x=>x.body.includes('Held by the progress check at')).length)"; }
labels_of() { node -e "console.log((require('$TMP/gh/labels.json')[$1]||[]).join(' '))"; }
launches() { compgen -G "$TMP/claude-log/$1.*.argv" | wc -l | tr -d ' '; }
wait_verdicts() { wait_for_count "$TMP/state/review" "api-$1-stub-a-*/exit" "$2"; }
# An older round planted in the review stage's own layout, before the first real review.
plant_round() { # pr sha verdict-json
  local d="$TMP/state/review/api-$1-old-${2:0:7}"; mkdir -p "$d"
  printf '# Review of acme/api PR #%s at %s\n' "$1" "$2" > "$d/prompt.md"
  printf '%s\n' "$3" > "$d/verdict.json"
  node -e "const t=Date.now()/1000-3600; require('fs').utimesSync('$d/verdict.json',t,t)"
}

# --- setup: two PRs, each verified -------------------------------------------------
export CLAUDE_STUB_MODE_T1_1=pr CLAUDE_STUB_MODE_T1_2=pr
fleet launch 10 --apply >/dev/null 2>&1; wait_exit 10-1
fleet launch 11 --apply >/dev/null 2>&1; wait_exit 11-1
add_verified 200; add_verified 201
export CLAUDE_STUB_MODE_T1_1=pr-update CLAUDE_STUB_MODE_T1_2=silent
# T1.1's earlier round had three findings, none like the stub's: its first real fail converges.
plant_round 200 "$(printf 'd%.0s' $(seq 40))" '{"verdict":"fail","findings":[{"file":"src/p.txt","line":1,"claim":"alpha1 alpha2","evidence":"e"},{"file":"src/q.txt","line":1,"claim":"bravo1 bravo2","evidence":"e"},{"file":"src/r.txt","line":1,"claim":"charlie1 charlie2","evidence":"e"}]}'
# T1.2's earlier round is the stub's own finding: its first real fail repeats it.
plant_round 201 "$(printf 'e%.0s' $(seq 40))" '{"verdict":"fail","findings":[{"file":"src/x.txt","line":7,"claim":"the guard is inverted","evidence":"e"}]}'
# T1.2 is an external worker's: no session record on this machine.
node -e "const f='$TMP/state/state.json',fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));delete s.sessions[11];fs.writeFileSync(f,JSON.stringify(s,null,2))"

# --- cycle 1: reviewers launch at the first heads ------------------------------------
cycle
assert_eq "2" "$(jq_out "r.review.filter(x=>x.action==='launched').length")" "cycle 1: a reviewer per PR"
wait_verdicts 200 1; wait_verdicts 201 1

# --- cycle 2: both fail. T1.1 converges (3 -> 2) and is re-dispatched; T1.2 repeats ----
cycle
assert_eq "1" "$(jq_out "r.launched.filter(l=>l.issue===10).length")" "converging: the local worker is re-dispatched as before"
assert_eq "0" "$(hold_count 10)" "converging: no hold comment"
assert_contains " $(labels_of 10) " " agent-ready " "converging: agent-ready kept"
assert_contains "$(alarm_detail review-redispatch-failed)" "T1.2" "no session record: review-redispatch-failed is raised as before"
assert_contains "$(alarm_detail no-progress)" "T1.2" "no session record, repeated finding: alarm no-progress names the package"
assert_contains "$(alarm_detail no-progress)" "repeat" "no-progress names the reason"
assert_not_contains " $(labels_of 11) " " agent-ready " "no session record: agent-ready removed"
assert_eq "1" "$(hold_count 11)" "no session record: one hold comment on the package issue"
assert_contains "$(issue_comments 11)" "Settle the cause, then add \`agent-ready\` back to resume." "the hold comment says how to resume"
assert_contains "$(issue_comments 11)" "Findings per review, oldest first: 1, 2." "the hold comment gives the counts per review"
assert_contains "$(issue_comments 11)" "- src/x.txt:3 the guard is inverted" "the hold comment lists the evidence"
assert_eq "1" "$(launches T1.2)" "no session record: no worker launched beyond the one that opened the PR"
wait_exit 10-2

# --- cycle 3: T1.1's new head is verified and reviewed -----------------------------
add_verified 200
cycle
wait_verdicts 200 2

# --- cycle 4: the same findings again at the new head: T1.1 is held ------------------
H200=$(pr_head 200)
DRY=$(fleet cycle --json 2>/dev/null)
assert_contains "$DRY" "dry run: would remove agent-ready" "dry run: the report names the hold it would make"
assert_eq "0" "$(hold_count 10)" "dry run: no comment written"
assert_contains " $(labels_of 10) " " agent-ready " "dry run: agent-ready not removed"
cycle
assert_contains "$(alarm_detail no-progress)" "T1.1" "repeat: alarm no-progress names the package"
assert_contains "$(alarm_detail no-progress)" "repeat" "repeat: the alarm names the reason"
assert_not_contains " $(labels_of 10) " " agent-ready " "repeat: agent-ready removed"
assert_eq "1" "$(hold_count 10)" "repeat: one hold comment"
assert_contains "$(issue_comments 10)" "Held by the progress check at \`${H200:0:7}\` before re-dispatch: **repeat" "repeat: the comment names the head and the reason"
assert_eq "0" "$(jq_out "r.launched.filter(l=>l.issue===10).length")" "repeat: no worker launched"
assert_eq "2" "$(launches T1.1)" "repeat: still two attempts"
assert_eq "retry|review-failed" "$(node -e "const s=require('$TMP/state/state.json').sessions[10]; console.log(s.status+'|'+s.retry.next)")" "repeat: the request is kept for retry"
assert_eq "alarm" "$(jq_out r.outcome)" "no-progress makes the cycle an alarm"

# --- cycle 5: still no agent-ready: held, no second comment -------------------------
cycle
assert_contains "$(jq_out "JSON.stringify(r.held)")" "held: no agent-ready label" "without agent-ready the request waits"
assert_eq "1" "$(hold_count 10)" "no second comment while waiting"

# --- cycle 6: a person re-adds agent-ready at the same head: re-dispatched -----------
"$STUB/gh" issue edit 10 --add-label agent-ready >/dev/null
cycle
assert_eq "1" "$(jq_out "r.launched.filter(l=>l.issue===10).length")" "agent-ready re-added at the same head: re-dispatched"
assert_eq "1" "$(hold_count 10)" "agent-ready re-added: no second comment"
assert_not_contains "$(alarm_codes)" "no-progress" "agent-ready re-added: no second no-progress alarm"
wait_exit 10-3

finish
