#!/usr/bin/env bash
# targets[].workerAllow: permission rules a target's workers get on top of its
# .claude/settings.json, as claude --allowedTools.
#   A. config: a list of rules; anything else refused; absent is [].
#   B. buildArgs: the rules go last, after --allowedTools; none, no flag.
#   C. the BLOCKER.md parser reads "<id> (a note): " as the ask's id.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh
FLEET="$(cd .. && pwd -P)"

cfg() { node -e "
const { validate } = require('$FLEET/src/config');
try { const c = validate({ repo: 'a/b', epic: 1, targets: [{ repo: 'a/c', localPath: '/tmp', defaultBranch: 'main', ...JSON.parse(process.argv[1]) }], workers: { a: { mode: 'local' } }, worktreesDir: '/tmp', stateDir: '/tmp', pluginRoot: '/tmp' }, '/tmp');
  console.log(JSON.stringify(c.targets[0].workerAllow)); } catch (e) { console.log('ERR ' + e.message); }" "$1"; }
assert_eq '[]' "$(cfg '{}')" "A: absent is []"
assert_eq '["Bash(docker compose *)","Read"]' "$(cfg '{"workerAllow":["Bash(docker compose *)","Read"]}')" "A: rules are kept"
assert_contains "$(cfg '{"workerAllow":"Bash(x *)"}')" "must be a list of permission rules" "A: not a list is refused"
assert_contains "$(cfg '{"workerAllow":["--dangerously-skip-permissions"]}')" "is not a permission rule" "A: a flag is refused"
assert_contains "$(cfg '{"workerAllow":["Bash(a (b))"]}')" "is not a permission rule" "A: nested parentheses are refused"

args() { node -e "
const l = require('$FLEET/src/launch');
console.log(JSON.stringify(l.buildArgs({ permissionMode: 'acceptEdits', permissionPrompts: 'none', maxBudgetUsd: 1, models: {}, isolateWorkers: true }, { prompt: 'p', tier: 'default', sessionId: 's', target: JSON.parse(process.argv[1]) })))" "$1"; }
A=$(args '{"workerAllow":["Bash(docker compose *)","Bash(gh run download *)"]}')
assert_contains "$A" '"--setting-sources","project,local","--allowedTools","Bash(docker compose *)","Bash(gh run download *)"]' "B: the rules go last, after --allowedTools"
assert_not_contains "$(args '{"workerAllow":[]}')" "--allowedTools" "B: no rules, no flag"
assert_not_contains "$(args 'null')" "--allowedTools" "B: no target, no flag"

P=$(node -e "
const { parseBlocker } = require('$FLEET/src/blocker');
const b = parseBlocker('# BLOCKER: X\n\n## The ask\n\nX-d (still open): who fixes it? : a separate package : decide-by now : cost-of-waiting red\n');
console.log(JSON.stringify(b.asks.map(a => [a.id, a.question, a.recommendation, a.costOfWaiting])))")
assert_eq '[["X-d","who fixes it?","a separate package","red"]]' "$P" "C: an id with a note is read as the id"

finish
