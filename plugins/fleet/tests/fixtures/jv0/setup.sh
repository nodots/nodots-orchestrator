#!/usr/bin/env bash
# The JV0 gate's fixture fleet (#556), set up at test time:
#   bash setup.sh <dest> <name> [cap]
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. The fleet is not latched and has run no cycle: its state holds what
# earlier cycles left, and the first `fleet cycle --apply` raises the alarms.
#
#   #11 J1.1  parked on a parsed ask (ask.md, J1.1-a, Class: lane-test). Its
#             BLOCKER.md is in the worktree's cell directory and on no commit
#             (untracked, #526). PR #201 is open on its branch.
#   #12 J1.2  parked on an ask whose options do not parse (ask-unparsed.md).
#   #13 J1.3  parked, refused `docker compose up` (session.refused); its
#             BLOCKER.md (refused.md, Class: allow-rule) carries an ask of its own.
#   #14 J1.4  waits on a retry of an escalation, with maxEscalations dispatches
#             behind it: every cycle raises escalation-cap for it.
#   #15 J1.5  queued, agent-ready, worker:a. The workspace is not trusted
#             (claude.json), so a cycle raises launch-trust for it: a queued
#             alarm whose catalog value is hold.
#   #16 J1.6  open without agent-ready: a held package.
#   #17 J1.7  only with the third argument "cap": queued like #15, for a test
#             that fills the WIP cap.
#
#   <dest>/<name>.config.json  repo acme/host, epic 1, target acme/api, worker a,
#                              workerTerminal "detached", bins.gh the wrapper below
#   <dest>/state/              state.json; no cycle record, no journal
#   <dest>/remote.git          acme/api's origin, a bare repo
#   <dest>/api                 the clone; <dest>/worktrees/api-j1-<n> the package worktrees
#   <dest>/gh/                 the gh stub's directory (tests/stubs/gh.js)
#   <dest>/bin/gh              tests/stubs/gh.js on <dest>/gh and <dest>/remote.git.
#                              While <dest>/gh/fail-pulls exists, the PR read
#                              (tracker.js pullsByHead, a GraphQL query) fails as a
#                              502 would: the cycle raises pulls-failed, a fleet
#                              alarm whose catalog value is ack.
#   <dest>/claude.json         the workspace trust file, trusting nothing; set
#                              CLAUDE_CONFIG_FILE to it
#
# Run fleet with GH_BIN unset: GH_BIN goes before bins.gh (src/config.js).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
STUBS="$(cd "$HERE/../../stubs" && pwd -P)"
DEST=${1:?usage: setup.sh <dest> <name> [cap]}
NAME=${2:?usage: setup.sh <dest> <name> [cap]}
CAP=${3:-}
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

# The lane as a launch writes it (src/launch.js prepareWorktree): the issue's
# block, two-space JSON and a newline. A committed copy that differs is re-cut
# by the next launch, in a commit of its own that moves the branch head.
scope_json() { # id branch
  node -e 'process.stdout.write(JSON.stringify({ feature: process.argv[1], branch: process.argv[2], allowedPaths: ["src/**"], forbiddenPaths: [], dependsOn: [], execution: { model: "default", pattern: "solo" } }, null, 2) + "\n")' "$1" "$2"
}

# park <id> <branch> <worktree name> <blocker file> <tracked|untracked>: the
# worktree on <branch>, its SCOPE.json committed and pushed, and BLOCKER.md in
# the cell directory: committed and pushed (tracked), or written by the worker
# and on no commit (untracked).
park() {
  local id=$1 branch=$2 wt="$DEST/worktrees/$3"
  git -C "$DEST/api" worktree add -q -b "$branch" "$wt"
  mkdir -p "$wt/.agentic/cells/$branch"
  scope_json "$id" "$branch" > "$wt/.agentic/cells/$branch/SCOPE.json"
  git -C "$wt" add -A
  git -C "$wt" commit -q -m "$id: scope"
  sed "s/@ID@/$id/g" "$HERE/$4" > "$wt/.agentic/cells/$branch/BLOCKER.md"
  if [ "$5" = tracked ]; then
    git -C "$wt" add -A
    git -C "$wt" commit -q -m "$id: blocker"
  fi
  git -C "$wt" push -q -u origin "$branch"
}
park J1.1 feat/j1-1-runner api-j1-1 ask.md untracked
park J1.2 feat/j1-2-importer api-j1-2 ask-unparsed.md tracked
park J1.3 feat/j1-3-services api-j1-3 refused.md tracked
HEAD1=$(git -C "$DEST/worktrees/api-j1-1" rev-parse HEAD)

mkdir -p "$DEST/state/logs" "$DEST/gh" "$DEST/bin"
chmod 700 "$DEST/state"

