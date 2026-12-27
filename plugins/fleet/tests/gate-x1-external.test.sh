#!/usr/bin/env bash
# XV1 gate, program X phase 1 end to end in fleet, with no EDI script: an
# external worker's package is assigned by a cycle and launched by nobody;
# `fleet claim` pushes its scope commit and starts the worker; its PR fails
# review twice with the same finding at two heads, so the progress check holds
# it (agent-ready removed, one comment, no-progress) and the PR is labeled
# ready-for-review; a coordinator re-adds agent-ready, `fleet claim --resume`
# restarts the worker on the repeated finding, the new head takes the label
# off, and a passing review at that head puts it back. Then a claim of a
# package whose worker:c a non-coordinator applied is refused, and the opt-in
# require-fleet-worker hook guards the claimed worktree.
#
# Fixture: one bare remote, the real sync-cells.sh and assign-cells.sh, the gh,
# claude and reviewer stubs; readyForReview, coordinators ["coordinator"] (the
# gh stub's login), worker c external, maxEscalations 3. The suite plays the
# external worker's own push between the two reviews, and CI going green.
#
# Packages (fixtures/xv1/seed.js): P1.1 (#20), queued for assignment; Q1.1
# (#21), added at step 5, labeled worker:c by jack.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
HOOK="$PLUGIN/hooks/require-fleet-worker.cjs"
assert_file "$FLEET" "fleet.js exists"
assert_file "$HOOK" "require-fleet-worker.cjs exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# The machine's identity and a surrounding fleet session's variables stay out.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL
unset FLEET_WORKER_ID FLEET_ISSUE FLEET_PACKAGE FLEET_ONLY_ISSUE CLAUDECODE

# --- a bare remote with main, standards and a one-pass review policy -----------
git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email ada@example.invalid; git -C "$TMP/api" config user.name "Ada Human"
mkdir -p "$TMP/api/src"; printf '# api\n' > "$TMP/api/README.md"; printf 'x\n' > "$TMP/api/src/index.js"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init
fixture_standards "$TMP/api"
printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": [], "review": {"passes": 1}}\n' > "$TMP/api/.claude/standards.json"
git -C "$TMP/api" commit -qam "fixture: review policy" && git -C "$TMP/api" push -q -u origin main

# --- stubs ---------------------------------------------------------------------
STUB="$TMP/stub"; RLOG="$TMP/reviewer-log"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
cp "$HERE/stubs/reviewer.sh" "$STUB/reviewer"; chmod +x "$STUB/reviewer"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" REVIEWER_STUB_LOG="$RLOG" REVIEWER_STUB_VERDICT=fail
export FLEET_STUB_LOGIN=coordinator
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
node "$HERE/fixtures/xv1/seed.js" "$TMP/gh"

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "c": { "mode": "external" } },
  "coordinators": ["coordinator"],
  "readyForReview": true,
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 3, "noMovementLimit": 99,
  "reviewers": [{ "name": "stub-a", "argv": ["$STUB/reviewer", "{prompt}", "{worktree}", "{out}"] }]
}
JSON
BRANCH=feat/p1-1-external
WT="$TMP/worktrees/api-p1-1"

fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); EXIT=$?; }
jq_out() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }
alarm_codes() { jq_out "r.alarms.map(a=>a.code).sort().join(' ')"; }
alarm_detail() { jq_out "r.alarms.filter(a=>a.code==='$1').map(a=>a.detail).join(' | ')"; }
remote_sha() { git --git-dir "$TMP/api.git" rev-parse --verify --quiet "refs/heads/$1"; }
pr_field() { node -e "const p=JSON.parse(require('fs').readFileSync('$TMP/gh/prs.json','utf8')).find(x=>x.headRefName==='$1'&&x.state==='OPEN'); console.log(p ? p[process.argv[1]] : '')" "$2"; }
labels_of() { node -e "console.log((JSON.parse(require('fs').readFileSync('$TMP/gh/labels.json','utf8'))[$1]||[]).join(' '))"; }
hold_count() { node -e "const c=JSON.parse(require('fs').readFileSync('$TMP/gh/comments.json','utf8'))['acme/host#$1']||[]; console.log(c.filter(x=>x.body.includes('Held by the progress check')).length)"; }
pr_label_writes() { grep -c "^pr-label $1 $2\$" "$TMP/gh/writes.log"; }
# green <pr> <head>: the PR's head is <head>, its checks pass, and it carries a
# VERIFIED stamp at <head>: what the worker's standards run and CI leave.
green() {
  node - "$TMP/gh" "$1" "$2" <<'JS'
const fs = require('fs'); const [dir, n, head] = process.argv.slice(2);
const rw = (f, fn) => { const p = `${dir}/${f}`; const v = JSON.parse(fs.readFileSync(p, 'utf8')); fn(v); fs.writeFileSync(p, JSON.stringify(v, null, 2)); };
rw('prs.json', prs => { const p = prs.find(x => x.number === Number(n)); p.headRefOid = head; p.baseRefName = 'main';
  p.statusCheckRollup = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }]; });
