#!/usr/bin/env bash
# FV0 gate (#495): Phase 0 of program F, end to end through `fleet cycle --apply`.
# Each package (F0.1-F0.9) proved its own unit; this gate proves the seams:
# config layers feed the launch, reap feeds the refusal and unblock stages, and
# the decision policy feeds the relaunch. Every check is named for its assertion.
#
# The fixture fleets: a user file (FLEET_USER_CONFIG, fixtures/gate-fv0/user.json)
# allowing Bash(npm test:*), denying Bash(gh pr view --web:*) and setting two
# variables; a fleet config with targets[0].permissions (allow Bash(make:*)),
# targets[0].env and decisionPolicy "recommended"; the gh stub behind
# fixtures/gate-fv0/gh-wrap.sh, which moves an open PR's head as GitHub does on
# a push; and the worker fixtures/gate-fv0/worker.js as CLAUDE_BIN, which per
# package and attempt (GATE_FV0_PLAN) opens a PR, pushes a BLOCKER.md with a
# Class:, emits a result with or without permission_denials, and exits or
# keeps running. workerTerminal is tmux unless a check names detached.
#
#   L. Layers reach the worker: shipped, user and target allow rules after
#      --allowedTools, shipped and user deny rules after --disallowedTools; a
#      user variable, a target variable and a package override in the worker's
#      environment; fleet doctor names the layer of each config setting.
#   A. Refusal, approved: refused a command a user rule approves (tmux), and one
#      a target rule approves (detached), each is re-dispatched in the next
#      cycle with no person and a record on the epic; a refusal matching an
#      allow and a deny rule is not approved.
#   U. Refusal, unapproved: refused `docker compose up`, the worker stays parked
#      under the policy, refused:<id> naming Bash(docker compose *); after
#      `allow for this package` it relaunches with the rule, and another
#      package's launch does not carry it.
#   P. Post-PR blocker and wakeup: a worker that opens its PR, pushes BLOCKER.md
#      with Class: lane-test and a recommended option, emits its result and
#      keeps running is ended by the relay, reaped parked, decided by the policy
#      and re-dispatched onto its PR (REWORK: comment, prompt names the PR)
#      within two cycles.
#   N. Negatives: a config with workerAllow, a user file with targets, and a
#      target env with GH_TOKEN each fail before any launch; an ask with
#      Class: scope is never applied; a fourth policy decision on one package
#      stays for a person.
#
# Needs tmux. Without it: SKIP, and a failure when CI is set (N-D6).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
FIX="$HERE/fixtures/gate-fv0"
USER_FILE="$FIX/user.json"

if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP gate-fv0: tmux not found\n'
  finish
fi

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
unset TMUX TMUX_PANE CLAUDECODE FLEET_CONFIG FLEET_ONLY_ISSUE NODE_OPTIONS
OWN_TMUX_DIR=""
if [ -z "${TMUX_TMPDIR:-}" ]; then OWN_TMUX_DIR=$(mktemp -d /tmp/ffv.XXXXXX); export TMUX_TMPDIR="$OWN_TMUX_DIR"; fi
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
SOCK="fleet-fv0-test-$$"
export FLEET_TMUX_SOCKET="$SOCK"
SOCKDIR="$TMUX_TMPDIR/tmux-$(id -u)"
tx() { tmux -f /dev/null -L "$SOCK" "$@"; }
export FLEET_STUB_LOGIN=coordinator
export FLEET_USER_CONFIG="$USER_FILE"
# A relay ends a claude that has ended its turn and stays up after this long (F0.3).
export FLEET_RELAY_IDLE_EXIT_MS=1000

