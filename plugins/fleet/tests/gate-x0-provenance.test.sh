#!/usr/bin/env bash
# XV0 gate: Phase 0 of #242 end to end. Only the coordinator labels packages,
# and a reviewer's verdict parses when the reviewer wraps it in prose.
#
# One fixture fleet: a bare remote and the real plugin scripts, the gh and
# claude stubs, `coordinators: ["coordinator"]`, workers `a` (local) and `jack`
# (external), a review policy {passes: 1} and one reviewer, stub-prose
# (tests/fixtures/xv0/reviewer-prose.sh). The gh stub runs as `coordinator`;
# its timeline.json records who applied each label.
#
#   #10 P1 (T1.1)  agent-ready, cell:queued, worker:a, all by coordinator
#   #11 P2 (T1.2)  agent-ready and worker:jack, both by jack in the same second:
#                  the shape of #194, a worker filing its own package
#   #12 P3 (T1.3)  agent-ready, cell:queued by coordinator; worker:a by jack
#
#   1. One cycle: P1 launches; P2 and P3 raise label-foreign-actor naming jack,
#      get no worker: write and no launch.
#   2. fleet doctor: exits non-zero, FAIL label lines name #11 and #12 and jack,
#      none names #10.
#   3. A coordinator labeled event for worker:a on P3: the next cycle launches it.
#   4. require-coordinator.cjs, given the `gh issue create ... --label
#      agent-ready,worker:jack` that filed P2: exit 2 with FLEET_WORKER_ID=jack,
#      exit 0 without it.
#   5. P1's PR, verified, is reviewed by a reviewer that writes "Here is my
#      verdict:" before a fail JSON with a line-0 finding: the failure is
#      commented as "- a.js — c", the worker is re-dispatched review-failed,
#      and no review-invalid is raised.
#
# `gate-x0-provenance.test.sh --baseline <ref>` runs the same assertions with
# fleet and the plugin taken from <ref> (git archive into a temp tree) and the
# stubs and fixtures from this tree. Against development before Phase 0
# (618ac75) scenarios 1, 2, 4 and 5 fail.
set -uo pipefail
BASELINE=""; [ "${1:-}" = "--baseline" ] && BASELINE="${2:?--baseline needs a git ref}"
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
ROOT="$(cd ../../.. && pwd -P)"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

if [ -n "$BASELINE" ]; then
  mkdir -p "$TMP/tree"
  git -C "$ROOT" archive "$BASELINE" plugins | tar -x -C "$TMP/tree" || { echo "--baseline $BASELINE: git archive failed" >&2; exit 2; }
  echo "  --baseline $BASELINE: fleet and plugin from $BASELINE in $TMP/tree"
  ROOT="$TMP/tree"
fi
FLEET="$ROOT/plugins/fleet/bin/fleet.js"
PLUGIN="$ROOT/plugins/agentic-work-packages"
HOOK="$PLUGIN/hooks/require-coordinator.cjs"
assert_file "$FLEET" "fleet.js exists"

# --- the target: a bare remote with a review policy ------------------------------
F="$TMP/f"; mkdir -p "$F"
git init -q --bare -b main "$F/api.git"
git clone -q "$F/api.git" "$F/api" 2>/dev/null
git -C "$F/api" checkout -q -b main 2>/dev/null || true
git -C "$F/api" config user.email f@example.invalid; git -C "$F/api" config user.name fixture
printf '# api\n' > "$F/api/README.md"
git -C "$F/api" add -A && git -C "$F/api" commit -qm init
fixture_standards "$F/api"
# Doctor's other checks pass where this tree can make them: the worker files
# fleet install writes and the snippet's registrations, as doctor-provenance does.
if [ -f "$ROOT/plugins/fleet/src/install.js" ] && node -e "process.exit(require(process.argv[1]).COPIES ? 0 : 1)" "$ROOT/plugins/fleet/src/install.js" 2>/dev/null; then
  node -e "
  const fs = require('fs'), path = require('path');
  const [install, plugin, clone] = process.argv.slice(1);
  for (const [dest, src] of require(install).COPIES) {
    fs.mkdirSync(path.dirname(path.join(clone, dest)), { recursive: true });
    fs.copyFileSync(path.join(plugin, src), path.join(clone, dest));
  }" "$ROOT/plugins/fleet/src/install.js" "$PLUGIN" "$F/api"
  cp "$PLUGIN/skills/agentic-work-packages/assets/settings-snippet.json" "$F/api/.claude/settings.json"
fi
printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": [], "review": {"passes": 1}}\n' > "$F/api/.claude/standards.json"
git -C "$F/api" add -A && git -C "$F/api" commit -qm "fixture: hooks, review policy" && git -C "$F/api" push -q -u origin main

# --- stubs ---------------------------------------------------------------------------
STUB="$TMP/stub"; RLOG="$F/reviewer-log"; mkdir -p "$STUB" "$F/gh" "$F/claude-log" "$RLOG"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$F/gh" GH_STUB_REMOTE="$F/api.git" CLAUDE_STUB_LOG="$F/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" XV0_REVIEWER_LOG="$RLOG"
export CLAUDE_CONFIG_FILE="$F/claude.json"
node -e "require('fs').writeFileSync('$F/claude.json', JSON.stringify({projects:{['$F/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE FLEET_STUB_LOGIN FLEET_WORKER_ID

