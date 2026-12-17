#!/usr/bin/env bash
# `fleet relaunch <issue> --reason <text> [--apply]`: a person sends a worker
# back to a package whose branch is on origin, whatever its cell label.
#
# What is proved, against a real remote, the plugin scripts and the gh and
# claude stubs:
#   A. usage: --reason is required and not blank; an unknown flag and a bad
#      issue are refused (64).
#   B. refusals, each writing nothing: not a package of the epic; a merged PR;
#      no branch on origin; no worker: label of an owned local worker; no
#      agent-ready; a live session; a SCOPE.json that cannot be used.
#   C. the dry run names what it would do and writes nothing.
#   D. --apply on a stalled package (cell:active, branch on origin, no PR, no
#      session record): a session record at attempt 1 with the reason in its
#      prompt, a dispatch with reason relaunch, and a comment on the issue.
#   E. a worktree with commits origin lacks is refused, nothing launched.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
LIVE=
trap '[ -n "$LIVE" ] && kill "$LIVE" 2>/dev/null; rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init
fixture_standards "$TMP/api" && git -C "$TMP/api" push -q -u origin main
# T1.2's branch is on origin, one commit past main: a worker left it.
git -C "$TMP/api" checkout -q -b feat/t1-2
mkdir -p "$TMP/api/src" && printf 'x\n' > "$TMP/api/src/a.txt"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm "T1.2: work" && git -C "$TMP/api" push -q -u origin feat/t1-2
git -C "$TMP/api" checkout -q main && git -C "$TMP/api" branch -q -D feat/t1-2

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" CLAUDE_STUB_TARGET="acme/api"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE

# T1.1 (#10) merged; T1.2 (#11) active with its branch on origin; T1.3 (#12)
# queued, no branch; T1.4 (#13) with a SCOPE.json that does not parse.
node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = (id, branch) => `**Part of** #1 · **Phase 0 · x** · **Repo:** \`acme/api\`\n\n## Goal\nGoal of ${id}.\n\n### SCOPE.json\n\`\`\`json\n{"feature":"f","branch":"${branch}","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 Package 1', body: body('T1.1', 'feat/t1-1'), state: 'OPEN', labels: ['agent-ready', 'cell:merged', 'worker:a'] },
  { number: 11, title: 'T1.2 Package 2', body: body('T1.2', 'feat/t1-2'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:a'] },
  { number: 12, title: 'T1.3 Package 3', body: body('T1.3', 'feat/t1-3'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 13, title: 'T1.4 Package 4', body: body('T1.4', 'feat/t1-4').replace('"pattern":"solo"', '"pattern":"single-worker"'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([{ number: 200, title: '[READY]: T1.1 done', body: '', state: 'MERGED', headRefName: 'feat/t1-1', headRefOid: '2'.repeat(40), isDraft: false, url: 'https://example.invalid/acme/api/pull/200', repo: 'acme/api', baseRefName: 'main' }], null, 2));
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
fs.writeFileSync(`${dir}/ci.json`, JSON.stringify({ runs: [{ created_at: new Date().toISOString() }] }));
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 50
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
run_fleet() { OUT=$(fleet "$@" 2>"$TMP/err"); EXIT=$?; ERR=$(cat "$TMP/err"); }
writes() { cat "$TMP/gh/writes.log"; }
labels() { node -e "const f='$TMP/gh/issues.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===$1).labels=process.argv.slice(1);fs.writeFileSync(f,JSON.stringify(a,null,2))" "${@:2}"; }
sessions() { [ -f "$TMP/state/state.json" ] && node -e "console.log(Object.keys(require('$TMP/state/state.json').sessions).join(','))" || echo ""; }

# --- A. usage -----------------------------------------------------------------
run_fleet relaunch 11
assert_eq "64" "$EXIT" "relaunch without --reason exits 64"
run_fleet relaunch 11 --reason "  "
assert_eq "64" "$EXIT" "a blank --reason exits 64"
run_fleet relaunch 11 --reason r --aply
assert_eq "64" "$EXIT" "an unknown flag exits 64"
assert_contains "$ERR" "unknown option --aply" "the unknown flag is named"
run_fleet relaunch eleven --reason r
assert_eq "64" "$EXIT" "an issue that is not a number exits 64"

# --- B. refusals ----------------------------------------------------------------
refused() { run_fleet relaunch "$1" --reason "try again" --apply; assert_eq "1" "$EXIT" "B: $2: exits 1"; assert_contains "$ERR" "$3" "B: $2: the refusal says why"; }
refused 99 "not a package" "#99 is not a package of epic acme/host#1"
refused 10 "a merged PR" "T1.1: PR #200 is merged"
refused 12 "no branch on origin" "branch feat/t1-3 is not on origin; a queued package is the cycle's to launch"
refused 13 "a SCOPE.json that cannot be used" "its SCOPE.json cannot be used"
labels 11 agent-ready cell:active
refused 11 "no worker label" "no worker: label of an owned local worker"
labels 11 agent-ready cell:active worker:zed
refused 11 "a worker label not owned" "has zed; owned: a"
labels 11 cell:active worker:a
refused 11 "no agent-ready" "no agent-ready label; a coordinator holds it"
labels 11 agent-ready cell:active worker:a
sleep 300 & LIVE=$!
mkdir -p "$TMP/state"
node -e "require('fs').writeFileSync('$TMP/state/state.json', JSON.stringify({version:1,sessions:{11:{issue:11,id:'T1.2',status:'running',pid:$LIVE,branch:'feat/t1-2',attempt:1,tier:'default'}},dispatches:{},streak:0,latched:null,lastCycleId:null,unposted:[]}))"
refused 11 "a live session" "a worker session is live (pid $LIVE)"
kill "$LIVE" 2>/dev/null; wait "$LIVE" 2>/dev/null; LIVE=
rm -f "$TMP/state/state.json"
assert_empty "$(writes)" "B: no refusal writes to the tracker"
[ -e "$TMP/worktrees" ] && _fail "B: no refusal cuts a worktree" "$TMP/worktrees exists" || _pass "B: no refusal cuts a worktree"

# --- C. dry run -----------------------------------------------------------------
run_fleet relaunch 11 --reason "the session was lost"
assert_eq "0" "$EXIT" "C: the dry run exits 0"
assert_contains "$ERR" "dry run: would relaunch T1.2 (#11) on feat/t1-2 as worker a, attempt 1" "C: the dry run names the package, branch, worker and attempt"
assert_empty "$(writes)" "C: the dry run writes nothing"
assert_eq "" "$(sessions)" "C: the dry run records no session"

# --- C2. a running record whose process is gone is reaped, then relaunched --------
sleep 0 & DEAD=$!; wait "$DEAD"
node -e "require('fs').writeFileSync('$TMP/state/state.json', JSON.stringify({version:1,sessions:{11:{issue:11,id:'T1.2',status:'running',pid:$DEAD,branch:'feat/t1-2',attempt:1,tier:'default',startedAt:new Date(Date.now()-60000).toISOString(),worktree:'$TMP/none-wt',logPath:'$TMP/none.log',exitPath:'$TMP/none.exit'}},dispatches:{},streak:0,latched:null,lastCycleId:null,unposted:[]}))"
run_fleet relaunch 11 --reason "the session was lost"
assert_eq "0" "$EXIT" "C2: a record with no live process does not refuse"
assert_contains "$ERR" "T1.2's ended session reaped (" "C2: the summary says the record was reaped"
assert_eq "running" "$(node -e "console.log(require('$TMP/state/state.json').sessions[11].status)")" "C2: a dry run writes no state"
rm -f "$TMP/state/state.json"

# --- D. --apply on the stalled package --------------------------------------------
run_fleet relaunch 11 --reason "the session was lost" --apply
assert_eq "0" "$EXIT" "D: --apply exits 0"
assert_contains "$ERR" "relaunched T1.2 (#11) as worker a, attempt 1" "D: the summary names the relaunch"
assert_eq "11" "$(sessions)" "D: a session record for #11"
assert_eq "1 default feat/t1-2" "$(node -e "const s=require('$TMP/state/state.json').sessions[11];console.log(s.attempt,s.tier,s.branch)")" "D: the record's attempt, tier and branch"
assert_eq "relaunch 1" "$(node -e "const d=require('$TMP/state/state.json').dispatches['T1.2'];console.log(d[d.length-1].reason,d.length)")" "D: one dispatch, reason relaunch"
assert_contains "$(writes)" "comment acme/host 11" "D: a comment on the issue"
assert_contains "$(node -e "const c=require('$TMP/gh/comments.json');console.log(JSON.stringify(c))")" "Reason: the session was lost" "D: the comment carries the reason"
WT="$TMP/worktrees/api-T1.2"
[ -d "$WT" ] || WT=$(ls -d "$TMP"/worktrees/* | head -1)
assert_eq "$(git --git-dir "$TMP/api.git" rev-parse feat/t1-2)" "$(git -C "$WT" rev-parse HEAD)" "D: the worktree is at origin's head of the branch"

# --- E. a worktree ahead of origin is refused -----------------------------------
node -e "const f='$TMP/state/state.json',fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));s.sessions[11].status='closed';s.sessions[11].pid=null;fs.writeFileSync(f,JSON.stringify(s))"
printf 'y\n' > "$WT/src/b.txt"; git -C "$WT" add -A; git -C "$WT" -c user.email=f@example.invalid -c user.name=f commit -qm local
run_fleet relaunch 11 --reason again --apply
assert_eq "1" "$EXIT" "E: a worktree ahead of origin exits 1"
assert_contains "$ERR" "has 1 commit(s) origin/feat/t1-2 lacks" "E: the refusal names the commits"
assert_contains "$ERR" "relaunch with --reset-worktree" "E: the refusal names the way out"

# --- F. --reset-worktree keeps the commits on a backup branch, then relaunches ----
LOCAL=$(git -C "$WT" rev-parse HEAD)
printf 'z\n' > "$WT/src/c.txt"
node -e "const f='$TMP/state/state.json',fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));s.sessions[11].status='closed';s.sessions[11].pid=null;fs.writeFileSync(f,JSON.stringify(s))"
run_fleet relaunch 11 --reason again --reset-worktree --apply
assert_eq "1" "$EXIT" "F: uncommitted changes refuse the reset"
assert_contains "$ERR" "has uncommitted changes" "F: the refusal says so"
assert_eq "$LOCAL" "$(git -C "$WT" rev-parse HEAD)" "F: and nothing is reset"
rm -f "$WT/src/c.txt"
run_fleet relaunch 11 --reason again --reset-worktree --apply
assert_eq "0" "$EXIT" "F: --reset-worktree relaunches"
assert_contains "$ERR" "1 local commit(s) kept on backup/t1-2-${LOCAL:0:8}, worktree reset to origin/feat/t1-2" "F: the summary names the backup"
assert_eq "$LOCAL" "$(git -C "$WT" rev-parse "backup/t1-2-${LOCAL:0:8}")" "F: the backup branch holds the local commit"
assert_eq "$(git --git-dir "$TMP/api.git" rev-parse feat/t1-2)" "$(git -C "$WT" rev-parse HEAD)" "F: the worktree is at origin's head"

finish
