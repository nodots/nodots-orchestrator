#!/usr/bin/env bash
# The GV0 gate's two-fleet fixture, set up at test time:  bash setup.sh <dest> [<live pid>]
#
# Runs fixtures/ui/setup.sh into <dest> (fleet "fleet": repo acme/host, epic 1),
# then adds, all under <dest>, an empty or absent directory outside the repo:
#
#   fleet/ (the ui fixture's copy)   30 more packages with no cell: label,
#                                    P2.1 to P2.30 (#101 to #130), so Backlog
#                                    holds 30 cards; the ui fixture in the tree
#                                    is not changed
#   ops/ops.config.json              fleet "ops": repo acme/ops, epic 7, color
#                                    purple (fleet's own is the default,
#                                    teal), target acme/tools at ops/tools, worker
#                                    c (local), isolateWorkers false
#   ops/state/                       state.json, and one cycle record whose
#                                    alarm is launch-trust on O1.1 (#71)
#   ops/remote.git, ops/tools        acme/tools: a bare remote and its clone on
#                                    main, with a commit identity and a
#                                    .claude/standards.json, so a cycle on ops
#                                    launches O1.1 once its clone is trusted
#   gh-root/acme__ops                ops's epic #7 and packages: O1.1 #71
#                                    (cell:queued, worker:c), O1.2 #72
#                                    (cell:blocked) and O1.3 #73 (cell:paused,
#                                    a label no column holds: a fault)
#   gh-root/acme__tools              acme/tools's CI state for the launch check
#   claude.json                      {}: the CLAUDE_CONFIG_FILE the server reads
#                                    and writes trust in, so no target is
#                                    trusted and the real ~/.claude.json is
#                                    never read or written
#   user.json                        {}: FLEET_USER_CONFIG, so no user default
#                                    (a notifier, a terminal) reaches a cycle
#   bin/claude, claude-log/          CLAUDE_BIN, the fleet tests' claude stub
#                                    (tests/stubs/claude.sh); CLAUDE_STUB_LOG
#
# One gh serves both fleets: <dest>/bin/gh with GH_STUB_ROOT=<dest>/gh-root, as
# for the ui fixture, and GH_STUB_REMOTE=<dest>/ops/remote.git. The server's
# env for this fixture is printed by `setup.sh --env <dest>` after a setup, one
# NAME=value per line.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
FIXTURES="$(cd "$HERE/.." && pwd -P)"
TESTS="$(cd "$FIXTURES/.." && pwd -P)"

if [ "${1:-}" = "--env" ]; then
  DEST="$(cd "${2:?usage: setup.sh --env <dest>}" && pwd -P)"
  printf 'GH_BIN=%s\n' "$DEST/bin/gh"
  printf 'GH_STUB_ROOT=%s\n' "$DEST/gh-root"
  printf 'GH_STUB_REMOTE=%s\n' "$DEST/ops/remote.git"
  printf 'CLAUDE_BIN=%s\n' "$DEST/bin/claude"
  printf 'CLAUDE_STUB_LOG=%s\n' "$DEST/claude-log"
  printf 'CLAUDE_CONFIG_FILE=%s\n' "$DEST/claude.json"
  printf 'FLEET_USER_CONFIG=%s\n' "$DEST/user.json"
  exit 0
fi

DEST=${1:?usage: setup.sh <dest> [<live pid>]}
LIVE_PID=${2:-$PPID}
bash "$FIXTURES/ui/setup.sh" "$DEST" "$LIVE_PID"
DEST="$(cd "$DEST" && pwd -P)"
OPS="$DEST/ops"
case "$OPS" in *'"'*|*'\'*) echo "setup.sh: $OPS holds a character JSON would read" >&2; exit 64 ;; esac

# --- the server's files: trust, user defaults, the claude stub ---------------
printf '{}\n' > "$DEST/claude.json"
chmod 600 "$DEST/claude.json"
printf '{}\n' > "$DEST/user.json"
mkdir -p "$DEST/claude-log"
printf '#!/bin/sh\nexec bash "%s" "$@"\n' "$TESTS/stubs/claude.sh" > "$DEST/bin/claude"
chmod 755 "$DEST/bin/claude"

# --- acme/tools: a bare remote and the clone ops launches in ------------------
git init -q --bare -b main "$OPS/remote.git"
git clone -q "$OPS/remote.git" "$OPS/tools" 2>/dev/null
git -C "$OPS/tools" checkout -q -B main
git -C "$OPS/tools" config user.name fixture
git -C "$OPS/tools" config user.email fixture@example.invalid
printf '# tools\n' > "$OPS/tools/README.md"
mkdir -p "$OPS/tools/.claude"
printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": []}\n' > "$OPS/tools/.claude/standards.json"
git -C "$OPS/tools" add -A
git -C "$OPS/tools" commit -q -m "fixture: acme/tools"
git -C "$OPS/tools" push -q -u origin main 2>/dev/null

