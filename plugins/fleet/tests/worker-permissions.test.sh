#!/usr/bin/env bash
# Worker permissions from fleet config (F0.1, #485; decisions F-D2, F-D3, F-D4).
#
# What is proved:
#   D. config.js exports DEFAULT_WORKER_ALLOW and DEFAULT_WORKER_DENY, the F-D4
#      lists. A target without permissions carries both, merged.
#   M. targets[].permissions { allow, deny, defaults }: shipped allow ∪ target
#      allow, shipped deny ∪ target deny, order kept, duplicates dropped.
#      defaults: false drops the shipped allow list and keeps the shipped deny.
#   V. a bad permissions block fails naming the key; permissions.alow fails
#      naming it; targets[0].workerAllow fails naming targets[0].permissions.allow;
#      a top-level wipcap, a targets[0] key and a workers.<id> key outside the
#      known set fail with "<path> is not a fleet config key".
#   K. the known key sets are pinned; fleet.config.example.json,
#      tests/fixtures/ui/fleet/fleet.config.json and a config with
#      daemonIntervalMinutes validate.
#   A. buildArgs: each allow rule its own argv element after --allowedTools,
#      each deny after --disallowedTools, in both terminals.
#   L. the claude stub's recorded argv carries the shipped and target rules
#      after the two flags, for a detached cycle launch, a tmux cycle launch and
#      a detached `fleet claim`.
#
# Needs tmux for the tmux launch. Without it: SKIP that part, and a failure
# when CI is set (N-D6).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="fleet-perm-test-$$"
export FLEET_TMUX_SOCKET="$SOCK"

# Every process the tmux launch starts is registered here and reaped (T0.2).
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
register_pid() { # <pid>
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
registered_live() {
  local pid=${1##*/} st want
  st=$(ps -o stat= -p "$pid" 2> /dev/null); st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ] || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "$pid" 2> /dev/null)" = "$want" ]
}
reap_registered() {
  local f i=0 live=() still
  for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && live+=("$f"); done
  for f in ${live[@]+"${live[@]}"}; do kill -TERM "${f##*/}" 2> /dev/null; done
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 50 ]; do
    sleep 0.1; i=$((i + 1))
    still=()
    for f in "${live[@]}"; do registered_live "$f" && still+=("$f"); done
    live=(${still[@]+"${still[@]}"})
  done
  for f in ${live[@]+"${live[@]}"}; do kill -KILL "${f##*/}" 2> /dev/null; done
}
cleanup() {
  reap_registered
  if command -v tmux > /dev/null 2>&1; then
    env -u TMUX tmux -f /dev/null -L "$SOCK" kill-server 2> /dev/null
    rm -f "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/$SOCK"
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

CFG="require('$FLEET_DIR/src/config')"
# load <file> <js over c>: prints the result, or "ERR <message>".
load() { node -e "try { const c = $CFG.loadConfig('$1'); console.log($2); } catch (e) { console.log('ERR ' + e.message); }"; }
# conf <file> <target members> [<top-level members>]
conf() {
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main"$2 }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/wt0", "stateDir": "$TMP/state0",
  "pluginRoot": "$PLUGIN"${3:-}
}
JSON
}

# --- D. shipped lists -----------------------------------------------------------
ALLOW_WANT='Bash(git status:*)|Bash(git diff:*)|Bash(git log:*)|Bash(git show:*)|Bash(git add:*)|Bash(git commit:*)|Bash(git fetch:*)|Bash(git rm:*)|Bash(git mv:*)|Bash(git rev-parse:*)|Bash(git merge:*)|Bash(git push:*)|Bash(gh pr view:*)|Bash(gh pr list:*)|Bash(gh pr checks:*)|Bash(gh pr create:*)|Bash(gh pr edit:*)|Bash(gh pr comment:*)|Bash(gh run view:*)|Bash(gh run list:*)|Bash(gh run download:*)|Bash(gh issue view:*)'
DENY_WANT='Bash(git push --force*)|Bash(git push -f*)|Bash(git push * --force*)|Bash(git push * -f*)|Bash(git push * +*)|Bash(gh pr merge:*)'
assert_eq "$ALLOW_WANT" "$(node -e "console.log($CFG.DEFAULT_WORKER_ALLOW.join('|'))" 2>&1)" "DEFAULT_WORKER_ALLOW is the F-D4 allow list"
assert_eq "$DENY_WANT" "$(node -e "console.log($CFG.DEFAULT_WORKER_DENY.join('|'))" 2>&1)" "DEFAULT_WORKER_DENY is the F-D4 deny list"
conf "$TMP/d1.json" ''
assert_eq "$ALLOW_WANT" "$(load "$TMP/d1.json" 'c.targets[0].permissions.allow.join("|")')" "a target without permissions carries the shipped allow list"
assert_eq "$DENY_WANT" "$(load "$TMP/d1.json" 'c.targets[0].permissions.deny.join("|")')" "a target without permissions carries the shipped deny list"
assert_eq "allow,deny" "$(load "$TMP/d1.json" 'Object.keys(c.targets[0].permissions).join(",")')" "the validated target carries permissions { allow, deny } only"

