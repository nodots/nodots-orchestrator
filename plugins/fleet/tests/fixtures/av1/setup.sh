#!/usr/bin/env bash
# The AV1 gate's fixture, set up at test time:  bash setup.sh <dest>
#                                               bash setup.sh --env <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. One local fleet, av1 (repo acme/av1, epic 1, target acme/v-api, a
# real clone and a bare origin), with one open item of each of the five kinds
# the Now view clears from the page, and nothing else that needs the operator:
#
#   latched  state.json carries the latch.
#   decide   #4 N3.4 parked on the N3.4-a ask (fixtures/blockers/feat-n3-4.md,
#            committed and pushed on its branch), PR #40 open.
#   ci-red   #13 V1.2, PR #120 ready with one check of three failed, session
#            closed, branch pushed, one dispatch. Its head has 60 workflow
#            runs, some failed (runs.json), so a rerun has to read them all.
#   merge    #12 V1.1, PR #110 ready, three checks passed, session closed.
#   stalled  #7 V2.1, cell:active with no session (a worktree on its pushed
#            branch, no PR: a launch that crashed after its push, which the
#            next cycle adopts), and no activity since 2026-12-01.
#
# The gh is the stub of tests/stubs/gh.js behind fixtures/ui/gh (one directory
# per repo); the claude is tests/stubs/claude.sh through bin/claude: every
# worker a cycle launches stays alive ($CLAUDE_STUB_SLEEP seconds) and opens
# nothing.
#
#   <dest>/av1/av1.config.json   the fleet's config
#   <dest>/av1/state/            state.json and cycles/
#   <dest>/gh-root/              the gh stub's directories (GH_STUB_ROOT)
#   <dest>/bin/gh, bin/claude    GH_BIN, CLAUDE_BIN
#   <dest>/claude.json           CLAUDE_CONFIG_FILE: the workspaces are trusted
#   <dest>/claude-log/           CLAUDE_STUB_LOG: one argv file per launch
#   <dest>/av1/remote.git        acme/v-api's origin; GH_STUB_REMOTE
#
# `setup.sh --env <dest>` prints the env of the server, one NAME=value per line.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
FIXTURES="$(cd "$HERE/.." && pwd -P)"
STUBS="$(cd "$FIXTURES/../stubs" && pwd -P)"
PLUGIN="$(cd "$FIXTURES/../../../agentic-work-packages" && pwd -P)"

if [ "${1:-}" = "--env" ]; then
  DEST="$(cd "${2:?usage: setup.sh --env <dest>}" && pwd -P)"
  printf 'GH_BIN=%s\n' "$DEST/bin/gh"
  printf 'GH_STUB_ROOT=%s\n' "$DEST/gh-root"
  printf 'GH_STUB_REMOTE=%s\n' "$DEST/av1/remote.git"
  printf 'FLEET_STUB_LOGIN=%s\n' coordinator
  printf 'CLAUDE_BIN=%s\n' "$DEST/bin/claude"
  printf 'CLAUDE_STUB_LOG=%s\n' "$DEST/claude-log"
  printf 'CLAUDE_STUB_TARGET=%s\n' acme/v-api
  printf 'CLAUDE_STUB_SLEEP=%s\n' 600
  printf 'CLAUDE_CONFIG_FILE=%s\n' "$DEST/claude.json"
  for m in N3_4 V1_2 V2_1; do printf 'CLAUDE_STUB_MODE_%s=%s\n' "$m" sleep; done
  exit 0
fi

DEST=${1:?usage: setup.sh <dest>}
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi
case "$DEST" in *'"'*|*'\'*) echo "setup.sh: $DEST holds a character JSON would read" >&2; exit 64 ;; esac

BLOCKER="$FIXTURES/blockers/feat-n3-4.md"
mkdir -p "$DEST/bin" "$DEST/gh-root" "$DEST/claude-log" "$DEST/av1/state/cycles" "$DEST/av1/state/logs" "$DEST/av1/worktrees"
chmod 700 "$DEST/av1/state"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$FIXTURES/ui/gh" > "$DEST/bin/gh"
printf '#!/bin/sh\nexec bash "%s" "$@"\n' "$STUBS/claude.sh" > "$DEST/bin/claude"
chmod 755 "$DEST/bin/gh" "$DEST/bin/claude"

