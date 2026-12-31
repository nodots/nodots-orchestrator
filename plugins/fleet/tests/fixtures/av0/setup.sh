#!/usr/bin/env bash
# The AV0 gate's fixture, set up at test time:  bash setup.sh <dest> [<live pid>]
#                                               bash setup.sh --env <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Five fleets, one server (ui/e2e/gate-av0.spec.js starts it):
#
#   alpha   (local, acme/alpha epic 1, target acme/a-api)
#     latched (state.json carries the latch); #4 N3.4 parked on the N3.4-a ask
#     (fixtures/blockers/feat-n3-4.md, PR #40 open); #7 A2.1 has a live session
#     (the pid given, default this script's parent).
#   bravo   (local, acme/bravo epic 10, target acme/b-api)
#     #11 B1.0 merged (PR #100); #12 B1.1 a green [READY] PR #110, session
#     closed; #13 B1.2 a red one, PR #120, session closed; #14 B1.3 held (open,
#     no agent-ready) on B1.0, which is merged; #15 B1.4 held on B1.2, which is
#     not; #16 B1.5 closed its session with a BLOCKER.md that has no Kind
#     (fixtures/av0/unreadable-blocker.md).
#   calm    (local, acme/calm epic 1, target acme/c-api)
#     one merged package and one queued: nothing needs the operator.
#   broken  (local, acme/broken epic 1): no gh stub directory, so every
#     tracker read of the fleet fails.
#   drop-lab (a drop fleet, <dest>/drop/snapshot.json, host lab-box)
#     one open stale-pr alarm on its package #12.
#
#   <dest>/<fleet>/<fleet>.config.json   the config of each local fleet
#   <dest>/<fleet>/state/                its state.json and cycles/
#   <dest>/gh-root/                      the gh stub's directories, one per repo
#                                        (tests/fixtures/ui/gh); GH_STUB_ROOT
#   <dest>/bin/gh                        runs fixtures/ui/gh; GH_BIN
#   <dest>/alpha/remote.git              acme/a-api's origin; GH_STUB_REMOTE
#   <dest>/drop/                         the drop directory, snapshot.json alone
#
# `setup.sh --env <dest>` prints the server's env, one NAME=value per line.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
FIXTURES="$(cd "$HERE/.." && pwd -P)"

if [ "${1:-}" = "--env" ]; then
  DEST="$(cd "${2:?usage: setup.sh --env <dest>}" && pwd -P)"
  printf 'GH_BIN=%s\n' "$DEST/bin/gh"
  printf 'GH_STUB_ROOT=%s\n' "$DEST/gh-root"
  printf 'GH_STUB_REMOTE=%s\n' "$DEST/alpha/remote.git"
  printf 'FLEET_STUB_LOGIN=%s\n' coordinator
  exit 0
fi

DEST=${1:?usage: setup.sh <dest> [<live pid>]}
LIVE_PID=${2:-$PPID}
case "$LIVE_PID" in ''|*[!0-9]*) echo "setup.sh: live pid must be a number, got [$LIVE_PID]" >&2; exit 64 ;; esac
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi
case "$DEST" in *'"'*|*'\'*) echo "setup.sh: $DEST holds a character JSON would read" >&2; exit 64 ;; esac

BLOCKER="$FIXTURES/blockers/feat-n3-4.md"
UNREADABLE="$HERE/unreadable-blocker.md"

mkdir -p "$DEST/bin" "$DEST/gh-root"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$FIXTURES/ui/gh" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"

# A target: a git repo with a commit, and an origin when asked.
target() { # <dir> [bare]
  git init -q -b main "$1"
  git -C "$1" config user.name fixture
  git -C "$1" config user.email fixture@example.invalid
  printf '# target\n' > "$1/README.md"
  git -C "$1" add -A
  git -C "$1" commit -q -m init
  if [ -n "${2:-}" ]; then
    git init -q --bare -b main "$2"
    git -C "$1" remote add origin "$2"
    git -C "$1" push -q -u origin main
  fi
}

for f in alpha bravo calm broken; do
  mkdir -p "$DEST/$f/state/cycles" "$DEST/$f/state/logs" "$DEST/$f/worktrees"
  chmod 700 "$DEST/$f/state"
done

# --- alpha: the parked ask, in its worktree on its branch -----------------------
BRANCH=feat/n3-4-queues-admin-names
target "$DEST/alpha/a-api" "$DEST/alpha/remote.git"
WT="$DEST/alpha/worktrees/a-api-n3-4"
git -C "$DEST/alpha/a-api" worktree add -q -b "$BRANCH" "$WT"
mkdir -p "$WT/.agentic/cells/$BRANCH"
cp "$BLOCKER" "$WT/.agentic/cells/$BRANCH/BLOCKER.md"
git -C "$WT" add -A
git -C "$WT" commit -q -m "N3.4: blocker"
git -C "$WT" push -q -u origin "$BRANCH"
ALPHA_HEAD=$(git -C "$WT" rev-parse HEAD)