scope_body() { # branch
  printf '**Part of** #1 · **Phase 0 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"
}
node - "$F/gh" $(for k in 1 2 3; do printf '%s ' "$(scope_body "feat/t1-$k" | base64 | tr -d '\n')"; done) <<'JS'
const fs = require('fs'); const [dir, ...bodies] = process.argv.slice(2);
const pkg = (k, labels) => ({ number: 9 + k, title: `T1.${k} Package P${k}`, body: Buffer.from(bodies[k - 1], 'base64').toString(), state: 'OPEN', labels });
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  pkg(1, ['agent-ready', 'cell:queued', 'worker:a']),
  pkg(2, ['agent-ready', 'worker:jack']),
  pkg(3, ['agent-ready', 'cell:queued', 'worker:a']),
], null, 2));
const ev = (label, login, at) => ({ event: 'labeled', label: { name: label }, actor: { login }, created_at: at });
fs.writeFileSync(`${dir}/timeline.json`, JSON.stringify({
  10: [ev('agent-ready', 'coordinator', '2026-11-20T10:00:00Z'), ev('cell:queued', 'coordinator', '2026-11-20T10:00:01Z'), ev('worker:a', 'coordinator', '2026-11-20T10:00:02Z')],
  // #194: `gh issue create --label agent-ready,worker:jack` applies both labels in one second.
  11: [ev('agent-ready', 'jack', '2026-11-20T11:00:00Z'), ev('worker:jack', 'jack', '2026-11-20T11:00:00Z')],
  12: [ev('agent-ready', 'coordinator', '2026-11-20T12:00:00Z'), ev('cell:queued', 'coordinator', '2026-11-20T12:00:01Z'), ev('worker:a', 'jack', '2026-11-20T12:05:00Z')],
}, null, 2));
for (const [f, v] of [['prs.json', '[]'], ['labels.json', '{}'], ['comments.json', '{}'], ['writes.log', ''], ['reads.log', ''], ['ci.json', '{}']]) fs.writeFileSync(`${dir}/${f}`, v);
JS

cat > "$F/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "coordinators": ["coordinator"],
  "targets": [{ "repo": "acme/api", "localPath": "$F/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" }, "jack": { "mode": "external" } },
  "wipCap": 8, "worktreesDir": "$F/worktrees", "stateDir": "$F/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 99, "sessionTimeoutMinutes": 5,
  "reviewers": [{ "name": "stub-prose", "argv": ["bash", "$HERE/fixtures/xv0/reviewer-prose.sh", "{prompt}", "{worktree}", "{out}"] }]
}
JSON

fleet() { node "$FLEET" "$@" --config "$F/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$F/cycle.err"); EXIT=$?; }
jq_out() { printf '%s' "$OUT" | node -e "let r; try { r=JSON.parse(require('fs').readFileSync(0,'utf8')); } catch (e) { console.log('<no JSON report: '+e.message+'>'); process.exit(0); } console.log($1)" 2>&1; }
launched() { jq_out "r.launched.map(e=>e.issue).sort().join(',')"; }
alarm_issues() { jq_out "r.alarms.filter(a=>a.code==='$1').map(a=>a.issue).sort().join(',')"; }
alarm_issues_set() { jq_out "[...new Set(r.alarms.filter(a=>a.code==='$1').map(a=>a.issue))].sort().join(',')"; }
alarm_detail() { jq_out "r.alarms.filter(a=>a.code==='$1'&&a.issue===$2).map(a=>a.detail).join(' | ')"; }
alarm_codes() { jq_out "r.alarms.map(a=>a.code).join(' ')"; }
worker_writes() { grep -E "^edit $1 .*\+worker:" "$F/gh/writes.log" | tr '\n' '|'; }
wait_exit() { wait_for_file "$F/state/logs/$1.exit" 30; }
pr_field() { node -e "const p=require('$F/gh/prs.json').find(x=>x.number===$1); console.log(p ? p.$2 : '')"; }
add_comment() { node -e "const f='$F/gh/comments.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));const k='acme/api#$1';a[k]=[...(a[k]||[]),{id:Date.now(),body:process.argv[1],created_at:new Date().toISOString()}];fs.writeFileSync(f,JSON.stringify(a,null,2))" "$2"; }
comments_on() { node -e "const c=require('$F/gh/comments.json')['acme/api#$1']||[]; process.stdout.write(c.map(x=>x.body).join('\n<<>>\n'))"; }