# The target: a clone with an origin, the settings and standards manifest a
# launch reads, and one pushed branch for each package that has a worker's work.
T="$DEST/av1/v-api"
git init -q -b main "$T"
git -C "$T" config user.name fixture
git -C "$T" config user.email fixture@example.invalid
printf '# v-api\n' > "$T/README.md"
git -C "$T" add -A
git -C "$T" commit -q -m init
mkdir -p "$T/.claude"
printf '{"enabledPlugins": {"agentic-work-packages@example-market": true}}\n' > "$T/.claude/settings.json"
git -C "$T" add .claude/settings.json
git -C "$T" commit -q -m "fixture: project settings"
printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": []}\n' > "$T/.claude/standards.json"
git -C "$T" add .claude/standards.json
git -C "$T" commit -q -m "fixture: standards manifest"
git init -q --bare -b main "$DEST/av1/remote.git"
git -C "$T" remote add origin "$DEST/av1/remote.git"
git -C "$T" push -q -u origin main

N34=feat/n3-4-queues-admin-names
WT34="$DEST/av1/worktrees/v-api-n3-4"
git -C "$T" worktree add -q -b "$N34" "$WT34"
mkdir -p "$WT34/.agentic/cells/$N34"
cp "$BLOCKER" "$WT34/.agentic/cells/$N34/BLOCKER.md"
git -C "$WT34" add -A
git -C "$WT34" commit -q -m "N3.4: blocker"
git -C "$WT34" push -q -u origin "$N34"
HEAD34=$(git -C "$WT34" rev-parse HEAD)

WT12="$DEST/av1/worktrees/v-api-v1-2"
git -C "$T" worktree add -q -b feat/v1-2 "$WT12"
mkdir -p "$WT12/src"
printf 'work for V1.2\n' > "$WT12/src/v1-2.txt"
git -C "$WT12" add -A
git -C "$WT12" commit -q -m "V1.2: implement"
git -C "$WT12" push -q -u origin feat/v1-2
HEAD12=$(git -C "$WT12" rev-parse HEAD)

# V2.1 is a launch that crashed between its push and its record: a worktree on
# its branch, the branch pushed, no PR and no session. The next cycle adopts it.
WT21="$DEST/av1/worktrees/v-api-v2-1"
git -C "$T" worktree add -q -b feat/v2-1 "$WT21"
mkdir -p "$WT21/src"
printf 'work for V2.1\n' > "$WT21/src/v2-1.txt"
git -C "$WT21" add -A
git -C "$WT21" commit -q -m "V2.1: start"
git -C "$WT21" push -q -u origin feat/v2-1

# Both workspaces are trusted, so a launch is not refused as untrusted.
node -e '
  const fs = require("fs"); const [file, ...dirs] = process.argv.slice(1);
  fs.writeFileSync(file, JSON.stringify({ projects: Object.fromEntries(dirs.map(d => [d, { hasTrustDialogAccepted: true }])) }, null, 2));
' "$DEST/claude.json" "$T" "$DEST/av1/worktrees"

cat > "$DEST/av1/av1.config.json" <<JSON
{
  "repo": "acme/av1", "epic": 1,
  "targets": [{ "repo": "acme/v-api", "localPath": "./v-api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 10, "worktreesDir": "./worktrees", "stateDir": "./state", "maxEscalations": 2,
  "pluginRoot": "$PLUGIN", "noMovementLimit": 3, "sessionTimeoutMinutes": 5,
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON

node - "$DEST" "$N34" "$HEAD34" "$HEAD12" "$WT34" "$WT12" <<'JS'
const fs = require('fs');
const path = require('path');
const [dest, n34, head34, head12, wt34, wt12] = process.argv.slice(2);
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n'); };
const now = Date.now();
const HOUR = 3600 * 1000;
const iso = ms => new Date(ms).toISOString();
const T = 'acme/v-api';
const H = 'acme/av1';

const body = (id, br) => `**Part of** #1 · **Phase 1 · AV1 fixture** · **Repo:** \`${T}\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: id, branch: br, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })}\n\`\`\`\n`;
const rollup = (state, counts) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { checkRunCountsByState: Object.entries(counts).map(([s, count]) => ({ state: s, count })), statusContextCountsByState: [] } } } }] });
const pr = (number, id, br, oid, more = {}) => ({
  number, title: `[READY]: ${id}`, body: `Closes #${number}`, state: 'OPEN', headRefName: br, headRefOid: oid, isDraft: false,
  url: `https://example.invalid/${T}/pull/${number}`, repo: T, ...more,
});
const dir = repo => path.join(dest, 'gh-root', repo.replace('/', '__'));
const put = (repo, files) => { for (const [name, v] of Object.entries(files)) write(path.join(dir(repo), name), v); };

