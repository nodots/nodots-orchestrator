#!/usr/bin/env bash
# The queued-alarms fixture fleet (J0.6), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Two packages are queued and launchable, and the two newest cycle
# records hold the same alarms: one of each catalog `recommended` value
# (src/alarm-catalog.js), with and without an issue, and the codes that are
# never the operator's to answer.
#
#   #4 Q1.1  queued, agent-ready, worker:a
#   #5 Q1.2  queued, agent-ready, worker:a
#
#   recommended   with an issue                 without one
#   hold          launch-trust #4 and #5        unlaunchable
#   ack           worker-vanished #9            sync-failed, pulls-failed (twice)
#   null          escalation-cap #5             latched
#   no entry      future-code #4
#   not queued    wip-cap #4                    locked, no-movement, notice-failed
#
# #9 is no package of the epic: only its issue number is known.
#
#   <dest>/fleet.config.json   repo acme/host, epic 1, target acme/api, worker a
#   <dest>/state/              state.json (no session), cycles/ (two records)
#   <dest>/remote.git          acme/api's origin, a bare repo
#   <dest>/api                 the clone, with a settings file and a standards manifest
#   <dest>/gh/                 the gh stub's directory (tests/stubs/gh.js); set GH_STUB_DIR
#   <dest>/bin/gh              runs tests/stubs/gh.js; set GH_BIN to it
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

mkdir -p "$DEST/worktrees" "$DEST/state/cycles" "$DEST/state/logs" "$DEST/gh" "$DEST/bin"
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

cat > "$DEST/state/state.json" <<JSON
{
  "version": 1,
  "sessions": {},
  "dispatches": {},
  "streak": 1,
  "latched": null,
  "lastCycleId": "20260105T090000Z-0002",
  "unposted": []
}
JSON

# record <cycle id> <at>: one cycle record holding the fixture's alarms.
record() {
  cat > "$DEST/state/cycles/$1.json" <<JSON
{
  "cycleId": "$1", "at": "$2", "dryRun": false, "outcome": "alarm",
  "movement": [], "counts": {}, "launched": [], "reaped": [], "escalations": [], "parked": [], "promoted": [],
  "assigned": [], "held": [], "streak": 1, "latched": null,
  "alarms": [
    { "code": "launch-trust", "detail": "./api is not a trusted workspace (Q1.1)", "issue": 4 },
    { "code": "launch-trust", "detail": "./api is not a trusted workspace (Q1.2)", "issue": 5 },
    { "code": "unlaunchable", "detail": "a package has no SCOPE.json block" },
    { "code": "worker-vanished", "detail": "X9 process is gone with no exit file; relaunching at attempt 2", "issue": 9 },
    { "code": "sync-failed", "detail": "sync-cells.sh exited 1: gh: HTTP 502" },
    { "code": "pulls-failed", "detail": "acme/api: HTTP 502" },
    { "code": "pulls-failed", "detail": "acme/web: HTTP 503" },
    { "code": "escalation-cap", "detail": "Q1.2 has been re-dispatched 2 time(s); last: timeout. Holding.", "issue": 5 },
    { "code": "latched", "detail": "stop condition fired after 3 cycles without movement" },
    { "code": "future-code", "detail": "a code this fleet has no catalog entry for", "issue": 4 },
    { "code": "wip-cap", "detail": "Q1.1 waits: 4 live session(s) already fill the cap", "issue": 4 },
    { "code": "locked", "detail": "cycle 1@host still holds the lock" },
    { "code": "no-movement", "detail": "2 package(s) were dispatchable and none launched" },
    { "code": "notice-failed", "detail": "alarm on ntfy: HTTP 503" }
  ]
}
JSON
}
record 20260105T080000Z-0001 2026-01-05T08:00:00.000Z
record 20260105T090000Z-0002 2026-01-05T09:00:00.000Z

node - "$DEST/gh" <<'JS'
const fs = require('fs');
const [dir] = process.argv.slice(2);
const body = (id, br) => `**Part of** #1 · **Phase 1** · **Repo:** \`acme/api\`\n\n## Goal\n${id}\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: id, branch: br, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program Q1', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 4, title: 'Q1.1 first thing', body: body('Q1.1', 'feat/q1-1-first'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 5, title: 'Q1.2 second thing', body: body('Q1.2', 'feat/q1-2-second'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/comments.json`, '{}');
fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '#!/bin/sh\nexec node "%s/gh.js" "$@"\n' "$STUBS" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"
node -e "require('fs').writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))" "$DEST/claude.json" "$DEST/api"