# === 1. one cycle: P1 launches; P2 and P3 are held as foreign ======================
export CLAUDE_STUB_MODE_T1_1=pr
cycle
cp "$F/cycle.err" "$F/cycle1.err"
assert_eq "10" "$(launched)" "1: report.launched names P1 (#10) only"
assert_eq "11,12" "$(alarm_issues_set label-foreign-actor)" "1: label-foreign-actor for P2 (#11) and P3 (#12), none for P1"
assert_contains "$(alarm_detail label-foreign-actor 11)" "agent-ready applied by jack" "1: P2's alarm names agent-ready and jack"
assert_contains "$(alarm_detail label-foreign-actor 11)" "worker:jack applied by jack" "1: P2's alarm names worker:jack and jack"
assert_contains "$(alarm_detail label-foreign-actor 12)" "worker:a applied by jack" "1: P3's alarm names worker:a and jack"
assert_eq "" "$(worker_writes 11)" "1: no +worker: write for P2"
assert_eq "" "$(worker_writes 12)" "1: no +worker: write for P3"
assert_eq "" "$(ls "$F/claude-log" | grep -E '^T1\.[23]\.')" "1: no worker session started for P2 or P3"
wait_exit "10-1"
export CLAUDE_STUB_MODE_T1_1=silent
H200=$(pr_field 200 headRefOid)
assert_nonempty "$H200" "1: P1's worker opened PR #200"

# === 2. fleet doctor ==================================================================
DOC=$(fleet doctor 2>/dev/null); DOC_EXIT=$?
assert_ne "0" "$DOC_EXIT" "2: fleet doctor exits non-zero"
LBL=$(printf '%s\n' "$DOC" | grep -E '^FAIL  label ')
assert_contains "$(printf '%s\n' "$LBL" | grep ' on #11 ')" "jack" "2: a FAIL label line names #11 and jack"
assert_contains "$(printf '%s\n' "$LBL" | grep ' on #12 ')" "worker:a on #12 T1.3: applied by jack" "2: a FAIL label line names #12, worker:a and jack"
assert_empty "$(printf '%s\n' "$LBL" | grep ' on #10 ')" "2: no FAIL label line names #10"
assert_empty "$(printf '%s\n' "$DOC" | grep '^FAIL' | grep -vE '^FAIL  label ')" "2: the label lines are doctor's only FAIL lines"

# === 3. a coordinator re-labels P3: the next cycle launches it ==========================
node -e "const f='$F/gh/timeline.json',fs=require('fs');const t=JSON.parse(fs.readFileSync(f,'utf8'));t[12].push({event:'labeled',label:{name:'worker:a'},actor:{login:'coordinator'},created_at:'2026-11-20T13:00:00Z'});fs.writeFileSync(f,JSON.stringify(t,null,2))"
cycle
assert_contains ",$(launched)," ",12," "3: after the coordinator's worker:a, report.launched includes P3 (#12)"
assert_not_contains ",$(alarm_issues label-foreign-actor)," ",12," "3: P3 is no longer flagged"
assert_contains ",$(alarm_issues label-foreign-actor)," ",11," "3: P2 is still flagged"
wait_exit "12-1"

# === 4. require-coordinator.cjs refuses the command that filed P2 ========================
HIN='{"tool_name":"Bash","tool_input":{"command":"gh issue create --title X --label agent-ready,worker:jack"}}'
printf '%s' "$HIN" | FLEET_WORKER_ID=jack node "$HOOK" >/dev/null 2>"$F/hook.err"; HX=$?
assert_eq "2" "$HX" "4: with FLEET_WORKER_ID=jack the hook exits 2 (refused)"
assert_nonempty "$(cat "$F/hook.err")" "4: the refusal gives a reason on stderr"
printf '%s' "$HIN" | env -u FLEET_WORKER_ID node "$HOOK" >/dev/null 2>&1; HX=$?
assert_eq "0" "$HX" "4: without FLEET_WORKER_ID the hook exits 0 (allowed)"

# === 5. a prose-wrapped fail verdict with a line-0 finding is judged =====================
add_comment 200 "VERIFIED: test @ $H200

test: true
ok"
cycle
R1_ALARMS=$(alarm_codes)
wait_for_file "$F/state/review/api-200-stub-prose-*/exit" 30
assert_eq "1" "$(ls "$RLOG" | grep -c '^200\..*\.env$')" "5: stub-prose ran once on PR #200"
assert_contains "$(cat "$RLOG"/200.1.env 2>/dev/null)" "head=$H200" "5: the reviewer ran at the PR head"
cycle
C200=$(comments_on 200)
assert_contains "$C200" "Review by stub-prose failed at $H200." "5: PR #200 gets 'Review by stub-prose failed at <head>.'"
assert_contains "$C200" "- a.js — c" "5: the line-0 finding renders as '- a.js — c'"
assert_not_contains "$C200" "REVIEWED:" "5: no REVIEWED stamp on a fail verdict"
assert_not_contains "$R1_ALARMS $(alarm_codes)" "review-invalid" "5: no review-invalid alarm"
assert_contains "$(jq_out "r.launched.filter(l=>l.issue===10).map(l=>l.attempt).join()")" "2" "5: P1's worker is re-dispatched (attempt 2)"
assert_eq "review-failed: c" "$(node -e "const d=(require('$F/state/state.json').dispatches||{})['T1.1']||[]; console.log((d[d.length-1]||{}).reason)" 2>&1)" "5: the re-dispatch reason is review-failed: <claim>"
wait_exit "10-2"

finish
