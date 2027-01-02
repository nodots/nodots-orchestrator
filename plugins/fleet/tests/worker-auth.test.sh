#!/usr/bin/env bash
# A worker whose CLI cannot authenticate is a fault of the host (#165): alarm
# worker-auth, the fleet latches, and the package is relaunched after `fleet
# resume` at the same attempt and tier, with no escalation counted.
#
#   A. authFailure and classify: which results are one, and what wins over it.
#   B. the cycle, end to end: two workers of three fail; nothing launches until
#      the resume, then both are relaunched at attempt 1.
#   C. a failure the last resume has already answered does not latch again.
#   D. a later run at the same attempt is judged by its own log and exit file.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
SRC="$(cd .. && pwd -P)/src/reap.js"
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- A. authFailure, classify ---------------------------------------------------
js() { node -e "const r=require('$SRC'); const E={type:'result',is_error:true,terminal_reason:'api_error',api_error_status:null,num_turns:1,total_cost_usd:0,result:'Failed to authenticate: OAuth session expired'}; $1"; }
auth() { js "console.log(r.authFailure($1))"; }
assert_eq "Failed to authenticate: OAuth session expired" "$(auth E)" "A: the observed result is an authentication failure"
assert_eq "refused" "$(auth "{...E,api_error_status:401,result:'refused'}")" "A: a 401 is one, whatever the message"
assert_eq "null" "$(auth "{...E,api_error_status:400,result:'prompt is too long'}")" "A: another API error on the first turn is not"
assert_eq "null" "$(auth "{...E,total_cost_usd:0.4,num_turns:12}")" "A: a run that did work first is not"
assert_eq "null" "$(auth "{...E,is_error:false}")" "A: a result without an error that mentions authentication is not"
assert_eq "null" "$(auth null)" "A: no result is not"
S="{issue:10,id:'T1.1',branch:'b',status:'running',pid:4242,attempt:1,tier:'default'}"
assert_eq "auth relaunch worker-auth" "$(js "const c=r.classify($S,{exitCode:1,auth:'x'}); console.log(c.outcome,c.next,c.reason)")" "A: it is a relaunch, not an escalation"
assert_eq "escalate exit:1" "$(js "const c=r.classify($S,{exitCode:1,auth:null}); console.log(c.outcome,c.reason)")" "A: any other exit 1 escalates as before"
assert_eq "pr" "$(js "console.log(r.classify($S,{exitCode:1,auth:'x',pr:{number:5,state:'OPEN'}}).outcome)")" "A: a PR is still the outcome"

# --- B. the cycle ---------------------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
export CLAUDE_STUB_MODE_T1_1=auth CLAUDE_STUB_MODE_T1_2=auth

body() { printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"feat/%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"; }
node - "$TMP/gh" "$(body t1-1)" "$(body t1-2)" "$(body t1-3)" <<'JS'
const fs = require('fs'); const [dir, ...bodies] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  ...bodies.map((body, i) => ({ number: 10 + i, title: `T1.${i + 1} Thing ${i + 1}`, body, state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] })),
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 1, "noMovementLimit": 5, "sessionTimeoutMinutes": 30,
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
st() { node -e "const s=require('$TMP/state/state.json'); console.log($1)"; }
jq_out() { printf '%s' "$OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }
cycle() { OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?; }
exited() { for n in "$@"; do wait_for_file "$TMP/state/logs/$n-1.exit"; done; }

cycle
assert_eq "10 11" "$(jq_out "r.launched.map(l=>l.issue).join(' ')")" "B: two workers launch; the third waits for a slot"
exited 10 11
cycle
assert_eq "1" "$(jq_out "r.alarms.filter(a=>a.code==='worker-auth').length")" "B: two failures raise one worker-auth alarm"
DETAIL=$(jq_out "(a=>String(a.issue)+' '+a.detail)(r.alarms.find(a=>a.code==='worker-auth'))")
assert_contains "$DETAIL" "undefined on $(node -p 'os.hostname()')" "B: it is the fleet's, and names the host"
assert_contains "$DETAIL" "T1.1 (#10), T1.2 (#11)" "B: and the packages"
assert_contains "$DETAIL" "Failed to authenticate: OAuth session expired" "B: and the CLI's message"
assert_eq "alarm" "$(jq_out r.outcome)" "B: the cycle is an alarm"
assert_eq "0 0" "$(jq_out "r.launched.length+' '+r.escalations.length")" "B: nothing launches, the queued third package included, and nothing escalates"
assert_contains "$(st s.latched.reason)" "worker-auth" "B: the fleet is latched on it"
cycle
assert_eq "78" "$EXIT" "B: the next cycle is refused as latched"

export CLAUDE_STUB_MODE_T1_1=silent CLAUDE_STUB_MODE_T1_2=sleep CLAUDE_STUB_SLEEP=3
# A slot each, so the third package does not take one of theirs.
sed -i 's/"wipCap": 2/"wipCap": 3/' "$TMP/fleet.config.json"
fleet resume --reason "logged in" >/dev/null
cycle
assert_eq "10:1:default 11:1:default 12:1:default" "$(jq_out "r.launched.map(l=>l.issue+':'+l.attempt+':'+l.tier).sort().join(' ')")" "B: after the resume both are relaunched at the same attempt and tier, and the third launches"
assert_eq "1 1" "$(st "s.dispatches['T1.1'].length+' '+s.dispatches['T1.2'].length")" "B: and no dispatch is added, so maxEscalations is untouched"

# --- D. the relaunch is judged by its own run --------------------------------------
assert_eq "true" "$(st "s.sessions[10].logStart > 0")" "D: the record says where this run's log starts"
exited 10 12
cycle
assert_eq "silent" "$(jq_out "(r.reaped.find(x=>x.issue===10)||{}).reason")" "D: the relaunched run is judged by its own log and exit file"
assert_eq "0" "$(jq_out "r.alarms.filter(a=>a.code==='worker-auth').length")" "D: the earlier failure in the same log raises nothing"

# --- C. already answered ----------------------------------------------------------
node - "$TMP" <<'JS'
const fs = require('fs'); const T = process.argv[2]; const f = `${T}/state/state.json`;
const s = JSON.parse(fs.readFileSync(f, 'utf8'));
const log = `${T}/state/logs/12-1.log`;
fs.writeFileSync(log, JSON.stringify({ type: 'result', is_error: true, terminal_reason: 'api_error', num_turns: 1, total_cost_usd: 0, result: 'Failed to authenticate' }) + '\n');
fs.utimesSync(log, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
fs.writeFileSync(`${T}/state/logs/12-1.exit`, '1\n');
s.latched = null; s.resumes.push({ at: new Date().toISOString(), reason: 'again', was: null });
s.sessions = { 12: { ...s.sessions[10], issue: 12, id: 'T1.3', branch: 'feat/t1-3', worktree: `${T}/none`, status: 'running', pid: 999999, attempt: 1, logStart: 0, logPath: log, exitPath: `${T}/state/logs/12-1.exit`, startedAt: new Date(Date.now() - 90000).toISOString(), killedAt: undefined } };
s.dispatches['T1.3'] = [{ n: 1 }];
fs.writeFileSync(f, JSON.stringify(s));
JS
cycle
assert_eq "auth" "$(jq_out "(r.reaped.find(x=>x.issue===12)||{}).outcome")" "C: a worker that failed before the resume is reaped as auth"
assert_eq "0 null" "$(jq_out "r.alarms.filter(a=>a.code==='worker-auth').length") $(st s.latched)" "C: and does not latch the fleet again"
assert_eq "true" "$(jq_out "r.launched.some(l=>l.issue===12 && l.attempt===1)")" "C: it is relaunched at the same attempt"

finish