# --- reaping (T0.2), as tests/gate-tv0.test.sh ------------------------------------
register_pid() { # <pid>
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
alive() {
  local st
  st=$(ps -o stat= -p "$1" 2> /dev/null); st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ]
}
registered_live() {
  local want
  alive "${1##*/}" || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "${1##*/}" 2> /dev/null)" = "$want" ]
}
register_sessions() {
  local p
  [ -f "$FX/state/state.json" ] && for p in $(node -e 'for (const s of Object.values(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sessions||{})) if (s.pid) console.log(s.pid)' "$FX/state/state.json"); do
    alive "$p" && register_pid "$p"
  done
  register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
}
reap_all() {
  local f i=0 live=() still
  for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && live+=("$f"); done
  for f in ${live[@]+"${live[@]}"}; do kill -TERM "${f##*/}" 2> /dev/null; done
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 70 ]; do
    sleep 0.1; i=$((i + 1))
    still=()
    for f in "${live[@]}"; do registered_live "$f" && still+=("$f"); done
    live=(${still[@]+"${still[@]}"})
  done
  for f in ${live[@]+"${live[@]}"}; do kill -KILL "${f##*/}" 2> /dev/null; done
  tx kill-server 2> /dev/null
  rm -f "$SOCKDIR/$SOCK"
  rmdir "$SOCKDIR" 2> /dev/null
}
cleanup() {
  reap_all
  [ -n "$OWN_TMUX_DIR" ] && rm -rf "$OWN_TMUX_DIR"
  rm -rf "$TMP"
}
trap cleanup EXIT

