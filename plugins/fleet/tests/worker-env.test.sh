#!/usr/bin/env bash
# Worker environment from fleet config (F0.4, #491): targets[].env and
# execution.env.
#
# What is proved:
#   V. targets[0].env.GH_TOKEN, env.FLEET_WORKER_ID and env.lower each fail
#      validation naming the key; so do a non-string value and a value with a
#      newline. The same names in a package's execution.env are SCOPE problems.
#   E. workerEnv: target env, then package env over it, after the copy of the
#      environment and before the FLEET_* ids. The shipped NODE_OPTIONS applies
#      only when neither the inherited environment nor config sets it; an
#      inherited NODE_OPTIONS is kept; a "" value removes the variable. The ntfy
#      token variable is removed even when config names it.
#   P. buildPrompt carries "Set in your environment: NAME=value, ...; run
#      commands without prefixing them." when the target or package config
#      sets a variable, and no such line when it sets none; the shipped
#      NODE_OPTIONS alone adds none, so an existing prompt is unchanged.
#   L. a claude stub that dumps its environment: the target value, the package
#      override and the shipped NODE_OPTIONS reach the worker, and the ntfy
#      token does not, for a detached cycle launch, a detached `fleet claim` and
#      a tmux cycle launch. The detached and claim prompts carry the line.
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
unset NODE_OPTIONS

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="fleet-env-test-$$"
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
SCOPE="require('$FLEET_DIR/src/scope')"
L="require('$FLEET_DIR/src/launch')"
load() { node -e "try { const c = $CFG.loadConfig('$1'); console.log($2); } catch (e) { console.log('ERR ' + e.message); }"; }
conf() { # <file> <target members>
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main"$2 }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/wt0", "stateDir": "$TMP/state0", "pluginRoot": "$PLUGIN"
}
JSON
}
scope_problems() { # <execution.env JSON>
  node -e "console.log($SCOPE.validate({ branch: 'feat/x', allowedPaths: ['src/**'], execution: { env: $1 } }).join(' | ') || '(none)')"
}

# --- V. refusals ----------------------------------------------------------------
conf "$TMP/v0.json" ', "env": { "API_PORT": "4000", "NODE_OPTIONS": "" }'
assert_eq '{"API_PORT":"4000","NODE_OPTIONS":""}' "$(load "$TMP/v0.json" 'JSON.stringify(c.targets[0].env)')" "a valid targets[0].env is kept as written"
assert_eq "env" "$(node -e "console.log([...$CFG.KNOWN_KEYS.target].filter(k => k === 'env').join(''))")" "env is a known target key"
for name in GH_TOKEN FLEET_WORKER_ID lower; do
  conf "$TMP/v-$name.json" ", \"env\": { \"$name\": \"x\" }"
  assert_contains "$(load "$TMP/v-$name.json" 'c.repo')" "ERR fleet config: targets[0].env.$name" "targets[0].env.$name fails validation naming the key"
  assert_contains "$(scope_problems "{ $name: 'x' }")" "execution.env.$name" "execution.env.$name is a SCOPE problem naming the key"
done
for name in CLAUDECODE DB_PASSWORD AWS_SECRET_ACCESS_KEY OPENAI_API_KEY SSH_PRIVATE_KEY; do
  conf "$TMP/v-$name.json" ", \"env\": { \"$name\": \"x\" }"
  assert_contains "$(load "$TMP/v-$name.json" 'c.repo')" "ERR fleet config: targets[0].env.$name" "targets[0].env.$name fails validation"
done
conf "$TMP/v-num.json" ', "env": { "API_PORT": 4000 }'
assert_contains "$(load "$TMP/v-num.json" 'c.repo')" "ERR fleet config: targets[0].env.API_PORT must be a string" "a number value fails"
conf "$TMP/v-nl.json" ', "env": { "API_PORT": "40\n00" }'
assert_contains "$(load "$TMP/v-nl.json" 'c.repo')" "ERR fleet config: targets[0].env.API_PORT" "a value with a newline fails"
conf "$TMP/v-arr.json" ', "env": ["API_PORT=4000"]'
assert_contains "$(load "$TMP/v-arr.json" 'c.repo')" "ERR fleet config: targets[0].env must be an object" "env as an array fails"
assert_eq "(none)" "$(scope_problems "{ API_PORT: '5000' }")" "a valid execution.env is no SCOPE problem"
assert_contains "$(scope_problems "'API_PORT=5000'")" "execution.env must be an object" "execution.env as a string is a SCOPE problem"

