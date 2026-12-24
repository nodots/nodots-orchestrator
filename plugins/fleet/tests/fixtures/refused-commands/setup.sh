#!/usr/bin/env bash
# The refused-commands fixture fleet (F0.9), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Three packages of epic #1, none launched yet:
#
#   #4 P1.1  agent-ready, cell:queued, worker:a   branch feat/p1-1-gh
#   #5 P1.2  agent-ready, cell:queued, worker:a   branch feat/p1-2-docker
#   #6 P1.3  no labels (held until the test adds agent-ready)   branch feat/p1-3-other
#
# The target acme/api allows Bash(gh pr list *) and drops the shipped allow
# list (permissions.defaults false), so that rule is the only one that can
# approve a refusal.
#
#   <dest>/fleet.config.json   repo acme/host, epic 1, target acme/api, worker a
#   <dest>/state/              empty
#   <dest>/remote.git          acme/api's origin, a bare repo; <dest>/api the clone
#   <dest>/gh/                 the gh stub's directory (tests/stubs/gh.js); set GH_STUB_DIR
#   <dest>/bin/gh              runs tests/stubs/gh.js; set GH_BIN to it
#   <dest>/bin/claude          runs claude-wrap.sh; set CLAUDE_BIN to it
#   <dest>/claude.json         the workspace trust file; set CLAUDE_CONFIG_FILE to it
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

mkdir -p "$DEST/state" "$DEST/gh" "$DEST/bin"
chmod 700 "$DEST/state"

cat > "$DEST/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "./api", "defaultBranch": "main",
                "permissions": { "defaults": false, "allow": ["Bash(gh pr list *)"] } }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "./worktrees", "stateDir": "./state",
  "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 5
}
JSON

scope_json() { # id branch
  printf '{"feature":"%s","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}' "$1" "$2"
}
node - "$DEST/gh" "$(scope_json P1.1 feat/p1-1-gh)" "$(scope_json P1.2 feat/p1-2-docker)" "$(scope_json P1.3 feat/p1-3-other)" <<'JS'
const fs = require('fs');
const [dir, s1, s2, s3] = process.argv.slice(2);
const body = (id, sc) => `**Part of** #1 · **Phase 1** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${sc}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program P1', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 4, title: 'P1.1 gh thing', body: body('P1.1', s1), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 5, title: 'P1.2 docker thing', body: body('P1.2', s2), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 6, title: 'P1.3 other thing', body: body('P1.3', s3), state: 'OPEN', labels: [] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '#!/bin/sh\nexec node "%s/gh.js" "$@"\n' "$STUBS" > "$DEST/bin/gh"
printf '#!/bin/sh\nexec bash "%s/claude-wrap.sh" "$@"\n' "$HERE" > "$DEST/bin/claude"
chmod 755 "$DEST/bin/gh" "$DEST/bin/claude"
node -e "require('fs').writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))" "$DEST/claude.json" "$DEST/api"