rw('checks.json', k => { k[`acme/api#${n}`] = [{ name: 'test', state: 'SUCCESS', bucket: 'pass' }]; });
rw('comments.json', c => { const key = `acme/api#${n}`; c[key] = [...(c[key] || []), { id: Date.now(), body: `VERIFIED: test @ ${head}\n\ntest: true\nok`, created_at: new Date().toISOString() }]; });
JS
}
# pending <pr>: the PR's checks run again, as GitHub leaves them at a new head.
pending() {
  node - "$TMP/gh" "$1" <<'JS'
const fs = require('fs'); const [dir, n] = process.argv.slice(2);
const rw = (f, fn) => { const p = `${dir}/${f}`; const v = JSON.parse(fs.readFileSync(p, 'utf8')); fn(v); fs.writeFileSync(p, JSON.stringify(v, null, 2)); };
rw('prs.json', prs => { prs.find(x => x.number === Number(n)).statusCheckRollup = [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' }]; });
rw('checks.json', k => { k[`acme/api#${n}`] = [{ name: 'test', state: 'IN_PROGRESS', bucket: 'pending' }]; });
JS
}
wait_verdicts() { wait_for_count "$TMP/state/review" "api-$1-stub-a-*/exit" "$2" 30; }
# wait_head <pr> <not-sha>: the claude stub runs detached; poll until it has moved the PR head.
wait_head() {
  local i=0
  until [ "$(node -e "console.log((JSON.parse(require('fs').readFileSync('$TMP/gh/prs.json','utf8')).find(x=>x.number===$1)||{}).headRefOid||'')")" != "$2" ]; do
    [ "$i" -ge 300 ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}

# --- 1. a cycle assigns worker:c and launches nothing -------------------------------
cycle
assert_eq "0" "$EXIT" "1: the first cycle exits 0"
assert_eq "1" "$(grep -c '^edit 20 +worker:c' "$TMP/gh/writes.log")" "1: writes.log has +worker:c for P1.1"
assert_contains " $(labels_of 20) " " worker:c " "1: P1.1 carries worker:c"
assert_eq "" "$(jq_out "r.launched.map(l=>l.id).join(' ')")" "1: report.launched is empty"
assert_empty "$(ls "$TMP/claude-log")" "1: no claude session started"
assert_eq "" "$(remote_sha "$BRANCH")" "1: no package branch on origin"

# --- 2. fleet claim P c: the scope commit, the worker as c; a second claim refused --
export CLAUDE_STUB_MODE_P1_1=pr
OUT2=$(fleet claim 20 c 2>&1); RC=$?
assert_eq 0 "$RC" "2: fleet claim 20 c exits 0"
assert_nonempty "$(remote_sha "$BRANCH")" "2: origin has the package branch"
assert_contains "$(git --git-dir "$TMP/api.git" log --format=%s "main..$BRANCH" 2>/dev/null)" "P1.1: scope" "2: the branch carries the P1.1: scope commit"
assert_nonempty "$(git --git-dir "$TMP/api.git" show "$BRANCH:.agentic/cells/$BRANCH/SCOPE.json" 2>/dev/null)" "2: the lane is committed"
wait_for_file "$TMP/claude-log/P1.1.1.env"
assert_contains "$(cat "$TMP/claude-log/P1.1.1.env" 2>/dev/null)" "FLEET_WORKER_ID=c" "2: the stub claude recorded FLEET_WORKER_ID=c"
assert_contains "$(cat "$TMP/claude-log/P1.1.1.env" 2>/dev/null)" "cwd=$WT" "2: the worker runs in the claimed worktree"
i=0; until [ -n "$(pr_field "$BRANCH" number)" ] || [ $i -ge 150 ]; do sleep 0.1; i=$((i + 1)); done
PR=$(pr_field "$BRANCH" number)
HEAD1=$(pr_field "$BRANCH" headRefOid)
assert_nonempty "$PR" "2: the worker opened a PR"
assert_contains "$(pr_field "$BRANCH" title)" "[READY]:" "2: titled [READY]"
assert_eq "P1.1: scope" "$(git --git-dir "$TMP/api.git" log -1 --format=%s "$HEAD1~1" 2>/dev/null)" "2: the worker's commit sits on the scope commit"
OUT2=$(fleet claim 20 c 2>&1); RC=$?
assert_eq 1 "$RC" "2: a second fleet claim 20 c exits 1"
assert_contains "$OUT2" "already exists on origin" "2: it says the branch already exists on origin"
assert_eq "$HEAD1" "$(remote_sha "$BRANCH")" "2: the refused claim changes nothing on origin"

# --- 3. two failed reviews, one finding repeated: held, no-progress, ready-for-review
green "$PR" "$HEAD1"
cycle
assert_contains "$(jq_out "r.review.filter(x=>x.pr===$PR).map(x=>x.action).join()")" "launched" "3: a reviewer launches at the first head"
wait_verdicts "$PR" 1
cycle
assert_contains "$(jq_out "r.review.filter(x=>x.pr===$PR).map(x=>x.action).join()")" "failed" "3: the first review fails"
assert_not_contains "$(alarm_codes)" "no-progress" "3: one failed review is no hold (first-review)"
assert_contains " $(labels_of 20) " " agent-ready " "3: agent-ready kept after the first failure"
assert_eq "0" "$(pr_label_writes "$PR" +ready-for-review)" "3: rework pending: not yet ready-for-review"

# The external worker pushes a second head, with its stamp; CI is green.
printf 'second attempt\n' >> "$WT/src/P1.1.txt"
git -C "$WT" -c user.name=w -c user.email=w@example.invalid commit -qam "P1.1: attempt 2" && git -C "$WT" push -q origin HEAD 2>/dev/null
HEAD2=$(git -C "$WT" rev-parse HEAD)
assert_eq "$HEAD2" "$(remote_sha "$BRANCH")" "3: the second head is on origin"
green "$PR" "$HEAD2"
cycle
assert_contains "$(jq_out "r.review.filter(x=>x.pr===$PR).map(x=>x.action+' '+x.detail).join()")" "launched stub-a for P1.1 at ${HEAD2:0:7}" "3: a reviewer launches at the second head"
wait_verdicts "$PR" 2
cycle
assert_contains "$(jq_out "r.review.filter(x=>x.pr===$PR).map(x=>x.action).join()")" "failed" "3: the second review fails"
assert_eq "2" "$(grep -c "^Review by stub-a failed at " <(node -e "for (const c of JSON.parse(require('fs').readFileSync('$TMP/gh/comments.json','utf8'))['acme/api#$PR']||[]) console.log(c.body)"))" "3: two failure comments, at two heads"
assert_eq "1" "$(grep -c '^edit 20  *-agent-ready' "$TMP/gh/writes.log")" "3: writes.log has -agent-ready for P1.1"
assert_not_contains " $(labels_of 20) " " agent-ready " "3: P1.1 no longer carries agent-ready"
assert_eq "1" "$(hold_count 20)" "3: one Held by the progress check comment"
assert_contains "$(alarm_codes)" "no-progress" "3: report.alarms has no-progress"
assert_contains "$(alarm_detail no-progress)" "P1.1: repeat" "3: no-progress names the package and the repeat"
assert_eq "1" "$(pr_label_writes "$PR" +ready-for-review)" "3: writes.log has pr-label $PR +ready-for-review"
assert_eq "" "$(jq_out "r.launched.map(l=>l.id).join(' ')")" "3: still nothing launched"
cycle
assert_eq "1" "$(hold_count 20)" "3: a further cycle at the same head comments no more"

# --- 4. agent-ready back; --resume; a new head drops the label, a pass restores it ---
"$STUB/gh" issue edit 20 --repo acme/host --add-label agent-ready >/dev/null
git -C "$TMP/api" fetch -q origin
export CLAUDE_STUB_MODE_P1_1=pr-update
OUT4=$(fleet claim --resume 20 c 2>&1); RC=$?
assert_eq 0 "$RC" "4: fleet claim --resume 20 c exits 0"
wait_for_file "$TMP/claude-log/P1.1.2.argv"
ARGV=$(cat "$TMP/claude-log/P1.1.2.argv" 2>/dev/null)
assert_contains "$ARGV" "PR #$PR is open" "4: the resumed worker's prompt names the PR"
assert_contains "$ARGV" "src/x.txt:3 — the guard is inverted" "4: the prompt names the repeated finding"
assert_contains "$(cat "$TMP/claude-log/P1.1.2.env" 2>/dev/null)" "FLEET_WORKER_ID=c" "4: the resumed worker runs as c"
wait_head "$PR" "$HEAD2"
HEAD3=$(pr_field "$BRANCH" headRefOid)
assert_ne "$HEAD2" "$HEAD3" "4: the resumed worker pushed a new head"
assert_eq "$HEAD3" "$(remote_sha "$BRANCH")" "4: the new head is on origin"
# CI runs again at the new head. A green head is verified with no stamp
# (stamp.js verifiedAtHead), so the PR leaves ready-for-review here because
# its checks are pending, as GitHub leaves them after a push.
pending "$PR"
# The reviewer passes from here on. It is set before the next cycle because
# the sync keeps a PR's last cell label when no rule matches (sync-cells.sh
# derive: "no rule matched"), so P1.1 is still cell:awaiting-reviewer at the
# new head and a reviewer may launch there in that same cycle.
export "REVIEWER_STUB_VERDICT_$PR=pass"
cycle
assert_eq "1" "$(pr_label_writes "$PR" -ready-for-review)" "4: the new head: pr-label $PR -ready-for-review"
assert_contains "$(jq_out "(r.ready||[]).filter(x=>x.pr===$PR).map(x=>x.state+' '+x.change).join()")" "CI running removed" "4: removed because the checks run again at the new head"
green "$PR" "$HEAD3"
# Whichever cycle launched the reviewer at HEAD3, at most three more see it
# launch, finish and be judged, and the label go back on.
NOTES=""; ALARMS=""
for _ in 1 2 3; do
  cycle
  NOTES="$NOTES $(jq_out "r.review.filter(x=>x.pr===$PR).map(x=>x.action+' '+x.detail).join(' | ')")"
  ALARMS="$ALARMS $(alarm_codes)"
  [ "$(pr_label_writes "$PR" +ready-for-review)" -ge 2 ] && break
  wait_verdicts "$PR" 3
done
assert_contains "$NOTES" "reviewed stub-a at ${HEAD3:0:7}" "4: the stub reviewer passes at the new head"
assert_eq "1" "$(node -e "console.log((JSON.parse(require('fs').readFileSync('$TMP/gh/comments.json','utf8'))['acme/api#$PR']||[]).filter(c=>c.body.startsWith('REVIEWED: stub-a @ $HEAD3')).length)")" "4: one REVIEWED stamp at the new head"
assert_eq "2" "$(pr_label_writes "$PR" +ready-for-review)" "4: after the pass: pr-label $PR +ready-for-review again"
assert_contains "$(jq_out "(r.ready||[]).filter(x=>x.pr===$PR).map(x=>x.state+' '+x.change).join()")" "reviewer passed added" "4: added because the reviewer passed"
assert_not_contains "$ALARMS" "no-progress" "4: no second no-progress"
assert_eq "1" "$(hold_count 20)" "4: still the one hold comment"

# --- 5. a worker:c a non-coordinator applied is refused --------------------------------
node "$HERE/fixtures/xv1/seed.js" "$TMP/gh" --add-q
OUT5=$(fleet claim 21 c 2>&1); RC=$?
assert_eq 1 "$RC" "5: fleet claim 21 c exits 1"
assert_contains "$OUT5" "jack" "5: the refusal names jack"
assert_eq "" "$(remote_sha feat/q1-1-foreign)" "5: no branch pushed for Q1.1"

# --- 6. the opt-in hook guards the claimed worktree ------------------------------------
EVENT=$(node -e "console.log(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: process.argv[1], tool_input: { file_path: process.argv[1] + '/src/P1.1.txt', old_string: 'x', new_string: 'y' } }))" "$WT")
assert_eq "$BRANCH" "$(git -C "$WT" rev-parse --abbrev-ref HEAD)" "6: the worktree is on the package branch"
HOUT=$(printf '%s' "$EVENT" | env -u FLEET_WORKER_ID node "$HOOK" 2>&1); RC=$?
assert_eq 2 "$RC" "6: an Edit in the claimed worktree without FLEET_WORKER_ID exits 2"
assert_contains "$HOUT" "work package lane" "6: the refusal names the lane"
HOUT=$(printf '%s' "$EVENT" | FLEET_WORKER_ID=c node "$HOOK" 2>&1); RC=$?
assert_eq 0 "$RC" "6: the same Edit with FLEET_WORKER_ID=c exits 0"
assert_empty "$HOUT" "6: and says nothing"

finish