# --- a fixture fleet ------------------------------------------------------------
# fleet_fixture <name> <workerTerminal> <packages JSON> [<config members JSON>]
# Sets FX and the stub environment. Packages: [{ n, id, branch, ready, env }];
# env is the package's execution.env. Each package's issue is #n, its title
# "<id> ...". The config members are merged over the base config.
fleet_fixture() {
  FX="$TMP/$1"
  mkdir -p "$FX/gh" "$FX/rec" "$FX/state" "$FX/bin"
  chmod 700 "$FX/state"
  git init -q --bare -b main "$FX/remote.git"
  git clone -q "$FX/remote.git" "$FX/clone" 2> /dev/null
  git -C "$FX/clone" checkout -q -b main 2> /dev/null || true
  git -C "$FX/clone" config user.email f@example.invalid; git -C "$FX/clone" config user.name fixture
  printf '# api\n' > "$FX/clone/README.md"
  git -C "$FX/clone" add -A && git -C "$FX/clone" commit -qm init && git -C "$FX/clone" push -q -u origin main
  fixture_standards "$FX/clone" && git -C "$FX/clone" push -q origin main
  node - "$FX/gh" "$3" <<'JS'
const fs = require('fs'); const [dir, pkgs] = process.argv.slice(2);
const body = p => `**Part of** #1 · **Phase 1 · x** · **Repo:** \`acme/api\`\n\n## Goal\n${p.id}\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: 'f', branch: p.branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo', ...(p.env ? { env: p.env } : {}) } })}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program F', body: '', state: 'OPEN', labels: ['epic'] },
  ...JSON.parse(pkgs).map(p => ({ number: p.n, title: `${p.id} gate package`, body: body(p), state: 'OPEN', labels: p.ready ? ['agent-ready', 'cell:queued', 'worker:a'] : [] })),
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
  printf '#!/usr/bin/env bash\nexec bash "%s/gh-wrap.sh" "%s/stubs/gh.js" "$@"\n' "$FIX" "$HERE" > "$FX/bin/gh"
  printf '#!/usr/bin/env bash\nexec node "%s/worker.js" "$@"\n' "$FIX" > "$FX/bin/claude"
  printf '#!/bin/sh\nexit 0\n' > "$FX/bin/curl"
  chmod +x "$FX/bin/gh" "$FX/bin/claude" "$FX/bin/curl"
  node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))' "$FX/claude.json" "$FX/clone"
  local extra=${4:-}
  [ -n "$extra" ] || extra='{}'
  node - "$FX" "$2" "$PLUGIN" "$extra" <<'JS'
const fs = require('fs'); const [fx, terminal, plugin, extra] = process.argv.slice(2);
const cfg = {
  repo: 'acme/host', epic: 1,
  targets: [{ repo: 'acme/api', localPath: `${fx}/clone`, defaultBranch: 'main',
    permissions: { allow: ['Bash(make:*)'] },
    env: { FV0_TARGET_VAR: 'from-target', FV0_OVERRIDE: 'from-target' } }],
  workers: { a: { mode: 'local' } },
  wipCap: 4, worktreesDir: `${fx}/wt`, stateDir: `${fx}/state`, pluginRoot: plugin,
  maxEscalations: 2, noMovementLimit: 99, sessionTimeoutMinutes: 60, killGraceSeconds: 2,
  workerTerminal: terminal, decisionPolicy: 'recommended',
  notify: { desktop: false, ntfy: { server: 'http://127.0.0.1:9/', topic: 'fleet-fv0-test' } },
  ...JSON.parse(extra),
};
fs.writeFileSync(`${fx}/fleet.config.json`, JSON.stringify(cfg, null, 2));
JS
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  export CLAUDE_BIN="$FX/bin/claude" CURL_BIN="$FX/bin/curl" CLAUDE_CONFIG_FILE="$FX/claude.json"
  export GATE_FV0_REC="$FX/rec" GATE_FV0_TARGET="acme/api"
  N=0
}

# --- helpers ----------------------------------------------------------------------
fleet() { (cd "$FX" && node "$FLEET" "$@" --config "$FX/fleet.config.json"); }
# cycle: one applied cycle; OUT its report, EXIT its code. The relays are registered for the reap.
# A cycle's alarms are printed as a note, so a red names what the cycle saw.
cycle() {
  N=$((N + 1)); OUT=$(fleet cycle --apply --json 2> "$FX/cycle-$N.err"); EXIT=$?; register_sessions
  local a; a=$(out 'b.alarms.map(x => x.code + " #" + x.issue + ": " + x.detail).join("\n")')
  [ -z "$a" ] || printf '  note  %s cycle %s alarms:\n%s\n' "${FX##*/}" "$N" "$(printf '%s\n' "$a" | sed 's/^/          /')"
}
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
out() { printf '%s' "$OUT" | js "$1"; }
state() { node -e "const s = JSON.parse(require('fs').readFileSync('$FX/state/state.json', 'utf8')); const v = ($1); console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# rec <package> <attempt> <js over r>: the worker's record of that attempt.
rec() { node -e "const fs=require('fs'), f=process.argv[1]; if (!fs.existsSync(f)) { console.log('(no record)'); process.exit(0); } const r=JSON.parse(fs.readFileSync(f,'utf8')); const v=($3); console.log(typeof v === 'string' ? v : JSON.stringify(v));" "$FX/rec/$1.$2.json"; }
# after <package> <attempt> <flag>: the argv elements after <flag>, up to the next --flag, joined by |.
after() { rec "$1" "$2" "(a => { const i = a.indexOf('$3'); if (i < 0) return '(no $3)'; const o = []; for (const x of a.slice(i + 1)) { if (x.startsWith('--')) break; o.push(x); } return o.join('|'); })(r.argv)"; }
# records <issue key> <text>: the comments on <repo>#<n> containing <text>, counted.
records() { node -e "const c = (JSON.parse(require('fs').readFileSync('$FX/gh/comments.json', 'utf8'))[process.argv[1]] || []); console.log(c.filter(x => x.body.includes(process.argv[2])).length)" "$1" "$2"; }
wait_exit() { wait_for_file "$FX/state/logs/$1.exit" 30 || _fail "worker $1 has exited" "no exit file; $(tail -c 300 "$FX/state/logs/$1.log" 2> /dev/null | tr '\n' '|')"; }
launched() { out 'b.launched.map(l => l.id + " " + l.attempt).sort().join(",")'; }
list_item() { fleet unblock list --json 2> /dev/null | js "(i => i ? ($2) : 'no item $1')(b.items.find(i => i.id === '$1'))"; }
on_branch() { git --git-dir "$FX/remote.git" cat-file -e "$1:.agentic/cells/$1/BLOCKER.md" 2> /dev/null && echo yes || echo no; }

SHIPPED_ALLOW="$(node -e "console.log(require('$FLEET_DIR/src/config').DEFAULT_WORKER_ALLOW.join('|'))")"
SHIPPED_DENY="$(node -e "console.log(require('$FLEET_DIR/src/config').DEFAULT_WORKER_DENY.join('|'))")"
U="user:$USER_FILE"

# =====================================================================================
# L, A (tmux), U: one tmux fleet.
#   F1.1 #11 refused `npm test --watch` (the user rule approves), then opens its PR
#   F1.2 #12 refused `gh pr view --web 3` (shipped allow, user deny: not approved)
#   F1.3 #13 refused `docker compose up` (no rule), then opens its PR
#   F1.4 #14 held until U, then opens its PR
# =====================================================================================
echo "L, A, U. a tmux fleet"
fleet_fixture tmux tmux '[
  {"n":11,"id":"F1.1","branch":"feat/f1-1-npm","ready":true,"env":{"FV0_OVERRIDE":"from-package"}},
  {"n":12,"id":"F1.2","branch":"feat/f1-2-web","ready":true},
  {"n":13,"id":"F1.3","branch":"feat/f1-3-docker","ready":true},
  {"n":14,"id":"F1.4","branch":"feat/f1-4-other","ready":false}]'
export GATE_FV0_PLAN='{
  "F1.1": [{"blocker":"allow-rule","deny":["npm test --watch"]}, {"pr":true}],
  "F1.2": [{"blocker":"allow-rule","deny":["gh pr view --web 3"]}],
  "F1.3": [{"blocker":"allow-rule","deny":["docker compose up"]}, {"pr":true}],
  "F1.4": [{"pr":true}]}'

cycle
assert_eq 0 "$EXIT" "L: the first cycle exits 0"
assert_eq "F1.1 1,F1.2 1,F1.3 1" "$(launched)" "L: the cycle launches F1.1, F1.2 and F1.3"
for k in 11 12 13; do wait_exit "$k-1"; done
assert_contains "$(rec F1.1 1 'r.argv.join(" ")')" "--input-format stream-json" "L: F1.1 ran under the relay (tmux)"

# --- L. layers reach the worker ---
assert_eq "$SHIPPED_ALLOW|Bash(npm test:*)|Bash(make:*)" "$(after F1.1 1 --allowedTools)" "L: shipped, user and target allow rules after --allowedTools"
assert_eq "$SHIPPED_DENY|Bash(gh pr view --web:*)" "$(after F1.1 1 --disallowedTools)" "L: shipped and user deny rules after --disallowedTools"
assert_eq "from-user" "$(rec F1.1 1 'r.env.FV0_USER_VAR')" "L: the worker env carries the user variable"
assert_eq "from-target" "$(rec F1.1 1 'r.env.FV0_TARGET_VAR')" "L: the worker env carries the target variable"
assert_eq "from-package" "$(rec F1.1 1 'r.env.FV0_OVERRIDE')" "L: the package override wins over target and user"
assert_eq "from-target" "$(rec F1.2 1 'r.env.FV0_OVERRIDE')" "L: a package without the override gets the target value over the user value"
assert_contains "$(rec F1.1 1 'r.prompt')" "FV0_OVERRIDE=from-package" "L: the prompt names the package override"

DOC=$(fleet doctor --json 2> /dev/null)
layer() { printf '%s' "$DOC" | js "(e => e ? e.value + ' (' + e.layer + ')' : 'none')(b.effectiveConfig.find(x => x.path === '$1' && (x.value === '$2' || '$2' === '')))"; }
assert_eq "Bash(git status:*) (shipped)" "$(layer 'targets[0].permissions.allow' 'Bash(git status:*)')" "L: doctor names a shipped allow rule's layer"
assert_eq "Bash(npm test:*) ($U)" "$(layer 'targets[0].permissions.allow' 'Bash(npm test:*)')" "L: doctor names a user allow rule's layer"
assert_eq "Bash(make:*) (target)" "$(layer 'targets[0].permissions.allow' 'Bash(make:*)')" "L: doctor names a target allow rule's layer"
assert_eq "Bash(gh pr merge:*) (shipped)" "$(layer 'targets[0].permissions.deny' 'Bash(gh pr merge:*)')" "L: doctor names a shipped deny rule's layer"
assert_eq "Bash(gh pr view --web:*) ($U)" "$(layer 'targets[0].permissions.deny' 'Bash(gh pr view --web:*)')" "L: doctor names a user deny rule's layer"
assert_eq "from-user ($U)" "$(layer 'targets[0].env.FV0_USER_VAR' '')" "L: doctor names the user variable's layer"
assert_eq "from-target (target)" "$(layer 'targets[0].env.FV0_TARGET_VAR' '')" "L: doctor names the target variable's layer"
assert_eq "from-target (target)" "$(layer 'targets[0].env.FV0_OVERRIDE' '')" "L: doctor names the target layer of the variable the package overrides"
assert_contains "$(layer decisionPolicy '')" "recommended (fleet:$FX/fleet.config.json)" "L: doctor names the fleet layer of decisionPolicy"

# --- A. the reaping cycle re-dispatches the approved refusal, with no person ---
cycle
assert_eq 0 "$EXIT" "A: the reaping cycle exits 0"
assert_eq "parked" "$(out 'b.reaped.filter(x => x.issue === 11).map(x => x.outcome).join()')" "A: F1.1 is reaped parked"
assert_eq "F1.1 2" "$(launched)" "A: F1.1, refused a command a user rule approves, is re-dispatched in the next cycle; nothing else is"
assert_eq 1 "$(records 'acme/host#1' 'refused commands approved: Bash(npm test:*)')" "A: the epic carries the record"
assert_contains "$(out 'JSON.stringify(b.refused)')" '"id":"F1.1","issue":11,"command":"npm test --watch","rule":"Bash(npm test:*)","status":"approved"' "A: the cycle reports the refusal approved by the user rule"
wait_exit 11-2
assert_contains "$(after F1.1 2 --allowedTools)" "Bash(npm test:*)" "A: the re-dispatch carries the user rule"

# --- A. allow and deny: not approved ---
assert_contains "$(out 'JSON.stringify(b.refused)')" '"id":"F1.2","issue":12,"command":"gh pr view --web 3"' "A: F1.2's refusal is reported"
assert_eq "asked" "$(out 'b.refused.filter(x => x.issue === 12).map(x => x.status).join()')" "A: a refusal matching an allow and a deny rule is not approved"
assert_eq 0 "$(records 'acme/host#1' 'Bash(gh pr view')" "A: and no record approves it"
assert_eq "parked" "$(state 's.sessions[12].status')" "A: F1.2 stays parked"

# --- U. unapproved: stays parked under the policy, asks for the exact rule ---
assert_eq "asked Bash(docker compose *)" "$(out 'b.refused.filter(x => x.issue === 13).map(x => x.status + " " + x.rule).join()')" "U: F1.3's refusal of docker compose up is asked, rule Bash(docker compose *)"
assert_eq '["Bash(docker compose *)"]|allow-rule' "$(list_item refused:F1.3 'JSON.stringify(i.rules) + "|" + i.class')" "U: refused:F1.3 names Bash(docker compose *)"
assert_contains "$(list_item refused:F1.3 'i.policy')" "stay" "U: the policy leaves refused:F1.3 for a person"
cycle
assert_eq "" "$(launched)" "U: a further cycle launches nothing"
assert_eq 0 "$(out 'b.decided.filter(d => d.issue === 13).length')" "U: and the policy decides nothing for F1.3"
assert_eq "parked parked" "$(state 's.sessions[13].status + " " + s.sessions[12].status')" "U: F1.3 and F1.2 stay parked"

APPLY=$(fleet unblock apply --item refused:F1.3 --option package --apply 2> "$FX/apply.err"); RC=$?
assert_eq 0 "$RC" "U: allow for this package exits 0"
assert_eq '{"F1.3":["Bash(docker compose *)"]}' "$(state 's.packageAllow')" "U: the rule is the package's"
for l in agent-ready cell:queued worker:a; do "$GH_BIN" issue edit 14 --repo acme/host --add-label "$l" > /dev/null; done
cycle
assert_eq "F1.3 2,F1.4 1" "$(launched)" "U: F1.3 relaunches, and F1.4 launches"
wait_exit 13-2; wait_exit 14-1
assert_contains "$(after F1.3 2 --allowedTools)" "Bash(docker compose *)" "U: F1.3's relaunch carries Bash(docker compose *)"
assert_not_contains "$(after F1.3 1 --allowedTools)" "docker" "U: its first launch did not"
assert_not_contains "$(after F1.4 1 --allowedTools)" "docker" "U: no other package's launch carries it"
assert_not_contains "$(after F1.1 2 --allowedTools)" "docker" "U: nor F1.1's"
reap_all

# =====================================================================================
# A (detached): a refusal the target rule approves.
#   F2.1 #21 refused `make lint` (the target rule approves), then opens its PR
# =====================================================================================
echo "A. a detached fleet"
fleet_fixture detached detached '[{"n":21,"id":"F2.1","branch":"feat/f2-1-make","ready":true}]'
export GATE_FV0_PLAN='{ "F2.1": [{"blocker":"allow-rule","deny":["make lint"]}, {"pr":true}] }'
cycle
assert_eq "F2.1 1" "$(launched)" "A detached: the first cycle launches F2.1"
wait_exit 21-1
assert_eq "-p" "$(rec F2.1 1 'r.argv[0]')" "A detached: F2.1 ran detached (-p <prompt>)"
cycle
assert_eq "parked" "$(out 'b.reaped.filter(x => x.issue === 21).map(x => x.outcome).join()')" "A detached: F2.1 is reaped parked"
assert_eq "F2.1 2" "$(launched)" "A detached: refused a command a target rule approves, F2.1 is re-dispatched in the next cycle"
assert_eq 1 "$(records 'acme/host#1' 'refused commands approved: Bash(make:*)')" "A detached: the epic carries the record"
wait_exit 21-2
assert_contains "$(after F2.1 2 --allowedTools)" "Bash(make:*)" "A detached: the re-dispatch carries the target rule"
cycle
assert_eq "pr" "$(out 'b.reaped.filter(x => x.issue === 21).map(x => x.outcome).join()')" "A detached: the re-dispatched worker's PR is reaped"

# =====================================================================================
# P, N (scope, cap): a tmux fleet under the policy.
#   F3.1 #31 opens its PR, pushes BLOCKER.md (Class: lane-test, recommends (b)),
#            emits its result and stays up; then answers the rework and exits
#   F3.2 #32 pushes BLOCKER.md with Class: scope
#   F3.3 #33 pushes BLOCKER.md with Class: lane-test on every attempt
# =====================================================================================
echo "P, N. a tmux fleet under the policy"
fleet_fixture policy tmux '[
  {"n":31,"id":"F3.1","branch":"feat/f3-1-pr","ready":true},
  {"n":32,"id":"F3.2","branch":"feat/f3-2-scope","ready":true},
  {"n":33,"id":"F3.3","branch":"feat/f3-3-cap","ready":true}]'
export GATE_FV0_PLAN='{
  "F3.1": [{"pr":true,"blocker":"lane-test","linger":true}, {}],
  "F3.2": [{"blocker":"scope"}],
  "F3.3": [{"blocker":"lane-test"}]}'
cycle
assert_eq "F3.1 1,F3.2 1,F3.3 1" "$(launched)" "P: the first cycle launches F3.1, F3.2 and F3.3"
R31=$(state 's.sessions[31].pid')
wait_for_file "$FX/rec/F3.1.1.signal" 30 || _fail "P: the relay ended the lingering worker" "$(tail -c 300 "$FX/state/logs/31-1.log" 2> /dev/null | tr '\n' '|')"
assert_eq SIGTERM "$(cat "$FX/rec/F3.1.1.signal" 2> /dev/null)" "P: the worker that stayed up after its result got SIGTERM from the relay"
wait_exit 31-1; wait_exit 32-1; wait_exit 33-1
assert_eq 0 "$(tr -d '\n' < "$FX/state/logs/31-1.exit" 2> /dev/null)" "P: its exit file says how the last turn ended (0)"
assert_contains "$(cat "$FX/state/logs/31-1.log" 2> /dev/null)" "idle 1000 ms after its last event" "P: the log names the idle end"
assert_eq yes "$(on_branch feat/f3-1-pr)" "P: its BLOCKER.md is on the branch"
assert_eq "OPEN" "$(node -e "console.log(require('$FX/gh/prs.json').find(p => p.headRefName === 'feat/f3-1-pr').state)")" "P: its PR is open"
PR31=$(node -e "console.log(require('$FX/gh/prs.json').find(p => p.headRefName === 'feat/f3-1-pr').number)")

cycle
assert_eq "parked" "$(out 'b.reaped.filter(x => x.issue === 31).map(x => x.outcome).join()')" "P: the next cycle reaps F3.1 parked"
assert_contains "$(out 'b.reaped.filter(x => x.issue === 31).map(x => x.detail).join()')" "PR #$PR31" "P: the reap names the open PR"
LAUNCH31="$(out 'b.launched.filter(l => l.issue === 31).map(l => l.attempt).join()')"
cycle
LAUNCH31="$LAUNCH31$(out 'b.launched.filter(l => l.issue === 31).map(l => l.attempt).join()')"
assert_contains "$(out 'JSON.stringify(b.decided)')" "\"id\":\"ask:F3.1-q1\",\"issue\":31,\"package\":\"F3.1\",\"option\":\"b\"" "P: the policy decides ask:F3.1-q1 on its recommended option"
assert_eq 1 "$(records 'acme/host#1' 'F3.1-q1 decided (policy recommended')" "P: the decision is recorded on the epic"
assert_eq no "$(on_branch feat/f3-1-pr)" "P: BLOCKER.md is removed from the branch"
HEAD31=$(git --git-dir "$FX/remote.git" rev-parse feat/f3-1-pr)
# The REWORK is posted as the forge login fleet runs as (FLEET_STUB_LOGIN).
assert_eq 1 "$(records "acme/api#$PR31" "REWORK: $FLEET_STUB_LOGIN @ $HEAD31")" "P: REWORK: at the pushed head on the PR"
assert_eq "2" "$LAUNCH31" "P: within two cycles of the worker ending, F3.1 is re-dispatched (attempt 2)"
wait_exit 31-2
assert_contains "$(rec F3.1 2 'r.prompt')" "PR #$PR31" "P: the re-dispatch's prompt names the PR"
assert_contains "$(rec F3.1 2 'r.prompt')" "REWORK" "P: and carries the REWORK"
if [ -n "$R31" ] && alive "$R31"; then _fail "P: the first relay is gone" "pid $R31"; else _pass "P: the first relay is gone"; fi

# --- N. scope is never applied; the fourth policy decision stays for a person ---
# F3.3: decided once above (cycle 3). Each round: wait for the worker, one cycle
# reaps it parked, the next decides it and re-dispatches it.
assert_contains "$(out 'JSON.stringify(b.decided.map(d => d.id))')" "ask:F3.3-q1" "N: the policy decides F3.3's first ask"
for k in 2 3 4; do
  wait_exit "33-$k"
  cycle
  assert_eq parked "$(state 's.sessions[33].status')" "N: F3.3 attempt $k is reaped parked"
  cycle
  if [ "$k" -lt 4 ]; then
    assert_contains "$(out 'JSON.stringify(b.decided.map(d => d.id))')" "ask:F3.3-q$k" "N: policy decision $k on F3.3 is applied"
    assert_eq "F3.3 $((k + 1))" "$(out 'b.launched.filter(l => l.issue === 33).map(l => l.id + " " + l.attempt).join()')" "N: F3.3 is re-dispatched, attempt $((k + 1))"
  fi
done
assert_eq '[]' "$(out 'JSON.stringify(b.decided.filter(d => d.issue === 33))')" "N: a fourth policy decision on F3.3 is not applied"
assert_contains "$(out 'b.decideNotes.join("\n")')" "ask:F3.3-q4 stays for a person: stay (cap" "N: the report says it stays for a person (cap)"
assert_eq 3 "$(state 's.policyDecisions["F3.3"]')" "N: three policy decisions are counted on F3.3"
assert_eq parked "$(state 's.sessions[33].status')" "N: F3.3 stays parked"
assert_contains "$(list_item ask:F3.3-q4 'i.policy')" "stay (cap" "N: unblock list shows it stays (cap)"
cycle
assert_eq '[]' "$(out 'JSON.stringify(b.decided.filter(d => d.issue === 33))')" "N: and a further cycle does not apply it"

assert_eq 0 "$(records 'acme/host#1' 'F3.2-q1 decided')" "N: an ask with Class: scope is never applied, after $N cycles"
assert_eq yes "$(on_branch feat/f3-2-scope)" "N: its BLOCKER.md stays on the branch"
assert_eq parked "$(state 's.sessions[32].status')" "N: F3.2 stays parked"
assert_eq "scope | stay (class scope not allowed)" "$(list_item ask:F3.2-q1 'i.class + " | " + i.policy')" "N: unblock list shows class scope, not allowed"
assert_eq 1 "$(ls "$FX/rec" | command grep -c '^F3\.2\..*\.json$')" "N: F3.2 was launched once"
reap_all

# =====================================================================================
# N: configs that fail before any launch.
# =====================================================================================
echo "N. refused configs"
neg() { # <label> <expected message part>
  OUT=$(fleet cycle --apply --json 2> "$FX/neg.err"); EXIT=$?
  assert_ne 0 "$EXIT" "N: $1: the cycle fails"
  assert_contains "$(cat "$FX/neg.err")$OUT" "$2" "N: $1: the failure names $2"
  assert_eq 0 "$(ls "$FX/rec" | wc -l | tr -d ' ')" "N: $1: no worker was launched"
  assert_eq "no" "$([ -f "$FX/state/state.json" ] && state 'Object.keys(s.sessions || {}).length ? "yes" : "no"' || echo no)" "N: $1: no session is recorded"
}
export GATE_FV0_PLAN='{ "F4.1": [{"pr":true}] }'
NEGPKG='[{"n":41,"id":"F4.1","branch":"feat/f4-1-neg","ready":true}]'
fleet_fixture neg-allow tmux "$NEGPKG"
node -e 'const f=process.argv[1], fs=require("fs"); const c=JSON.parse(fs.readFileSync(f,"utf8")); c.targets[0].workerAllow=["Bash(npm test:*)"]; fs.writeFileSync(f, JSON.stringify(c, null, 2))' "$FX/fleet.config.json"
neg "a config with workerAllow" "targets[0].workerAllow"

fleet_fixture neg-user tmux "$NEGPKG"
printf '{"targets": [{"repo": "acme/other", "localPath": "/x"}]}\n' > "$FX/user.json"
FLEET_USER_CONFIG="$FX/user.json" neg "a user file with targets" "targets"
assert_contains "$(cat "$FX/neg.err")$OUT" "$FX/user.json" "N: a user file with targets: the failure names the user file"

fleet_fixture neg-env tmux "$NEGPKG"
node -e 'const f=process.argv[1], fs=require("fs"); const c=JSON.parse(fs.readFileSync(f,"utf8")); c.targets=[{ repo: "acme/api", localPath: process.argv[2], defaultBranch: "main", env: { GH_TOKEN: "x" } }]; fs.writeFileSync(f, JSON.stringify(c, null, 2))' "$FX/fleet.config.json" "$FX/clone"
neg "a target env with GH_TOKEN" "targets[0].env.GH_TOKEN"

# --- nothing is left ---
reap_all
LEFT=""; for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && LEFT="$LEFT ${f##*/}"; done
assert_empty "$LEFT" "no registered process outlives the gate"

finish