# --- ops: config, state, and the tracker -------------------------------------
mkdir -p "$OPS/state/cycles" "$OPS/state/logs"
chmod 700 "$OPS/state"
cat > "$OPS/ops.config.json" <<'JSON'
{
  "repo": "acme/ops",
  "epic": 7,
  "color": "purple",
  "targets": [
    { "repo": "acme/tools", "localPath": "./tools", "defaultBranch": "main" }
  ],
  "workers": { "c": { "mode": "local" } },
  "isolateWorkers": false,
  "worktreesDir": "./worktrees",
  "stateDir": "./state"
}
JSON

node - "$DEST" "$OPS" <<'JS'
const fs = require('fs');
const path = require('path');
const [dest, ops] = process.argv.slice(2);
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

const scope = (part, repo, branch) => [
  `**Part of** #${part} · **Phase 1 · fixture** · **Repo:** \`${repo}\``,
  '',
  '## Goal',
  'A fixture package.',
  '',
  '### SCOPE.json',
  '```json',
  JSON.stringify({ feature: branch.replace(/^feat\//, ''), branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } }),
  '```',
  '',
].join('\n');

// Fleet "fleet": P2.1 to P2.30, open, with no cell: label, so they are in Backlog.
const hostIssues = path.join(dest, 'gh-root', 'acme__host', 'issues.json');
const host = JSON.parse(fs.readFileSync(hostIssues, 'utf8'));
for (let n = 1; n <= 30; n += 1) {
  host.push({ number: 100 + n, title: `P2.${n} Backlog item ${n}`, body: scope(1, 'acme/api', `feat/p2-${n}`), state: 'OPEN', labels: [] });
}
write(hostIssues, host);

// Fleet "ops": epic 7 and its three packages, each in Blocked for its own reason.
const opsDir = path.join(dest, 'gh-root', 'acme__ops');
fs.mkdirSync(opsDir);
write(path.join(opsDir, 'issues.json'), [
  { number: 7, title: 'Fixture epic: the ops fleet', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 71, title: 'O1.1 Deploy tooling', body: scope(7, 'acme/tools', 'feat/o1-1'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:c'] },
  { number: 72, title: 'O1.2 Runbook', body: scope(7, 'acme/tools', 'feat/o1-2'), state: 'OPEN', labels: ['agent-ready', 'cell:blocked'] },
  { number: 73, title: 'O1.3 Paging', body: scope(7, 'acme/tools', 'feat/o1-3'), state: 'OPEN', labels: ['agent-ready', 'cell:paused'] },
]);
write(path.join(opsDir, 'activity.json'), {
  71: { nodes: [{ __typename: 'LabeledEvent', createdAt: '2026-11-28T09:00:00Z', label: { name: 'cell:queued' } }] },
  72: { nodes: [{ __typename: 'IssueComment', createdAt: '2026-11-27T10:00:00Z', author: { login: 'lee' } }] },
  73: { nodes: [{ __typename: 'LabeledEvent', createdAt: '2026-11-26T11:00:00Z', label: { name: 'cell:paused' } }] },
});
write(path.join(opsDir, 'prs.json'), []);
write(path.join(opsDir, 'comments.json'), {});

const toolsDir = path.join(dest, 'gh-root', 'acme__tools');
fs.mkdirSync(toolsDir);
write(path.join(toolsDir, 'issues.json'), []);
write(path.join(toolsDir, 'prs.json'), []);
write(path.join(toolsDir, 'comments.json'), {});
// No runs listed: the stub answers one run made now, inside ciMaxAgeDays.
write(path.join(toolsDir, 'ci.json'), { workflows: [{ name: 'ci', state: 'active' }] });

// ops's state: one cycle, which refused O1.1 for trust.
const tools = path.join(ops, 'tools');
const cycleId = '20261129T080000Z-0001';
write(path.join(ops, 'state', 'cycles', `${cycleId}.json`), {
  cycleId, at: '2026-11-29T08:00:00.000Z', dryRun: false, outcome: 'alarm', movement: [],
  counts: { open: 3, queued: 1, active: 0, awaitingReview: 0, blocked: 1, merged: 0, live: 0, wipCap: 4, wipFree: 4 },
  alarms: [{ code: 'launch-trust', detail: `${tools} is not a trusted workspace, so the worker's permissions.allow rules would be ignored under -p and it could not commit, push or open a PR`, issue: 71 }],
  launched: [], reaped: [], escalations: [], parked: [], promoted: [], assigned: [], held: [], streak: 0, latched: null,
});
write(path.join(ops, 'state', 'state.json'), { version: 1, sessions: {}, dispatches: {}, streak: 0, latched: null, lastCycleId: cycleId, unposted: [] });
JS
