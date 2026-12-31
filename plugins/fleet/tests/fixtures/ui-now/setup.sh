#!/usr/bin/env bash
# The Now fixture fleet (A0.5), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. The fleet has one item of each of four kinds of
# ui/src/attention.js, and nothing else that needs the operator:
#
#   the fleet  latched: state.json carries the latch `fleet cycle` leaves when
#              its stop condition fires.
#   #4 N3.4    parked: its worktree carries .agentic/cells/<branch>/BLOCKER.md
#              (fixtures/blockers/feat-n3-4.md, one ask, N3.4-a), committed on
#              the branch and pushed; PR #40 is open on the branch, its checks
#              not known.
#   #5 P2.2    PR #50 is open and ready, one of its three checks failed, and
#              its session is closed: a red PR.
#   #6 P2.3    PR #60 is open and ready on main, its three checks pass, and its
#              session is closed: a green PR.
#
#   <dest>/fleet.config.json   repo acme/host, epic 1, target acme/api, worker a
#   <dest>/state/              state.json (latched; session #4 parked), cycles/ (one record)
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

session() { # <issue> <id> <branch> <worktree> <status> <outcome> <startedAt> <endedAt>
  cat <<JSON
    "$1": { "issue": $1, "id": "$2", "worker": "a", "mode": "local", "status": "$5", "outcome": "$6",
           "attempt": 1, "tier": "default", "branch": "$3", "worktree": "$4", "pid": null,
           "logPath": "$DEST/state/logs/$1-1.log", "exitPath": "$DEST/state/logs/$1-1.exit",
           "startedAt": "$7", "endedAt": "$8" }
JSON
}

cat > "$DEST/state/state.json" <<JSON
{
  "version": 1,
  "sessions": {
$(session 4 N3.4 "$BRANCH" "$WT" parked parked 2026-12-17T08:00:00.000Z 2026-12-17T09:00:00.000Z),
$(session 5 P2.2 feat/p2-2 "$DEST/worktrees/api-p2-2" closed pr 2026-12-17T10:00:00.000Z 2026-12-17T11:00:00.000Z),
$(session 6 P2.3 feat/p2-3 "$DEST/worktrees/api-p2-3" closed pr 2026-12-17T12:00:00.000Z 2026-12-17T13:00:00.000Z)
  },
  "dispatches": {},
  "streak": 3,
  "latched": { "at": "2026-12-18T08:00:00.000Z", "streak": 3, "reason": "3 consecutive cycles without movement" },
  "lastCycleId": "20261218T080000Z-0001",
  "unposted": []
}
JSON

cat > "$DEST/state/cycles/20261218T080000Z-0001.json" <<'JSON'
{
  "cycleId": "20261218T080000Z-0001", "at": "2026-12-18T08:00:00.000Z", "dryRun": false, "outcome": "alarm",
  "movement": [], "counts": {}, "launched": [], "reaped": [], "escalations": [], "parked": [], "promoted": [],
  "assigned": [], "held": [], "streak": 3, "latched": null,
  "alarms": []
}
JSON

node - "$DEST/gh" "$BRANCH" "$HEAD" <<'JS'
const fs = require('fs');
const [dir, branch, head] = process.argv.slice(2);
const body = (id, br) => `**Part of** #1 · **Phase 2** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: id, branch: br, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })}\n\`\`\`\n`;
// The head commit's check rollup, in the shape the PRs-by-head query answers (src/tracker.js PR_FIELDS).
const rollup = (state, counts) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { checkRunCountsByState: Object.entries(counts).map(([s, count]) => ({ state: s, count })), statusContextCountsByState: [] } } } }] });
const pr = (number, id, br, oid, more = {}) => ({
  number, title: `[READY]: ${id}`, body: `Closes #${number / 10}`, state: 'OPEN', headRefName: br, headRefOid: oid, isDraft: false,
  url: `https://example.invalid/acme/api/pull/${number}`, repo: 'acme/api', ...more,
});
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program N3', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 4, title: 'N3.4 queues and admin show names', body: body('N3.4', branch), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
  { number: 5, title: 'P2.2 rate limiter', body: body('P2.2', 'feat/p2-2'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
  { number: 6, title: 'P2.3 audit log', body: body('P2.3', 'feat/p2-3'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([
  pr(40, 'N3.4', branch, head),
  pr(50, 'P2.2', 'feat/p2-2', '5'.repeat(40), { commits: rollup('FAILURE', { SUCCESS: 2, FAILURE: 1 }) }),
  pr(60, 'P2.3', 'feat/p2-3', '6'.repeat(40), { commits: rollup('SUCCESS', { SUCCESS: 3 }) }),
], null, 2));
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '#!/bin/sh\nexec node "%s/gh.js" "$@"\n' "$STUBS" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"