# --- bravo: the target, and the worktree whose BLOCKER.md has no Kind ----------
target "$DEST/bravo/b-api"
UW="$DEST/bravo/worktrees/b-api-b1-5"
mkdir -p "$UW"
cp "$UNREADABLE" "$UW/BLOCKER.md"

target "$DEST/calm/c-api"
target "$DEST/broken/d-api"

for f in alpha bravo calm broken; do
  repo=$f
  case $f in alpha) epic=1; tgt=a-api ;; bravo) epic=10; tgt=b-api ;; calm) epic=1; tgt=c-api ;; broken) epic=1; tgt=d-api ;; esac
  cat > "$DEST/$f/$f.config.json" <<JSON
{
  "repo": "acme/$repo", "epic": $epic,
  "targets": [{ "repo": "acme/$tgt", "localPath": "./$tgt", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "./worktrees", "stateDir": "./state", "maxEscalations": 2
}
JSON
done

node - "$DEST" "$BRANCH" "$ALPHA_HEAD" "$LIVE_PID" "$UW" "$WT" "$FIXTURES" <<'JS'
const fs = require('fs');
const path = require('path');
const [dest, branch, alphaHead, livePid, unreadableWt, alphaWt, fixtures] = process.argv.slice(2);
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n'); };
const iso = ms => new Date(ms).toISOString();
const now = Date.now();
const HOUR = 3600 * 1000;
const stamp = ms => iso(ms).replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

// A package issue: its epic, its repo, and the SCOPE.json the cycle reads.
const body = (epic, repo, id, br, dependsOn = []) => `**Part of** #${epic} · **Phase 1 · AV0 fixture** · **Repo:** \`${repo}\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: id, branch: br, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn, execution: { model: 'default', pattern: 'solo' } })}\n\`\`\`\n`;
// The head commit's check rollup in the shape of the PRs-by-head query.
const rollup = (state, counts) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { checkRunCountsByState: Object.entries(counts).map(([s, count]) => ({ state: s, count })), statusContextCountsByState: [] } } } }] });
const pr = (repo, number, id, br, oid, more = {}) => ({
  number, title: `[READY]: ${id}`, body: `Closes #${number}`, state: 'OPEN', headRefName: br, headRefOid: oid, isDraft: false,
  url: `https://example.invalid/${repo}/pull/${number}`, repo, ...more,
});
const ghDir = repo => path.join(dest, 'gh-root', repo.replace('/', '__'));
const gh = (repo, issues, prs) => {
  const dir = ghDir(repo);
  write(path.join(dir, 'issues.json'), issues);
  write(path.join(dir, 'prs.json'), prs);
  write(path.join(dir, 'comments.json'), {});
  write(path.join(dir, 'labels.json'), {});
  write(path.join(dir, 'writes.log'), '');
  write(path.join(dir, 'ci.json'), { workflows: [{ name: 'ci', state: 'active' }] });
};
const epic = (n, repo) => ({ number: n, title: `Epic: ${repo}`, body: '', state: 'OPEN', labels: ['epic'] });
const session = (issue, id, br, worktree, status, outcome, startedAt, endedAt, extra = {}) => ({
  issue, id, worker: 'a', mode: 'local', status, outcome, attempt: 1, tier: 'default', branch: br, worktree, pid: null,
  logPath: '', exitPath: '', startedAt, endedAt, ...extra,
});
const state = (fleet, sessions, extra = {}) => write(path.join(dest, fleet, 'state', 'state.json'), {
  version: 1, sessions, dispatches: {}, streak: 0, latched: null, lastCycleId: null, unposted: [], ...extra,
});
const cycle = (fleet, at, extra = {}) => {
  const cycleId = `${stamp(at)}-0001`;
  write(path.join(dest, fleet, 'state', 'cycles', `${cycleId}.json`), {
    cycleId, at: iso(at), dryRun: false, outcome: 'ok', movement: [], counts: {}, launched: [], reaped: [], escalations: [], parked: [],
    promoted: [], assigned: [], held: [], streak: 0, latched: null, alarms: [], ...extra,
  });
  return cycleId;
};