# --- E. workerEnv ---------------------------------------------------------------
# env <inherited NODE_OPTIONS or -> <target env JSON> <package env JSON>: the
# worker env's API_PORT, WEB_PORT, NODE_OPTIONS, NTFY_TEST_TOKEN, FLEET_WORKER_ID.
wenv() {
  local inherit=() ; [ "$1" = - ] || inherit=(NODE_OPTIONS="$1")
  env -u NODE_OPTIONS ${inherit[@]+"${inherit[@]}"} NTFY_TEST_TOKEN=secret-value WEB_PORT=1 node -e "
    const e = $L.workerEnv({ workerId: 'a', issue: { number: 7 }, id: 'P1.1', sc: { execution: { env: $3 } }, target: { env: $2 } },
      { notify: { ntfy: { tokenEnv: 'NTFY_TEST_TOKEN' } } });
    console.log(['API_PORT', 'WEB_PORT', 'NODE_OPTIONS', 'NTFY_TEST_TOKEN', 'FLEET_WORKER_ID'].map(k => k + '=' + (k in e ? e[k] : '<unset>')).join(' '))"
}
assert_eq "API_PORT=5000 WEB_PORT=4001 NODE_OPTIONS=--max-old-space-size=6144 NTFY_TEST_TOKEN=<unset> FLEET_WORKER_ID=a" \
  "$(wenv - '{ API_PORT: "4000", WEB_PORT: "4001" }' '{ API_PORT: "5000" }')" "target env, package override, shipped NODE_OPTIONS, no ntfy token"
assert_eq "API_PORT=<unset> WEB_PORT=1 NODE_OPTIONS=--max-old-space-size=1234 NTFY_TEST_TOKEN=<unset> FLEET_WORKER_ID=a" \
  "$(wenv --max-old-space-size=1234 '{}' '{}')" "an inherited NODE_OPTIONS is kept, and the shipped one does not replace it"
assert_eq "API_PORT=<unset> WEB_PORT=1 NODE_OPTIONS=--max-old-space-size=2048 NTFY_TEST_TOKEN=<unset> FLEET_WORKER_ID=a" \
  "$(wenv --max-old-space-size=1234 '{ NODE_OPTIONS: "--max-old-space-size=2048" }' '{}')" "a target NODE_OPTIONS replaces an inherited one"
assert_eq "API_PORT=<unset> WEB_PORT=1 NODE_OPTIONS=<unset> NTFY_TEST_TOKEN=<unset> FLEET_WORKER_ID=a" \
  "$(wenv - '{ NODE_OPTIONS: "" }' '{}')" "a target NODE_OPTIONS \"\" removes the shipped default"
assert_eq "API_PORT=<unset> WEB_PORT=<unset> NODE_OPTIONS=--pkg NTFY_TEST_TOKEN=<unset> FLEET_WORKER_ID=a" \
  "$(wenv - '{ NODE_OPTIONS: "" }' '{ NODE_OPTIONS: "--pkg", WEB_PORT: "" }')" "a package value overrides a target \"\", and a package \"\" removes an inherited variable"
assert_eq "API_PORT=<unset> WEB_PORT=1 NODE_OPTIONS=<unset> NTFY_TEST_TOKEN=<unset> FLEET_WORKER_ID=a" \
  "$(wenv - '{ NTFY_TEST_TOKEN: "x", NODE_OPTIONS: "" }' '{}')" "the ntfy token variable stays removed even when config names it"

# --- P. buildPrompt -------------------------------------------------------------
prompt() { # <inherited NODE_OPTIONS or -> <target env JSON> <package env JSON>
  local inherit=() ; [ "$1" = - ] || inherit=(NODE_OPTIONS="$1")
  env -u NODE_OPTIONS ${inherit[@]+"${inherit[@]}"} node -e "
    console.log($L.buildPrompt({ repo: 'acme/host', contractPath: '/c.md' }, { issue: { number: 7 }, id: 'P1.1', workerId: 'a', attempt: 1,
      sc: { branch: 'feat/x', execution: { env: $3 } }, target: { repo: 'acme/api', defaultBranch: 'main', env: $2 } }))"
}
assert_contains "$(prompt - '{ API_PORT: "4000", WEB_PORT: "4001" }' '{ API_PORT: "5000" }')" \
  "Set in your environment: API_PORT=5000, WEB_PORT=4001; run commands without prefixing them." "the prompt names each variable config sets, with its value"
assert_contains "$(prompt - '{ NODE_OPTIONS: "--max-old-space-size=2048" }' '{}')" \
  "Set in your environment: NODE_OPTIONS=--max-old-space-size=2048; run commands without prefixing them." "a NODE_OPTIONS config sets is named"