# --- M. merge -------------------------------------------------------------------
conf "$TMP/m1.json" ', "permissions": { "allow": ["Bash(npm test:*)", "Bash(git status:*)", "Bash(npm test:*)"], "deny": ["Bash(rm -rf:*)", "Bash(gh pr merge:*)"] }'
assert_eq "$ALLOW_WANT|Bash(npm test:*)" "$(load "$TMP/m1.json" 'c.targets[0].permissions.allow.join("|")')" "allow: shipped then target, order kept, duplicates dropped"
assert_eq "$DENY_WANT|Bash(rm -rf:*)" "$(load "$TMP/m1.json" 'c.targets[0].permissions.deny.join("|")')" "deny: shipped then target, order kept, duplicates dropped"
conf "$TMP/m2.json" ', "permissions": { "allow": ["Bash(npm test:*)"], "defaults": false }'
assert_eq "Bash(npm test:*)" "$(load "$TMP/m2.json" 'c.targets[0].permissions.allow.join("|")')" "defaults: false drops the shipped allow list"
assert_eq "$DENY_WANT" "$(load "$TMP/m2.json" 'c.targets[0].permissions.deny.join("|")')" "defaults: false keeps the shipped deny list"
conf "$TMP/m3.json" ', "permissions": { "defaults": true }'
assert_eq "$ALLOW_WANT" "$(load "$TMP/m3.json" 'c.targets[0].permissions.allow.join("|")')" "defaults: true keeps the shipped allow list"
conf "$TMP/m4.json" ', "permissions": {}'
assert_eq "$ALLOW_WANT" "$(load "$TMP/m4.json" 'c.targets[0].permissions.allow.join("|")')" "an empty permissions block is the shipped lists"

# --- V. refusals ----------------------------------------------------------------
conf "$TMP/v1.json" ', "workerAllow": ["Bash(npm test:*)"]'
OUT=$(load "$TMP/v1.json" 'c.repo')
assert_contains "$OUT" "ERR fleet config: targets[0].workerAllow" "workerAllow fails, naming the key"
assert_contains "$OUT" "targets[0].permissions.allow" "workerAllow fails, naming targets[0].permissions.allow"
conf "$TMP/v2.json" '' ', "wipcap": 3'
assert_eq "ERR fleet config: wipcap is not a fleet config key" "$(load "$TMP/v2.json" 'c.repo')" "a top-level wipcap fails naming wipcap"
conf "$TMP/v3.json" ', "permissions": { "alow": ["Bash(npm test:*)"] }'
assert_contains "$(load "$TMP/v3.json" 'c.repo')" "ERR fleet config: targets[0].permissions.alow" "permissions.alow fails naming it"
conf "$TMP/v4.json" ', "defaultbranch": "main"'
assert_eq "ERR fleet config: targets[0].defaultbranch is not a fleet config key" "$(load "$TMP/v4.json" 'c.repo')" "a targets[0] key outside the known set fails"
cat > "$TMP/v5.json" <<JSON
{ "repo": "acme/host", "epic": 1, "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone" }],
  "workers": { "a": { "mode": "local", "model": "opus" } }, "pluginRoot": "$PLUGIN" }
JSON
assert_eq "ERR fleet config: workers.a.model is not a fleet config key" "$(load "$TMP/v5.json" 'c.repo')" "a workers.<id> key outside the known set fails"
conf "$TMP/v6.json" ', "permissions": ["Bash(npm test:*)"]'
assert_contains "$(load "$TMP/v6.json" 'c.repo')" "ERR fleet config: targets[0].permissions must be an object" "permissions as an array fails"
conf "$TMP/v7.json" ', "permissions": { "allow": "Bash(npm test:*)" }'
assert_contains "$(load "$TMP/v7.json" 'c.repo')" "ERR fleet config: targets[0].permissions.allow must be an array of non-empty strings" "allow as a string fails"
conf "$TMP/v8.json" ', "permissions": { "deny": ["Bash(rm:*)", ""] }'
assert_contains "$(load "$TMP/v8.json" 'c.repo')" "ERR fleet config: targets[0].permissions.deny must be an array of non-empty strings" "an empty deny rule fails"
conf "$TMP/v9.json" ', "permissions": { "defaults": "no" }'
assert_contains "$(load "$TMP/v9.json" 'c.repo')" "ERR fleet config: targets[0].permissions.defaults [no] must be true or false" "defaults that is not a boolean fails"