// alpha: latched, a parked ask (N3.4 #4, PR #40), a live session (A2.1 #7).
gh('acme/alpha', [
  epic(1, 'alpha'),
  { number: 4, title: 'N3.4 queues and admin show names', body: body(1, 'acme/a-api', 'N3.4', branch), state: 'OPEN', labels: ['agent-ready', 'cell:blocked', 'worker:a'] },
  { number: 7, title: 'A2.1 audit log', body: body(1, 'acme/a-api', 'A2.1', 'feat/a2-1'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:a'] },
], []);
gh('acme/a-api', [], [pr('acme/a-api', 40, 'N3.4', branch, alphaHead)]);
const latchAt = iso(now - 3 * HOUR);
state('alpha', {
  4: session(4, 'N3.4', branch, alphaWt, 'parked', 'parked', iso(now - 9 * HOUR), iso(now - 8 * HOUR)),
  7: session(7, 'A2.1', 'feat/a2-1', path.join(dest, 'alpha', 'worktrees', 'a-api-a2-1'), 'running', null, iso(now - 25 * 60 * 1000), null, { pid: Number(livePid) }),
}, { streak: 3, latched: { at: latchAt, streak: 3, reason: '3 consecutive cycles without movement' } });
cycle('alpha', now - 3 * HOUR, { outcome: 'alarm', streak: 3 });

// bravo: see the header.
const B = 'acme/bravo';
const T = 'acme/b-api';
gh(B, [
  epic(10, 'bravo'),
  { number: 11, title: 'B1.0 base', body: body(10, T, 'B1.0', 'feat/b1-0'), state: 'CLOSED', labels: ['agent-ready', 'cell:merged', 'worker:a'] },
  { number: 12, title: 'B1.1 green', body: body(10, T, 'B1.1', 'feat/b1-1'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
  { number: 13, title: 'B1.2 red', body: body(10, T, 'B1.2', 'feat/b1-2'), state: 'OPEN', labels: ['agent-ready', 'cell:awaiting-review', 'worker:a'] },
  { number: 14, title: 'B1.3 held on a merged package', body: body(10, T, 'B1.3', 'feat/b1-3', ['feat/b1-0']), state: 'OPEN', labels: ['worker:a'] },
  { number: 15, title: 'B1.4 held on an unmerged package', body: body(10, T, 'B1.4', 'feat/b1-4', ['feat/b1-2']), state: 'OPEN', labels: ['worker:a'] },
  { number: 16, title: 'B1.5 stopped with no Kind', body: body(10, T, 'B1.5', 'feat/b1-5'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'worker:a'] },
], []);
gh(T, [], [
  pr(T, 100, 'B1.0', 'feat/b1-0', 'a'.repeat(40), { state: 'MERGED' }),
  pr(T, 110, 'B1.1', 'feat/b1-1', '1'.repeat(40), { commits: rollup('SUCCESS', { SUCCESS: 3 }) }),
  pr(T, 120, 'B1.2', 'feat/b1-2', '2'.repeat(40), { commits: rollup('FAILURE', { SUCCESS: 2, FAILURE: 1 }) }),
]);
const bw = n => path.join(dest, 'bravo', 'worktrees', n);
state('bravo', {
  12: session(12, 'B1.1', 'feat/b1-1', bw('b-api-b1-1'), 'closed', 'pr', iso(now - 6 * HOUR), iso(now - 5 * HOUR)),
  13: session(13, 'B1.2', 'feat/b1-2', bw('b-api-b1-2'), 'closed', 'pr', iso(now - 5 * HOUR), iso(now - 4 * HOUR)),
  16: session(16, 'B1.5', 'feat/b1-5', unreadableWt, 'closed', 'escalate', iso(now - 2 * HOUR), iso(now - 1 * HOUR)),
});
cycle('bravo', now - 1 * HOUR, { outcome: 'movement', movement: [{ issue: 11, package: 'B1.0', artifact: { type: 'merged', ref: 'c'.repeat(40), detail: 'PR #100' } }] });

// calm: nothing is open that needs anyone.
gh('acme/calm', [
  epic(1, 'calm'),
  { number: 2, title: 'C1.1 done', body: body(1, 'acme/c-api', 'C1.1', 'feat/c1-1'), state: 'CLOSED', labels: ['agent-ready', 'cell:merged', 'worker:a'] },
  { number: 3, title: 'C1.2 next', body: body(1, 'acme/c-api', 'C1.2', 'feat/c1-2', ['feat/c1-1']), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], []);
gh('acme/c-api', [], [pr('acme/c-api', 20, 'C1.1', 'feat/c1-1', 'd'.repeat(40), { state: 'MERGED' })]);
state('calm', {});
cycle('calm', now - 2 * HOUR);

// broken: no gh stub directory for acme/broken, so its tracker read fails.
state('broken', {});

// The drop fleet: the valid snapshot of fixtures/ui-drop, made current, with
// its one open alarm (stale-pr on #12) and its newest cycle's time.
const snap = JSON.parse(fs.readFileSync(path.join(fixtures, 'ui-drop', 'valid', 'snapshot.json'), 'utf8'));
snap.at = iso(now - 5 * 60 * 1000);
snap.packages.fetchedAt = iso(now - 6 * 60 * 1000);
snap.cycles[0].startedAt = iso(now - 30 * 60 * 1000);
snap.cycles[1].startedAt = iso(now - 90 * 60 * 1000);
write(path.join(dest, 'drop', 'snapshot.json'), snap);
JS
