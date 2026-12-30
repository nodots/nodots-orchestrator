#!/usr/bin/env bash
# Fixture test for `fleet launch <n>` and the alarms that carry no issue (J0.4,
# #540): a dispatch that fails for a fleet-wide reason names that reason.
#
# What is proved, against a real git remote, the gh stub and the claude stub:
#   A. a latched fleet: `fleet launch <n> --apply` lists the `latched` alarm and
#      exits 78; without --apply the report lists the same alarm, same detail;
#   B. a cycle lock held by a live process: `locked`, exit 79;
#   C. no launch and an alarm for the issue: EXIT.internal (70), as before, also
#      beside a fleet-wide alarm;
#   D. a launch that succeeds exits 0 and lists the fleet-wide alarm the cycle
#      raised (a failed PR read, `pulls-failed`).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- a real remote and clone --------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

# --- stubs -------------------------------------------------------------------
# gh is the shared stub behind a wrapper: while $TMP/fail-pulls exists, the PR
# read (tracker.js pullsByHead, a GraphQL query) fails as a 502 would.
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
cat > "$STUB/gh" <<EOF
#!/usr/bin/env bash
if [ -e "$TMP/fail-pulls" ]; then
  case "\$*" in *'pullRequests(headRefName'*) echo 'HTTP 502: Bad Gateway (fixture)' >&2; exit 1 ;; esac
fi
exec node "$STUB/gh.js" "\$@"
EOF
chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"

scope_body() { # branch
  printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":["contracts/**"],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"
}
node - "$TMP/gh" "$(scope_body feat/t1-1-first)" <<'JS'
const fs = require('fs'); const [dir, b10] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 First thing', body: b10, state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 1, "noMovementLimit": 3, "sessionTimeoutMinutes": 5,
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
codes() { printf '%s' "$1" | js 'b.alarms.map(a => a.code).join(",")'; }
LATCH_DETAIL='stop condition fired at 2026-12-28T08:00:00.000Z after 3 cycles without movement; run `fleet resume --reason <text>`'

# --- A. a latched fleet: the launch names the latch ---------------------------
mkdir -p "$TMP/state"
node -e "require('fs').writeFileSync('$TMP/state/state.json', JSON.stringify({version:1,sessions:{},dispatches:{},streak:3,latched:{at:'2026-12-28T08:00:00.000Z',streak:3,reason:'3 consecutive cycles without movement'},lastCycleId:null,unposted:[]}))"
OUT=$(fleet launch 10 --apply 2>/dev/null); EXIT=$?
assert_eq 78 "$EXIT" "A: launch --apply on a latched fleet exits 78"
assert_eq "latched" "$(codes "$OUT")" "A: launch --apply lists the latched alarm"
assert_eq "$LATCH_DETAIL" "$(printf '%s' "$OUT" | js 'b.alarms[0].detail')" "A: the alarm carries the latch detail"
assert_eq "[] false" "$(printf '%s' "$OUT" | js 'JSON.stringify(b.launched) + " " + b.dryRun')" "A: nothing was launched"
OUT=$(fleet launch 10 2>/dev/null); EXIT=$?
assert_eq "true" "$(printf '%s' "$OUT" | js 'b.dryRun')" "A: without --apply the run is a dry run"
assert_eq "1" "$(printf '%s' "$OUT" | js 'b.alarms.filter(a => a.code === "latched").length')" "A: the dry run lists the latched alarm, once"
assert_eq "$LATCH_DETAIL" "$(printf '%s' "$OUT" | js '(b.alarms.find(a => a.code === "latched") || {}).detail')" "A: the dry run's alarm has the same detail text"
[ -d "$TMP/worktrees" ] && _fail "A: a latched fleet makes no worktree" "worktrees dir exists" || _pass "A: a latched fleet makes no worktree"
assert_eq "3 consecutive cycles without movement" "$(node -e "console.log(require('$TMP/state/state.json').latched.reason)")" "A: the latch is kept"
# A fleet that is not latched gets no latched alarm from the dry run.
rm -f "$TMP/state/state.json"
OUT=$(fleet launch 10 2>/dev/null); EXIT=$?
assert_eq "0" "$(printf '%s' "$OUT" | js 'b.alarms.filter(a => a.code === "latched").length')" "A: a dry run on a fleet that is not latched lists no latched alarm"

# --- B. a cycle lock held by a live process -----------------------------------
node -e "require('fs').writeFileSync('$TMP/state/cycle.lock', JSON.stringify({pid:process.ppid, host:require('os').hostname(), bootId:require('$FLEET_DIR/src/store.js').bootId(), startedAt:new Date().toISOString()}))"
OUT=$(fleet launch 10 --apply 2>/dev/null); EXIT=$?
assert_eq 79 "$EXIT" "B: launch --apply under a live cycle lock exits 79"
assert_eq "locked" "$(codes "$OUT")" "B: launch --apply lists the locked alarm"
assert_contains "$(printf '%s' "$OUT" | js 'b.alarms[0].detail')" "still holds the lock" "B: the alarm names the holder"
rm -f "$TMP/state/cycle.lock"

# --- C. no launch and an alarm for the issue: EXIT.internal, as before --------
# An untrusted workspace refuses the launch (launch-trust, for issue 10).
OUT=$(CLAUDE_CONFIG_FILE="$TMP/untrusted.json" fleet launch 10 --apply 2>/dev/null); EXIT=$?
assert_eq 70 "$EXIT" "C: no launch and an alarm for the issue exits 70"
assert_eq '[{"code":"launch-trust","issue":10}]' "$(printf '%s' "$OUT" | js 'b.alarms.map(a => ({ code: a.code, issue: a.issue }))')" "C: the alarm for the issue is listed"
touch "$TMP/fail-pulls"
OUT=$(CLAUDE_CONFIG_FILE="$TMP/untrusted.json" fleet launch 10 --apply 2>/dev/null); EXIT=$?
assert_eq 70 "$EXIT" "C: beside a fleet-wide alarm, the alarm for the issue still exits 70"
assert_eq "launch-trust,pulls-failed" "$(printf '%s' "$OUT" | js 'b.alarms.map(a => a.code).sort().join(",")')" "C: both alarms are listed"

# --- D. a launch that succeeds lists the fleet-wide alarm and exits 0 ----------
OUT=$(fleet launch 10 --apply 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "D: a launch that succeeds exits 0, whatever alarms are listed"
assert_eq "10" "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.issue).join(",")')" "D: #10 was launched"
assert_contains ",$(codes "$OUT")," ",pulls-failed," "D: the fleet-wide alarm the cycle raised is listed"
assert_contains "$(printf '%s' "$OUT" | js '(b.alarms.find(a => a.code === "pulls-failed") || {}).detail')" "502" "D: the alarm carries the failed read's error"
rm -f "$TMP/fail-pulls"
# The worker is detached: let the stub finish before the fixture is removed.
wait_for_file "$TMP/state/logs/*.exit" 30 || _fail "D: the launched stub finished" "no exit file in $TMP/state/logs"

finish
