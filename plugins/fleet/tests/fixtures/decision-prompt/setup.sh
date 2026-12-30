#!/usr/bin/env bash
# The decision-prompt fixture fleet (J0.9), set up at test time:
#   bash setup.sh <dest> [sleeper]
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Three packages are parked, each on a BLOCKER.md with a parsed ask,
# committed on its branch and pushed. The newest cycle record holds one alarm
# on #4, so `fleet unblock list` offers alarm:launch-trust#4 beside its ask.
#
#   #4 D1.1  parked, ask D1.1-a (blocker.md), no PR: a decision's plan is
#            record then unpark, and the next cycle dispatches it again.
#   #5 D1.2  parked, ask D1.2-a (blocker.md), PR #50 open on its branch: the
#            plan is record, unpark, rework, and the next cycle sends the
#            worker back through the review-failed path.
#   #6 D1.3  parked, asks D1.3-a and D1.3-b (blocker-two.md), no PR.
#   #7 D1.4  only with the second argument "sleeper": queued and launchable,
#            for a test that fills the WIP cap with it.
#
#   <dest>/fleet.config.json   repo acme/host, epic 1, target acme/api, worker a,
#                              workerTerminal "detached"
#   <dest>/state/              state.json (three sessions parked), cycles/ (one record)
#   <dest>/remote.git          acme/api's origin, a bare repo
#   <dest>/api                 the clone; <dest>/worktrees/api-d1-<n> the package worktrees
#   <dest>/gh/                 the gh stub's directory (tests/stubs/gh.js); set GH_STUB_DIR
#   <dest>/bin/gh              runs tests/stubs/gh.js; set GH_BIN to it
#   <dest>/claude.json         the workspace trust file; set CLAUDE_CONFIG_FILE to it
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
STUBS="$(cd "$HERE/../../stubs" && pwd -P)"
DEST=${1:?usage: setup.sh <dest> [sleeper]}
SLEEPER=${2:-}
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi

git init -q --bare -b main "$DEST/remote.git"
git init -q -b main "$DEST/api"
git -C "$DEST/api" config user.name fixture
git -C "$DEST/api" config user.email fixture@example.invalid
printf '# api\n' > "$DEST/api/README.md"
mkdir -p "$DEST/api/.claude"
printf '{"enabledPlugins": {"agentic-work-packages@example-market": true}}\n' > "$DEST/api/.claude/settings.json"
printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": []}\n' > "$DEST/api/.claude/standards.json"
git -C "$DEST/api" add -A
git -C "$DEST/api" commit -q -m init
git -C "$DEST/api" remote add origin "$DEST/remote.git"
git -C "$DEST/api" push -q -u origin main
mkdir -p "$DEST/worktrees"

scope_json() { # id branch
  printf '{"feature":"%s","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}' "$1" "$2"
}

# park <id> <branch> <worktree name> <blocker file>: the worktree on <branch>,
# its SCOPE.json and BLOCKER.md in the cell directory, committed and pushed.
park() {
  local id=$1 branch=$2 wt="$DEST/worktrees/$3"
  git -C "$DEST/api" worktree add -q -b "$branch" "$wt"
  mkdir -p "$wt/.agentic/cells/$branch"
  scope_json "$id" "$branch" > "$wt/.agentic/cells/$branch/SCOPE.json"
  git -C "$wt" add -A
  git -C "$wt" commit -q -m "$id: scope"
  sed "s/@ID@/$id/g" "$HERE/$4" > "$wt/.agentic/cells/$branch/BLOCKER.md"
  git -C "$wt" add -A
  git -C "$wt" commit -q -m "$id: blocker"
  git -C "$wt" push -q -u origin "$branch"
}
park D1.1 feat/d1-1-first api-d1-1 blocker.md
park D1.2 feat/d1-2-second api-d1-2 blocker.md
park D1.3 feat/d1-3-third api-d1-3 blocker-two.md
HEAD2=$(git -C "$DEST/worktrees/api-d1-2" rev-parse HEAD)