assert_not_contains "$(prompt --max-old-space-size=1234 '{}' '{}')" "Set in your environment" "no line when config sets no variable"
assert_not_contains "$(prompt - '{}' '{}')" "Set in your environment" "no line when only the shipped NODE_OPTIONS applies"
assert_not_contains "$(prompt - '{ NODE_OPTIONS: "" }' '{}')" "Set in your environment" "no line when config only removes a variable"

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
cp "$HERE/fixtures/worker-env/claude-env.sh" "$STUB/claude"; chmod +x "$STUB/claude"
printf '#!/usr/bin/env bash\nexec node "%s/stubs/claude-stream.js" "$@"\n' "$HERE" > "$STUB/claude-stream"; chmod +x "$STUB/claude-stream"
printf '#!/usr/bin/env bash\nexit 0\n' > "$STUB/curl"; chmod +x "$STUB/curl"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_TARGET="acme/api" GH_BIN="$STUB/gh" CURL_BIN="$STUB/curl"
export CLAUDE_STUB_LOG="$LOG" CLAUDE_STUB_RECORD_DIR="$REC" CLAUDE_STUB_MODES='{"P1.2":"sigterm-record"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
export NTFY_TEST_TOKEN=secret-value
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
printf '{}' > "$TMP/gh/ci.json"

node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = branch => '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n'
  + JSON.stringify({ feature: 'f', branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo', env: { API_PORT: '5000' } } }) + '\n```\n';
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

fleet_config() { # <workerTerminal>
  cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main", "env": { "API_PORT": "4000", "WEB_PORT": "4001" } }],
  "workers": { "a": { "mode": "local" }, "c": { "mode": "external" } },
  "wipCap": 4, "worktreesDir": "$TMP/wt", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 99, "killGraceSeconds": 2, "workerTerminal": "$1",
  "notify": { "ntfy": { "server": "http://127.0.0.1:9", "topic": "fleet-env-test", "tokenEnv": "NTFY_TEST_TOKEN" } }
}
JSON
}
fleet() { (cd "$TMP" && node "$FLEET" "$@" --config "$TMP/fleet.config.json"); }
session() { node -e "const s=require('$TMP/state/state.json').sessions[$1]; console.log($2)"; }
# vars <env JSON file or JSON>: the worker env's config variables and the ntfy token.
vars() { node -e "
  const e = $1;
  console.log(['API_PORT', 'WEB_PORT', 'NODE_OPTIONS', 'NTFY_TEST_TOKEN'].map(k => k + '=' + (k in e ? e[k] : '<unset>')).join(' '))" 2>&1; }
WANT_VARS="API_PORT=5000 WEB_PORT=4001 NODE_OPTIONS=--max-old-space-size=6144 NTFY_TEST_TOKEN=<unset>"
WANT_LINE="Set in your environment: API_PORT=5000, WEB_PORT=4001; run commands without prefixing them."

# --- L1. a detached cycle launch ------------------------------------------------
fleet_config detached
CLAUDE_BIN="$STUB/claude" fleet cycle --apply --json > "$TMP/cycle1.out" 2> "$TMP/cycle1.err"
wait_for_file "$LOG/P1.1.env.json" || _fail "the detached worker started" "$(cat "$TMP/cycle1.err")"
assert_eq "$WANT_VARS" "$(vars "require('$LOG/P1.1.env.json')")" "detached launch: target value, package override, shipped NODE_OPTIONS, no ntfy token"
assert_contains "$(cat "$LOG/P1.1.argv" 2>/dev/null)" "$WANT_LINE" "detached launch: the prompt names the variables"

# --- L2. a detached fleet claim -------------------------------------------------
OUT=$(CLAUDE_BIN="$STUB/claude" fleet claim 13 c 2>&1); RC=$?
assert_eq 0 "$RC" "claim exits 0" ; [ "$RC" -eq 0 ] || printf '        %s\n' "$OUT"
wait_for_file "$LOG/P1.3.env.json" || _fail "the claimed worker started" "$OUT"
assert_eq "$WANT_VARS" "$(vars "require('$LOG/P1.3.env.json')")" "detached claim: target value, package override, shipped NODE_OPTIONS, no ntfy token"
assert_contains "$(cat "$LOG/P1.3.argv" 2>/dev/null)" "$WANT_LINE" "detached claim: the prompt names the variables"

# --- L3. a tmux cycle launch ----------------------------------------------------
if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP worker-env tmux launch: tmux not found\n'
  finish
fi
fleet_config tmux
for l in agent-ready cell:queued worker:a; do "$STUB/gh" issue edit 12 --add-label "$l" > /dev/null; done
CLAUDE_BIN="$STUB/claude-stream" fleet cycle --apply --json > "$TMP/cycle2.out" 2> "$TMP/cycle2.err"
wait_for_file "$REC/P1.2.json" || _fail "the tmux worker started" "$(cat "$TMP/cycle2.err")"
register_pid "$(tmux -f /dev/null -L "$SOCK" display-message -p '#{pid}' 2> /dev/null)"
register_pid "$(session 12 's.pid' 2> /dev/null)"
register_pid "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$REC/P1.2.json','utf8')).pid)" 2> /dev/null)"
assert_eq "$WANT_VARS" "$(vars "JSON.parse(require('fs').readFileSync('$REC/P1.2.json','utf8')).env")" "tmux launch: target value, package override, shipped NODE_OPTIONS, no ntfy token"

finish