cat > "$DEST/bin/gh" <<SH
#!/bin/sh
if [ -e "$DEST/gh/fail-pulls" ]; then
  case "\$*" in *'pullRequests(headRefName'*) echo 'HTTP 502: Bad Gateway (fixture)' >&2; exit 1 ;; esac
fi
GH_STUB_DIR="$DEST/gh" GH_STUB_REMOTE="$DEST/remote.git" exec node "$STUBS/gh.js" "\$@"
SH
chmod 755 "$DEST/bin/gh"

cat > "$DEST/$NAME.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "./api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "workerTerminal": "detached",
  "bins": { "gh": "$DEST/bin/gh" },
  "wipCap": 4, "worktreesDir": "./worktrees", "stateDir": "./state",
  "maxEscalations": 2, "noMovementLimit": 99, "sessionTimeoutMinutes": 5
}
JSON

node - "$DEST" <<'JS'
const fs = require('fs');
const [dest] = process.argv.slice(2);
const session = (issue, id, branch, wt, extra = {}) => ({
  issue, id, worker: 'a', mode: 'local', target: 'acme/api', status: 'parked', outcome: 'parked', attempt: 1, tier: 'default',
  branch, worktree: `${dest}/worktrees/${wt}`, pid: null,
  logPath: `${dest}/state/logs/${issue}-1.log`, exitPath: `${dest}/state/logs/${issue}-1.exit`,
  startedAt: '2026-12-20T08:00:00.000Z', endedAt: '2026-12-20T09:00:00.000Z', ...extra,
});
const dispatch = n => ({ n, tier: 'default', reason: n === 1 ? null : 'silent', runId: null, ts: '2026-12-20T08:00:00.000Z' });
fs.writeFileSync(`${dest}/state/state.json`, JSON.stringify({
  version: 1,
  sessions: {
    11: session(11, 'J1.1', 'feat/j1-1-runner', 'api-j1-1'),
    12: session(12, 'J1.2', 'feat/j1-2-importer', 'api-j1-2'),
    13: session(13, 'J1.3', 'feat/j1-3-services', 'api-j1-3', {
      refused: [{ tool: 'Bash', command: 'docker compose up', rule: 'Bash(docker compose *)' }],
    }),
    // Two escalations behind it (maxEscalations 2), and the third asked for.
    14: session(14, 'J1.4', 'feat/j1-4-limiter', 'api-j1-4', {
      status: 'retry', outcome: 'escalate', attempt: 3,
      retry: { next: 'escalate', reason: 'silent', why: 'escalation-cap' },
      logPath: `${dest}/state/logs/14-3.log`, exitPath: `${dest}/state/logs/14-3.exit`,
    }),
  },
  dispatches: { 'J1.1': [dispatch(1)], 'J1.2': [dispatch(1)], 'J1.3': [dispatch(1)], 'J1.4': [dispatch(1), dispatch(2), dispatch(3)] },
  streak: 0,
  latched: null,
  lastCycleId: null,
  unposted: [],
}, null, 2));
JS

node - "$DEST/gh" "$HEAD1" "$CAP" <<'JS'
const fs = require('fs');
const [dir, head1, cap] = process.argv.slice(2);
const scope = (id, branch) => JSON.stringify({ feature: id, branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } });
const body = (id, branch) => `**Part of** #1 · **Phase 1** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${scope(id, branch)}\n\`\`\`\n`;
const parked = ['agent-ready', 'cell:blocked', 'worker:a'];
const queued = ['agent-ready', 'cell:queued', 'worker:a'];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program J1', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 11, title: 'J1.1 lane runner', body: body('J1.1', 'feat/j1-1-runner'), state: 'OPEN', labels: parked },
  { number: 12, title: 'J1.2 importer', body: body('J1.2', 'feat/j1-2-importer'), state: 'OPEN', labels: parked },
  { number: 13, title: 'J1.3 service check', body: body('J1.3', 'feat/j1-3-services'), state: 'OPEN', labels: parked },
  { number: 14, title: 'J1.4 rate limiter', body: body('J1.4', 'feat/j1-4-limiter'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:a'] },
  { number: 15, title: 'J1.5 metrics', body: body('J1.5', 'feat/j1-5-metrics'), state: 'OPEN', labels: queued },
  { number: 16, title: 'J1.6 audit log', body: body('J1.6', 'feat/j1-6-audit'), state: 'OPEN', labels: [] },
  ...(cap === 'cap' ? [{ number: 17, title: 'J1.7 exports', body: body('J1.7', 'feat/j1-7-exports'), state: 'OPEN', labels: queued }] : []),
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([
  { number: 201, title: '[READY]: J1.1', body: 'Closes #11', state: 'OPEN', headRefName: 'feat/j1-1-runner', headRefOid: head1, isDraft: false, url: 'https://example.invalid/acme/api/pull/201', repo: 'acme/api' },
], null, 2));
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '{"projects":{}}\n' > "$DEST/claude.json"