// PR #120's head has 60 workflow runs: the failed ones (four of every nine) are to be rerun.
const conclusions = ['success', 'failure', 'success', 'timed_out', 'success', 'cancelled', 'success', 'startup_failure', 'success'];
const runs = Array.from({ length: 60 }, (_, i) => ({ databaseId: 7000 + i, conclusion: conclusions[i % conclusions.length], name: `workflow number ${i} with a long enough name to fill the output` }));

put(H, {
  'issues.json': [
    { number: 1, title: 'Epic: AV1 fixture', body: '', state: 'OPEN', labels: ['epic'] },
    { number: 4, title: 'N3.4 queues and admin show names', body: body('N3.4', n34), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
    { number: 7, title: 'V2.1 audit log', body: body('V2.1', 'feat/v2-1'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:a'] },
    { number: 12, title: 'V1.1 green', body: body('V1.1', 'feat/v1-1'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
    { number: 13, title: 'V1.2 red', body: body('V1.2', 'feat/v1-2'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
  ],
  'comments.json': {}, 'labels.json': {}, 'writes.log': '',
  // V2.1 was last touched long ago: a worker that stopped and left no session.
  'activity.json': { 7: { nodes: [{ __typename: 'IssueComment', createdAt: '2026-12-01T09:00:00Z', author: { login: 'coordinator' } }] } },
  'ci.json': { workflows: [{ name: 'ci', state: 'active' }] },
});
put(T, {
  'issues.json': [],
  'prs.json': [
    pr(40, 'N3.4', n34, head34),
    pr(110, 'V1.1', 'feat/v1-1', '1'.repeat(40), { commits: rollup('SUCCESS', { SUCCESS: 3 }) }),
    pr(120, 'V1.2', 'feat/v1-2', head12, { commits: rollup('FAILURE', { SUCCESS: 2, FAILURE: 1 }) }),
  ],
  'comments.json': {}, 'labels.json': {}, 'writes.log': '',
  'runs.json': { [head12]: runs },
});

const session = (issue, id, br, worktree, status, outcome, startedAt, endedAt) => ({
  issue, id, worker: 'a', mode: 'local', status, outcome, attempt: 1, tier: 'default', branch: br, worktree, pid: null,
  sessionId: `00000000-0000-4000-8000-0000000000${String(issue).padStart(2, '0')}`, procStart: null,
  logPath: path.join(dest, 'av1', 'state', 'logs', `${issue}-1.log`), exitPath: path.join(dest, 'av1', 'state', 'logs', `${issue}-1.exit`), startedAt, endedAt,
});
const dispatch = (issue, at) => [{ n: 1, tier: 'default', reason: null, runId: `00000000-0000-4000-8000-0000000000${String(issue).padStart(2, '0')}`, ts: at }];
const at = ms => iso(now - ms);
write(path.join(dest, 'av1', 'state', 'state.json'), {
  version: 1,
  sessions: {
    4: session(4, 'N3.4', n34, wt34, 'parked', 'parked', at(9 * HOUR), at(8 * HOUR)),
    12: session(12, 'V1.1', 'feat/v1-1', path.join(dest, 'av1', 'worktrees', 'v-api-v1-1'), 'closed', 'pr', at(6 * HOUR), at(5 * HOUR)),
    13: session(13, 'V1.2', 'feat/v1-2', wt12, 'closed', 'pr', at(5 * HOUR), at(4 * HOUR)),
  },
  dispatches: { 'N3.4': dispatch(4, at(9 * HOUR)), 'V1.1': dispatch(12, at(6 * HOUR)), 'V1.2': dispatch(13, at(5 * HOUR)) },
  streak: 3, latched: { at: at(3 * HOUR), streak: 3, reason: '3 consecutive cycles without movement' }, lastCycleId: null, unposted: [],
});
JS
