#!/usr/bin/env bash
# The unblock fixture fleet (UW), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. The fleet has three blocked items, one of each source of
# `fleet unblock list`:
#
#   #4 N3.4  parked: its worktree carries .agentic/cells/<branch>/BLOCKER.md,
#            the real N3.4 blocker from nodots-tms (fixtures/blockers/feat-n3-4.md,
#            one ask, N3.4-a), committed on the branch and pushed; PR #40 is open
#            on the branch.
#   #5 P2.2  escalation-cap in the newest cycle record.
#   #6 P2.3  held: open, no agent-ready, depends on feat/n3-4-queues-admin-names.
#   #7 P2.4  queued with agent-ready: not blocked.
#
#   <dest>/fleet.config.json   repo acme/host, epic 1, target acme/api, worker a
#   <dest>/state/              state.json (session #4 parked), cycles/ (one record)
#   <dest>/remote.git          acme/api's origin, a bare repo
#   <dest>/api                 the clone; <dest>/worktrees/api-n3-4 the package worktree
#   <dest>/gh/                 the gh stub's directory (tests/stubs/gh.js); set GH_STUB_DIR
#   <dest>/bin/gh              runs tests/stubs/gh.js; set GH_BIN to it
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
STUBS="$(cd "$HERE/../../stubs" && pwd -P)"
BLOCKER="$(cd "$HERE/../blockers" && pwd -P)/feat-n3-4.md"
DEST=${1:?usage: setup.sh <dest>}
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi

BRANCH=feat/n3-4-queues-admin-names
git init -q --bare -b main "$DEST/remote.git"
git init -q -b main "$DEST/api"
git -C "$DEST/api" config user.name fixture
git -C "$DEST/api" config user.email fixture@example.invalid
printf '# api\n' > "$DEST/api/README.md"
git -C "$DEST/api" add -A
git -C "$DEST/api" commit -q -m init
git -C "$DEST/api" remote add origin "$DEST/remote.git"
git -C "$DEST/api" push -q -u origin main
mkdir -p "$DEST/worktrees"
WT="$DEST/worktrees/api-n3-4"
git -C "$DEST/api" worktree add -q -b "$BRANCH" "$WT"
mkdir -p "$WT/.agentic/cells/$BRANCH"
cp "$BLOCKER" "$WT/.agentic/cells/$BRANCH/BLOCKER.md"
git -C "$WT" add -A
git -C "$WT" commit -q -m "N3.4: blocker"
git -C "$WT" push -q -u origin "$BRANCH"
HEAD=$(git -C "$WT" rev-parse HEAD)

mkdir -p "$DEST/state/cycles" "$DEST/state/logs" "$DEST/gh" "$DEST/bin"
chmod 700 "$DEST/state"

cat > "$DEST/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "./api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "./worktrees", "stateDir": "./state", "maxEscalations": 2
}
JSON

cat > "$DEST/state/state.json" <<JSON
{
  "version": 1,
  "sessions": {
    "4": { "issue": 4, "id": "N3.4", "worker": "a", "mode": "local", "status": "parked", "outcome": "parked",
           "attempt": 1, "tier": "default", "branch": "$BRANCH", "worktree": "$WT", "pid": null,
           "logPath": "$DEST/state/logs/4-1.log", "exitPath": "$DEST/state/logs/4-1.exit",
           "startedAt": "2026-12-17T08:00:00.000Z", "endedAt": "2026-12-17T09:00:00.000Z" },
    "5": { "issue": 5, "id": "P2.2", "worker": "a", "mode": "local", "status": "closed", "outcome": "escalate",
           "attempt": 3, "tier": "strongest", "branch": "feat/p2-2", "worktree": "$DEST/worktrees/api-p2-2", "pid": null,
           "logPath": "$DEST/state/logs/5-3.log", "exitPath": "$DEST/state/logs/5-3.exit",
           "startedAt": "2026-12-16T08:00:00.000Z", "endedAt": "2026-12-16T10:00:00.000Z" }
  },
  "dispatches": {},
  "streak": 1,
  "latched": null,
  "lastCycleId": "20261218T080000Z-0001",
  "unposted": []
}
JSON

cat > "$DEST/state/cycles/20261218T080000Z-0001.json" <<'JSON'
{
  "cycleId": "20261218T080000Z-0001", "at": "2026-12-18T08:00:00.000Z", "dryRun": false, "outcome": "alarm",
  "movement": [], "counts": {}, "launched": [], "reaped": [], "escalations": [], "parked": [], "promoted": [],
  "assigned": [], "held": [], "streak": 1, "latched": null,
  "alarms": [
    { "code": "escalation-cap", "detail": "P2.2 has been re-dispatched 2 time(s); last: review-failed: tests red. Holding.", "issue": 5 },
    { "code": "wip-cap", "detail": "P2.4 waits for a slot", "issue": 7 }
  ]
}
JSON

node - "$DEST/gh" "$BRANCH" "$HEAD" <<'JS'
const fs = require('fs');
const [dir, branch, head] = process.argv.slice(2);
const body = (id, br, deps, pattern, extra = '') => `**Part of** #1 · **Phase 2** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n${extra}\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: id, branch: br, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: deps, execution: { model: 'default', pattern } })}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program N3', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 4, title: 'N3.4 queues and admin show names', body: body('N3.4', branch, [], 'solo'), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
  { number: 5, title: 'P2.2 rate limiter', body: body('P2.2', 'feat/p2-2', [], 'solo'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:a'] },
  { number: 6, title: 'P2.3 audit log', body: body('P2.3', 'feat/p2-3', [branch], 'solo', '\n**Depends on:** N3.4 (#4) merging first.\n'), state: 'OPEN', labels: ['cell:queued'] },
  { number: 7, title: 'P2.4 metrics', body: body('P2.4', 'feat/p2-4', [], 'solo'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([
  { number: 40, title: '[READY]: N3.4', body: 'Closes #4', state: 'OPEN', headRefName: branch, headRefOid: head, isDraft: false, url: 'https://example.invalid/acme/api/pull/40', repo: 'acme/api' },
], null, 2));
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '#!/bin/sh\nexec node "%s/gh.js" "$@"\n' "$STUBS" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"