# --- K. known keys --------------------------------------------------------------
TOP='approvalEnforcement,bins,ciMaxAgeDays,contractPath,coordinators,daemonIntervalMinutes,epic,externalStartTimeoutMinutes,forge,forges,isolateWorkers,killGraceSeconds,maxBudgetUsd,maxCycleMinutes,maxEscalations,models,noMovementLimit,notify,ownedIds,permissionMode,permissionPrompts,pluginRoot,programLabel,protectedBranches,readyForReview,repo,reviewers,scriptsDir,sessionTimeoutMinutes,skillRoot,stateDir,targets,wipCap,workerIds,workerTerminal,workers,worktreesDir'
assert_eq "$TOP" "$(node -e "console.log([...$CFG.KNOWN_KEYS.top].sort().join(','))")" "the known top-level keys are pinned"
assert_eq "autoMerge,ci,defaultBranch,env,forge,integrationBranch,localPath,permissions,repo,standards,verify" "$(node -e "console.log([...$CFG.KNOWN_KEYS.target].sort().join(','))")" "the known target keys are pinned"
assert_eq "mode" "$(node -e "console.log([...$CFG.KNOWN_KEYS.worker].sort().join(','))")" "the known worker keys are pinned"
assert_eq "acme/program-host" "$(load "$FLEET_DIR/fleet.config.example.json" 'c.repo')" "fleet.config.example.json validates"
# Bash(gh pr view:*) is also a shipped rule, so the merged list drops the
# target's copy; the example file's own block is read as written.
assert_eq "Bash(gh pr view:*)" "$(node -e 'console.log(require(process.argv[1]).targets[0].permissions.allow.join("|"))' "$FLEET_DIR/fleet.config.example.json")" "fleet.config.example.json carries a permissions block"
assert_eq "acme/host" "$(load "$HERE/fixtures/ui/fleet/fleet.config.json" 'c.repo')" "tests/fixtures/ui/fleet/fleet.config.json validates"
conf "$TMP/k1.json" '' ', "daemonIntervalMinutes": 10'
assert_eq "10" "$(load "$TMP/k1.json" 'c.daemonIntervalMinutes')" "a config with daemonIntervalMinutes validates"

# --- A. buildArgs ---------------------------------------------------------------
L="require('$FLEET_DIR/src/launch')"
C="{permissionMode:'acceptEdits',permissionPrompts:'none',maxBudgetUsd:5,models:{default:null},isolateWorkers:false}"
T="{permissions:{allow:['A1','A 2'],deny:['D1']}}"
assert_eq "-p,PROMPT,--output-format,json,--permission-mode,acceptEdits,--permission-prompts,none,--max-budget-usd,5,--session-id,S,--allowedTools,A1,A 2,--disallowedTools,D1" \
  "$(node -e "console.log($L.buildArgs($C,{prompt:'PROMPT',sessionId:'S',target:$T}).join(','))")" "buildArgs detached: each rule its own element after its flag"
assert_eq "-p,--input-format,stream-json,--output-format,stream-json,--verbose,--permission-mode,acceptEdits,--permission-prompts,none,--max-budget-usd,5,--session-id,S,--allowedTools,A1,A 2,--disallowedTools,D1" \
  "$(node -e "console.log($L.buildArgs($C,{prompt:'PROMPT',sessionId:'S',terminal:'tmux',target:$T}).join(','))")" "buildArgs tmux: each rule its own element after its flag"
assert_eq "-p,PROMPT,--output-format,json,--permission-mode,acceptEdits,--permission-prompts,none,--max-budget-usd,5,--session-id,S,--disallowedTools,D1" \
  "$(node -e "console.log($L.buildArgs($C,{prompt:'PROMPT',sessionId:'S',target:{permissions:{allow:[],deny:['D1']}}}).join(','))")" "buildArgs: an empty allow list passes no --allowedTools"

# --- the fixture fleet ----------------------------------------------------------
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

STUB="$TMP/stub"; REC="$TMP/rec"; LOG="$TMP/claude-log"; mkdir -p "$STUB" "$TMP/gh" "$REC" "$LOG"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
printf '#!/usr/bin/env bash\nexec node "%s/stubs/claude-stream.js" "$@"\n' "$HERE" > "$STUB/claude-stream"; chmod +x "$STUB/claude-stream"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_TARGET="acme/api" GH_BIN="$STUB/gh"
export CLAUDE_STUB_LOG="$LOG" CLAUDE_STUB_RECORD_DIR="$REC" CLAUDE_STUB_MODES='{"P1.2":"sigterm-record"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
printf '{}' > "$TMP/gh/ci.json"