mkdir -p "$DEST/state/cycles" "$DEST/state/logs" "$DEST/gh" "$DEST/bin"
chmod 700 "$DEST/state"

cat > "$DEST/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "./api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "workerTerminal": "detached",
  "wipCap": 4, "worktreesDir": "./worktrees", "stateDir": "./state",
  "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 5
}
JSON

session() { # issue id branch worktree
  printf '"%s": { "issue": %s, "id": "%s", "worker": "a", "mode": "local", "target": "acme/api", "status": "parked", "outcome": "parked", "attempt": 1, "tier": "default", "branch": "%s", "worktree": "%s", "pid": null, "logPath": "%s", "exitPath": "%s", "startedAt": "2026-12-20T08:00:00.000Z", "endedAt": "2026-12-20T09:00:00.000Z" }' \
    "$1" "$1" "$2" "$3" "$4" "$DEST/state/logs/$1-1.log" "$DEST/state/logs/$1-1.exit"
}
dispatch() { printf '"%s": [{ "n": 1, "tier": "default", "reason": null, "runId": null, "ts": "2026-12-20T08:00:00.000Z" }]' "$1"; }
cat > "$DEST/state/state.json" <<JSON
{
  "version": 1,
  "sessions": {
    $(session 4 D1.1 feat/d1-1-first "$DEST/worktrees/api-d1-1"),
    $(session 5 D1.2 feat/d1-2-second "$DEST/worktrees/api-d1-2"),
    $(session 6 D1.3 feat/d1-3-third "$DEST/worktrees/api-d1-3")
  },
  "dispatches": { $(dispatch D1.1), $(dispatch D1.2), $(dispatch D1.3) },
  "streak": 0,
  "latched": null,
  "lastCycleId": "20261220T090000Z-0001",
  "unposted": []
}
JSON

cat > "$DEST/state/cycles/20261220T090000Z-0001.json" <<'JSON'
{
  "cycleId": "20261220T090000Z-0001", "at": "2026-12-20T09:00:00.000Z", "dryRun": false, "outcome": "alarm",
  "movement": [], "counts": {}, "launched": [], "reaped": [], "escalations": [], "parked": [], "promoted": [],
  "assigned": [], "held": [], "streak": 0, "latched": null,
  "alarms": [
    { "code": "launch-trust", "detail": "./api is not a trusted workspace (D1.1)", "issue": 4 }
  ]
}
JSON

node - "$DEST/gh" "$HEAD2" "$SLEEPER" "$(scope_json D1.1 feat/d1-1-first)" "$(scope_json D1.2 feat/d1-2-second)" "$(scope_json D1.3 feat/d1-3-third)" "$(scope_json D1.4 feat/d1-4-fourth)" <<'JS'
const fs = require('fs');
const [dir, head2, sleeper, s1, s2, s3, s4] = process.argv.slice(2);
const body = (id, sc) => `**Part of** #1 · **Phase 1** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${sc}\n\`\`\`\n`;
const parked = ['agent-ready', 'cell:blocked', 'worker:a'];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program D1', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 4, title: 'D1.1 first thing', body: body('D1.1', s1), state: 'OPEN', labels: parked },
  { number: 5, title: 'D1.2 second thing', body: body('D1.2', s2), state: 'OPEN', labels: parked },
  { number: 6, title: 'D1.3 third thing', body: body('D1.3', s3), state: 'OPEN', labels: parked },
  ...(sleeper === 'sleeper' ? [{ number: 7, title: 'D1.4 fourth thing', body: body('D1.4', s4), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] }] : []),
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([
  { number: 50, title: '[READY]: D1.2', body: 'Closes #5', state: 'OPEN', headRefName: 'feat/d1-2-second', headRefOid: head2, isDraft: false, url: 'https://example.invalid/acme/api/pull/50', repo: 'acme/api' },
], null, 2));
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '#!/bin/sh\nexec node "%s/gh.js" "$@"\n' "$STUBS" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"
node -e "require('fs').writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))" "$DEST/claude.json" "$DEST/api"
