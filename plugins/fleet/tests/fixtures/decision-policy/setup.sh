#!/usr/bin/env bash
# The decision-policy fixture fleet (F0.7), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Two packages are parked, each on a BLOCKER.md with Class: lane-test
# and one ask whose recommended option is (b), committed on its branch and
# pushed. Neither has a PR, so a decision's plan is record then unpark, and the
# cycle that unparks a package dispatches it again.
#
#   #4 P1.1  parked, ask P1.1-a, branch feat/p1-1-first
#   #5 P1.2  parked, ask P1.2-a, branch feat/p1-2-second
#
#   <dest>/fleet.config.json   repo acme/host, epic 1, target acme/api, worker a
#   <dest>/state/              state.json (both sessions parked), cycles/ (empty)
#   <dest>/remote.git          acme/api's origin, a bare repo
#   <dest>/api                 the clone; <dest>/worktrees/api-p1-1, api-p1-2 the package worktrees
#   <dest>/gh/                 the gh stub's directory (tests/stubs/gh.js); set GH_STUB_DIR
#   <dest>/bin/gh              runs tests/stubs/gh.js through gh-wrap.sh; set GH_BIN to it
#   <dest>/claude.json         the workspace trust file; set CLAUDE_CONFIG_FILE to it
#
# gh-wrap.sh fails `issue comment` when the comment body contains the text in
# DP_FAIL_COMMENT (unset: never), so a test fails one record step.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
STUBS="$(cd "$HERE/../../stubs" && pwd -P)"
DEST=${1:?usage: setup.sh <dest>}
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

# park <id> <branch> <worktree name>: the worktree on <branch>, its SCOPE.json
# and BLOCKER.md in the cell directory, committed and pushed.
park() {
  local id=$1 branch=$2 wt="$DEST/worktrees/$3"
  git -C "$DEST/api" worktree add -q -b "$branch" "$wt"
  mkdir -p "$wt/.agentic/cells/$branch"
  scope_json "$id" "$branch" > "$wt/.agentic/cells/$branch/SCOPE.json"
  git -C "$wt" add -A
  git -C "$wt" commit -q -m "$id: scope"
  sed "s/@ID@/$id/g" "$HERE/blocker.md" > "$wt/.agentic/cells/$branch/BLOCKER.md"
  git -C "$wt" add -A
  git -C "$wt" commit -q -m "$id: blocker"
  git -C "$wt" push -q -u origin "$branch"
}
park P1.1 feat/p1-1-first api-p1-1
park P1.2 feat/p1-2-second api-p1-2

mkdir -p "$DEST/state/cycles" "$DEST/state/logs" "$DEST/gh" "$DEST/bin"
chmod 700 "$DEST/state"

cat > "$DEST/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "./api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "./worktrees", "stateDir": "./state",
  "maxEscalations": 2, "noMovementLimit": 3, "sessionTimeoutMinutes": 5
}
JSON

session() { # issue id branch worktree
  printf '"%s": { "issue": %s, "id": "%s", "worker": "a", "mode": "local", "status": "parked", "outcome": "parked", "attempt": 1, "tier": "default", "branch": "%s", "worktree": "%s", "pid": null, "logPath": "%s", "exitPath": "%s", "startedAt": "2026-12-20T08:00:00.000Z", "endedAt": "2026-12-20T09:00:00.000Z" }' \
    "$1" "$1" "$2" "$3" "$4" "$DEST/state/logs/$1-1.log" "$DEST/state/logs/$1-1.exit"
}
cat > "$DEST/state/state.json" <<JSON
{
  "version": 1,
  "sessions": {
    $(session 4 P1.1 feat/p1-1-first "$DEST/worktrees/api-p1-1"),
    $(session 5 P1.2 feat/p1-2-second "$DEST/worktrees/api-p1-2")
  },
  "dispatches": {
    "P1.1": [{ "n": 1, "tier": "default", "reason": null, "runId": null, "ts": "2026-12-20T08:00:00.000Z" }],
    "P1.2": [{ "n": 1, "tier": "default", "reason": null, "runId": null, "ts": "2026-12-20T08:00:00.000Z" }]
  },
  "streak": 0,
  "latched": null,
  "lastCycleId": null,
  "unposted": []
}
JSON

node - "$DEST/gh" "$(scope_json P1.1 feat/p1-1-first)" "$(scope_json P1.2 feat/p1-2-second)" <<'JS'
const fs = require('fs');
const [dir, s1, s2] = process.argv.slice(2);
const body = (id, sc) => `**Part of** #1 · **Phase 1** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${sc}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program P1', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 4, title: 'P1.1 first thing', body: body('P1.1', s1), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
  { number: 5, title: 'P1.2 second thing', body: body('P1.2', s2), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '#!/bin/sh\nexec bash "%s/gh-wrap.sh" "%s/gh.js" "$@"\n' "$HERE" "$STUBS" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"
node -e "require('fs').writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))" "$DEST/claude.json" "$DEST/api"
