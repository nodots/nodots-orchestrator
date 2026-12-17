#!/usr/bin/env bash
# `fleet coordinate <issue> --reason <text> [--apply]`: a coordinator session
# for a blocker outside the package's lane.
# Against a real remote and the gh and claude stubs:
#   A. usage: --reason required, not blank; unknown flag; bad issue (64).
#   B. refusals, each writing nothing: not a package of the epic; a closed
#      issue; a live coordinator session for the issue.
#   C. the dry run names the branch and the BLOCKER.md, and writes nothing.
#   D. --apply: a worktree on coord/<slug>-<stamp> cut from origin/main (not
#      from the package branch), claude started there with the BLOCKER.md and
#      the reason in its prompt and no FLEET_WORKER_ID, the record under
#      state.coordinators, and a comment on the issue.
#   E. a second --apply while the first session lives is refused.
#   F. --on-branch: refused while a worker session for the package is live;
#      then a detached worktree at origin/<branch>, a prompt that pushes to the
#      package branch and opens no PR, and the record marked onBranch.
#   G. one of each kind at once: a coord/ one starts beside the on-branch one;
#      a second on-branch one is refused; relaunch is refused while the
#      on-branch one lives.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
trap 'pkill -f "$TMP/stub/claude" 2>/dev/null; rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init && git -C "$TMP/api" push -q -u origin main
MAIN=$(git -C "$TMP/api" rev-parse HEAD)
# T1.2's branch is on origin with a BLOCKER.md.
git -C "$TMP/api" checkout -q -b feat/t1-2
mkdir -p "$TMP/api/.agentic/cells/feat/t1-2"
printf '# BLOCKER: T1.2 needs fixtures/clock.ts on main\n\nThe ask: freeze the clock.\n' > "$TMP/api/.agentic/cells/feat/t1-2/BLOCKER.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm "T1.2: blocker" && git -C "$TMP/api" push -q -u origin feat/t1-2
git -C "$TMP/api" checkout -q main && git -C "$TMP/api" branch -q -D feat/t1-2

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" CLAUDE_STUB_TARGET="acme/api"
export CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_MODE_T1_2=sleep CLAUDE_STUB_SLEEP=30
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE

node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = (id, branch) => `**Part of** #1 · **Phase 0 · x** · **Repo:** \`acme/api\`\n\n## Goal\nGoal of ${id}.\n\n### SCOPE.json\n\`\`\`json\n{"feature":"f","branch":"${branch}","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 11, title: 'T1.2 Package 2', body: body('T1.2', 'feat/t1-2'), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
  { number: 12, title: 'T1.3 Package 3', body: body('T1.3', 'feat/t1-3'), state: 'CLOSED', labels: [] },
  { number: 13, title: 'X9.1 Other', body: body('X9.1', 'feat/x').replace('#1 ', '#2 '), state: 'OPEN', labels: [] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 1, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "models": { "strongest": "model-strong" }
}
JSON
run_fleet() { OUT=$(node "$FLEET" "$@" --config "$TMP/fleet.config.json" 2>"$TMP/err"); EXIT=$?; ERR=$(cat "$TMP/err"); }
writes() { cat "$TMP/gh/writes.log"; }

# --- A. usage -------------------------------------------------------------------
run_fleet coordinate 11; assert_eq "64" "$EXIT" "A: no --reason: 64"
run_fleet coordinate 11 --reason " "; assert_eq "64" "$EXIT" "A: a blank --reason: 64"
run_fleet coordinate 11 --reason r --aply; assert_eq "64" "$EXIT" "A: an unknown flag: 64"
run_fleet coordinate x --reason r; assert_eq "64" "$EXIT" "A: an issue that is not a number: 64"

# --- B. refusals ------------------------------------------------------------------
run_fleet coordinate 13 --reason r --apply
assert_eq "1" "$EXIT" "B: not a package of the epic: 1"
assert_contains "$ERR" "#13 is not a package of epic acme/host#1" "B: the refusal says so"
run_fleet coordinate 12 --reason r --apply
assert_eq "1" "$EXIT" "B: a closed issue: 1"
assert_contains "$ERR" "#12 is CLOSED" "B: the refusal names the state"

# --- C. dry run -------------------------------------------------------------------
run_fleet coordinate 11 --reason "freeze the clock on main"
assert_eq "0" "$EXIT" "C: the dry run exits 0"
assert_contains "$ERR" "dry run: would start a coordinator for T1.2 (#11) on coord/t1-2-" "C: the dry run names the coord branch"
assert_contains "$ERR" "from origin/main, with its BLOCKER.md" "C: the base and the BLOCKER.md"
assert_empty "$(writes)" "C: the dry run and the refusals write nothing"
[ -e "$TMP/worktrees" ] && _fail "C: no worktree before --apply" || _pass "C: no worktree before --apply"

# --- D. apply ----------------------------------------------------------------------
run_fleet coordinate 11 --reason "freeze the clock on main" --apply
assert_eq "0" "$EXIT" "D: --apply exits 0"
assert_contains "$ERR" "started a coordinator for T1.2 (#11) on coord/t1-2-" "D: the summary names the branch"
REC=$(node -e "const s=require('$TMP/state/state.json');console.log(JSON.stringify(s.coordinators[11]))")
WT=$(printf '%s' "$REC" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).worktree)")
BR=$(printf '%s' "$REC" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).branch)")
assert_eq "$BR" "$(git -C "$WT" rev-parse --abbrev-ref HEAD)" "D: the worktree is on the coord branch"
assert_eq "$MAIN" "$(git -C "$WT" rev-parse HEAD)" "D: cut from origin/main, not from the package branch"
for _ in $(seq 1 50); do [ -f "$TMP/claude-log/T1.2.1.argv" ] && break; sleep 0.1; done
ARGV=$(cat "$TMP/claude-log/T1.2.1.argv" 2>/dev/null)
assert_contains "$ARGV" "You are a coordinator for work package T1.2 (issue #11 in acme/host)" "D: the prompt is a coordinator's"
assert_contains "$ARGV" "# BLOCKER: T1.2 needs fixtures/clock.ts on main" "D: the prompt carries the BLOCKER.md"
assert_contains "$ARGV" "The person who started you says: freeze the clock on main" "D: and the reason"
assert_contains "$ARGV" "Do not push to feat/t1-2" "D: and keeps it off the package branch"
assert_contains "$ARGV" "model-strong" "D: at the strongest tier"
ENV=$(cat "$TMP/claude-log/T1.2.1.env" 2>/dev/null)
assert_contains "$ENV" "cwd=$WT" "D: claude runs in the coord worktree"
assert_eq "FLEET_WORKER_ID=" "$(printf '%s\n' "$ENV" | grep '^FLEET_WORKER_ID=')" "D: with no worker id"
assert_contains "$ENV" "CLAUDECODE=<unset>" "D: and no nested-session guard"
assert_contains "$(writes)" "comment acme/host 11" "D: a comment on the issue"
assert_contains "$(node -e "console.log(JSON.stringify(require('$TMP/gh/comments.json')))")" "Coordinator started" "D: the comment says a coordinator started"

# --- E. a live coordinator --------------------------------------------------------
run_fleet coordinate 11 --reason again --apply
assert_eq "1" "$EXIT" "E: a second coordinator while the first lives: 1"
assert_contains "$ERR" "a coordinator session on a coord/ branch is live" "E: the refusal says so"

# --- F. --on-branch ----------------------------------------------------------------
kill "$(node -e "console.log(require('$TMP/state/state.json').coordinators[11].pid)")" 2>/dev/null
pkill -f "$TMP/stub/claude" 2>/dev/null; sleep 0.5
BRANCH_HEAD=$(git -C "$TMP/api" rev-parse origin/feat/t1-2)
sleep 300 & LIVE=$!
node -e "const f='$TMP/state/state.json',fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));s.sessions[11]={issue:11,id:'T1.2',status:'running',pid:$LIVE,branch:'feat/t1-2',attempt:1};fs.writeFileSync(f,JSON.stringify(s))"
run_fleet coordinate 11 --reason "commit the images" --on-branch --apply
assert_eq "1" "$EXIT" "F: --on-branch while the worker is live: 1"
assert_contains "$ERR" "a worker session is live on feat/t1-2 (pid $LIVE)" "F: the refusal names the worker"
kill "$LIVE" 2>/dev/null; wait "$LIVE" 2>/dev/null
run_fleet coordinate 11 --reason "commit the images" --on-branch
assert_contains "$ERR" "would start a coordinator for T1.2 (#11) on feat/t1-2 (the package branch, detached)" "F: the dry run names the package branch"
run_fleet coordinate 11 --reason "commit the images" --on-branch --apply
assert_eq "0" "$EXIT" "F: --on-branch --apply exits 0"
REC=$(node -e "console.log(JSON.stringify(require('$TMP/state/state.json').coordinators['11:branch']))")
WT=$(printf '%s' "$REC" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).worktree)")
assert_eq "true feat/t1-2" "$(printf '%s' "$REC" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(r.onBranch+' '+r.branch)")" "F: the record is onBranch, on the package branch"
assert_eq "HEAD $BRANCH_HEAD" "$(git -C "$WT" rev-parse --abbrev-ref HEAD) $(git -C "$WT" rev-parse HEAD)" "F: a detached checkout at origin/feat/t1-2"
for _ in $(seq 1 50); do [ -f "$TMP/claude-log/T1.2.2.argv" ] && break; sleep 0.1; done
ARGV=$(cat "$TMP/claude-log/T1.2.2.argv" 2>/dev/null)
assert_contains "$ARGV" "git push origin HEAD:refs/heads/feat/t1-2 (a fast-forward; never force). Open no PR" "F: the prompt pushes to the package branch and opens no PR"
assert_not_contains "$ARGV" "[COORD]" "F: and asks for no [COORD] PR"

# --- G. one of each kind --------------------------------------------------------------
run_fleet coordinate 11 --reason "fix main" --apply
assert_eq "0" "$EXIT" "G: a coord/ coordinator starts beside the on-branch one"
assert_eq "11 11:branch" "$(node -e "console.log(Object.keys(require('$TMP/state/state.json').coordinators).sort().join(' '))")" "G: two records, keyed 11 and 11:branch"
run_fleet coordinate 11 --reason "again" --on-branch --apply
assert_eq "1" "$EXIT" "G: a second on-branch coordinator: 1"
assert_contains "$ERR" "a coordinator session on its branch is live" "G: the refusal names the kind"
run_fleet relaunch 11 --reason "go" --apply
assert_eq "1" "$EXIT" "G: relaunch while the on-branch coordinator lives: 1"
assert_contains "$ERR" "a coordinator is working on feat/t1-2" "G: the refusal names the coordinator"

finish