node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = branch => '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n'
  + JSON.stringify({ feature: 'f', branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } }) + '\n```\n';
const issues = [
  { number: 1, title: 'Epic: program P', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 11, title: 'P1.1 detached', body: body('feat/p1-1-detached'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 12, title: 'P1.2 tmux', body: body('feat/p1-2-tmux'), state: 'OPEN', labels: [] },
  { number: 13, title: 'P1.3 claim', body: body('feat/p1-3-claim'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:c'] },
];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify(issues, null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

TARGET_PERMS='"permissions": { "allow": ["Bash(npm test:*)"], "deny": ["Bash(rm -rf:*)"] }'
fleet_config() { # <workerTerminal>
  cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main", $TARGET_PERMS }],
  "workers": { "a": { "mode": "local" }, "c": { "mode": "external" } },
  "wipCap": 4, "worktreesDir": "$TMP/wt", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 99, "killGraceSeconds": 2, "workerTerminal": "$1"
}
JSON
}
fleet() { (cd "$TMP" && node "$FLEET" "$@" --config "$TMP/fleet.config.json"); }
session() { node -e "const s=require('$TMP/state/state.json').sessions[$1]; console.log($2)"; }

# after <argv, one per line> <flag>: the elements after <flag>, up to the next --flag, joined by |.
after() { printf '%s\n' "$1" | FLAG="$2" node -e "
  const f = process.env.FLAG; const a = require('fs').readFileSync(0, 'utf8').split('\n'); const i = a.indexOf(f);
  if (i < 0) { console.log('(no ' + f + ')'); process.exit(0); }
  const out = []; for (let j = i + 1; j < a.length && !a[j].startsWith('--') && a[j] !== ''; j++) out.push(a[j]);
  console.log(out.join('|'));"; }

check_argv() { # <label> <argv>
  assert_eq "$ALLOW_WANT|Bash(npm test:*)" "$(after "$2" --allowedTools)" "$1: each shipped and target allow rule after --allowedTools"
  assert_eq "$DENY_WANT|Bash(rm -rf:*)" "$(after "$2" --disallowedTools)" "$1: each shipped and target deny rule after --disallowedTools"
}

# --- L1. a detached cycle launch ------------------------------------------------
fleet_config detached
CLAUDE_BIN="$STUB/claude" fleet cycle --apply --json > "$TMP/cycle1.out" 2> "$TMP/cycle1.err"
wait_for_file "$LOG/P1.1.1.argv" || _fail "the detached worker started" "$(cat "$TMP/cycle1.err")"
check_argv "detached launch" "$(cat "$LOG/P1.1.1.argv" 2>/dev/null)"

# --- L2. a detached fleet claim -------------------------------------------------
OUT=$(CLAUDE_BIN="$STUB/claude" fleet claim 13 c 2>&1); RC=$?
assert_eq 0 "$RC" "claim exits 0" ; [ "$RC" -eq 0 ] || printf '        %s\n' "$OUT"
wait_for_file "$LOG/P1.3.1.argv" || _fail "the claimed worker started" "$OUT"
check_argv "detached claim" "$(cat "$LOG/P1.3.1.argv" 2>/dev/null)"

# --- L3. a tmux cycle launch ----------------------------------------------------
if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP worker-permissions tmux launch: tmux not found\n'
  finish
fi
fleet_config tmux
for l in agent-ready cell:queued worker:a; do "$STUB/gh" issue edit 12 --add-label "$l" > /dev/null; done
CLAUDE_BIN="$STUB/claude-stream" fleet cycle --apply --json > "$TMP/cycle2.out" 2> "$TMP/cycle2.err"
wait_for_file "$REC/P1.2.json" || _fail "the tmux worker started" "$(cat "$TMP/cycle2.err")"
register_pid "$(tmux -f /dev/null -L "$SOCK" display-message -p '#{pid}' 2> /dev/null)"
register_pid "$(session 12 's.pid' 2> /dev/null)"
register_pid "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$REC/P1.2.json','utf8')).pid)" 2> /dev/null)"
ARGV=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$REC/P1.2.json','utf8')).argv.join('\n'))" 2>/dev/null)
assert_contains "$ARGV" "stream-json" "tmux launch: the stub ran with the tmux argv"
check_argv "tmux launch" "$ARGV"

finish
