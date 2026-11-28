#!/usr/bin/env bash
# fleet claim <issue> <worker> (X1.3): an external worker's operator starts a
# session on the package fleet assigned it. A claim takes launch's own path
# (preflight, worktree, "<ID>: scope" commit, plain push, prompt, worker env),
# and refuses, changing nothing, when the worker is not external, the issue is
# not open / agent-ready / labeled worker:<worker>, a coordinator did not apply
# those labels, the lane is invalid, the branch or worktree already exists, the
# clone has no identity, or a launch preflight refuses.
#
# Ported from EDI-Automation's tools/fleet/claim.test.sh to the fleet stubs.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
assert_file "$FLEET" "fleet.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# The machine's own identity must not stand in for the clone's.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL

git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email ada@example.invalid; git -C "$TMP/clone" config user.name "Ada Human"
mkdir -p "$TMP/clone/src"
printf '# api\n' > "$TMP/clone/README.md"
printf 'x\n' > "$TMP/clone/src/index.js"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init
# nostd: a base branch with no standards manifest.
git -C "$TMP/clone" push -q origin main:nostd
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q -u origin main
git -C "$TMP/clone" fetch -q origin

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
# Set, so the test proves the claim unsets it for the child.
export CLAUDECODE=1
printf '{}' > "$TMP/gh/ci.json"

# Issues: 12 is the claimable package; the rest each break one condition.
node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = (branch, withScope = true) => '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n'
  + (withScope ? '### SCOPE.json\n```json\n'
    + JSON.stringify({ feature: 'f', branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })
    + '\n```\n' : '');
const pkg = (number, id, branch, labels, extra = {}) => ({ number, title: `${id} package ${number}`, body: body(branch), state: 'OPEN', labels, ...extra });
const ok = ['agent-ready', 'cell:queued', 'worker:c'];
const issues = [
  { number: 1, title: 'Epic: program C', body: '', state: 'OPEN', labels: ['epic'] },
  pkg(12, 'C1.2', 'feat/c1-2-claim', ok),
  pkg(13, 'C1.3', 'feat/c1-3-closed', ok, { state: 'CLOSED' }),
  pkg(14, 'C1.4', 'feat/c1-4-notready', ['cell:queued', 'worker:c']),
  pkg(15, 'C1.5', 'feat/c1-5-other', ['agent-ready', 'cell:queued', 'worker:d']),
  pkg(16, 'C1.6', 'feat/c1-6-foreign', ok),
  pkg(17, 'C1.7', 'feat/c1-7-foreign-ready', ok),
  { ...pkg(18, 'C1.8', 'x', ok), body: body('x', false) },
  pkg(19, 'C1.9', 'feat/c1-9-taken', ok),
  pkg(20, 'C2.0', 'feat/c2-0-wt', ok),
  pkg(21, 'C2.1', 'feat/c2-1-dry', ok),
  pkg(22, 'C2.2', 'feat/c2-2-noid', ok),
  pkg(23, 'C2.3', 'feat/c2-3-nostd', ok),
  pkg(24, 'C2.4', 'feat/c2-4-tty', ok),
  pkg(25, 'C2.5', 'feat/c2-5-tty-fail', ok),
];
const by = login => name => ({ event: 'labeled', label: { name }, actor: { login } });
const timeline = {};
for (const i of issues) if (i.number > 1) timeline[i.number] = i.labels.map(by('coordinator'));
timeline[16] = [by('coordinator')('agent-ready'), by('coordinator')('cell:queued'), by('mallory')('worker:c')];
timeline[17] = [by('mallory')('agent-ready'), by('coordinator')('cell:queued'), by('coordinator')('worker:c')];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify(issues, null, 2));
fs.writeFileSync(`${dir}/timeline.json`, JSON.stringify(timeline, null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

write_config() { # [defaultBranch]
  cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "${1:-main}" }],
  "workers": { "a": { "mode": "local" }, "c": { "mode": "external" }, "d": { "mode": "external" } },
  "coordinators": ["coordinator"],
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 99
}
JSON
}
write_config
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
remote_has() { git --git-dir "$TMP/remote.git" rev-parse --verify --quiet "refs/heads/$1" > /dev/null && echo yes || echo no; }

# refused <label> <expected message> <branch> <worktree slug> -- <claim args...>
refused() {
  local label="$1" msg="$2" br="$3" wt="$4"; shift 5
  local out rc
  out=$(fleet claim "$@" 2>&1); rc=$?
  assert_eq 1 "$rc" "$label: exits 1"
  assert_contains "$out" "$msg" "$label: says why"
  assert_eq no "$(remote_has "$br")" "$label: no branch pushed"
  assert_eq no "$(git -C "$TMP/clone" rev-parse --verify --quiet "refs/heads/$br" > /dev/null && echo yes || echo no)" "$label: no local branch"
  assert_eq no "$([ -e "$TMP/worktrees/api-$wt" ] && echo yes || echo no)" "$label: no worktree"
}

# --- bad arguments: 64 -------------------------------------------------------
fleet claim 12 > /dev/null 2>&1; assert_eq 64 "$?" "args: a claim without a worker exits 64"
fleet claim twelve c > /dev/null 2>&1; assert_eq 64 "$?" "args: a non-numeric issue exits 64"
OUT=$(fleet claim --dryrun 12 c 2>&1); RC=$?
assert_eq 64 "$RC" "args: a mistyped flag exits 64"
assert_contains "$OUT" "unknown option --dryrun" "args: the mistyped flag is named"
assert_eq no "$(remote_has feat/c1-2-claim)" "args: a mistyped flag pushes nothing"
refused "inherited name" "worker constructor is not in workers" feat/c1-2-claim c1-2 -- 12 constructor

# --- refusals ----------------------------------------------------------------
refused "unknown worker" "worker z is not in workers" feat/c1-2-claim c1-2 -- 12 z
refused "local worker" "worker a is local" feat/c1-2-claim c1-2 -- 12 a
refused "closed issue" "#13 is not open" feat/c1-3-closed c1-3 -- 13 c
refused "not agent-ready" "#14 is not labeled agent-ready" feat/c1-4-notready c1-4 -- 14 c
refused "other worker" "#15 is not labeled worker:c" feat/c1-5-other c1-5 -- 15 c
refused "foreign worker label" "worker:c on #16 was applied by mallory, not a coordinator" feat/c1-6-foreign c1-6 -- 16 c
refused "foreign agent-ready" "agent-ready on #17 was applied by mallory, not a coordinator" feat/c1-7-foreign-ready c1-7 -- 17 c
refused "no lane" "no SCOPE.json heading" x c1-8 -- 18 c

git -C "$TMP/clone" push -q origin main:feat/c1-9-taken
HELD=$(git --git-dir "$TMP/remote.git" rev-parse feat/c1-9-taken)
# The held branch exists by design; remote_has is asked of a name nothing pushes.
refused "branch on origin" "another worker holds it; its own worker resumes with \`fleet claim --resume\`" feat/c1-9-taken-none c1-9 -- 19 c
assert_eq "$HELD" "$(git --git-dir "$TMP/remote.git" rev-parse feat/c1-9-taken)" "branch on origin: the held branch is untouched"
git -C "$TMP/clone" push -q origin --delete feat/c1-9-taken

mkdir -p "$TMP/worktrees/api-c2-0"
OUT=$(fleet claim 20 c 2>&1); RC=$?
assert_eq 1 "$RC" "worktree exists: exits 1"
assert_contains "$OUT" "$TMP/worktrees/api-c2-0 exists" "worktree exists: says why"
assert_eq no "$(remote_has feat/c2-0-wt)" "worktree exists: no branch pushed"
rmdir "$TMP/worktrees/api-c2-0"

git -C "$TMP/clone" config --unset user.name
refused "no identity" "has no user.name configured" feat/c2-2-noid c2-2 -- 22 c
git -C "$TMP/clone" config user.name "Ada Human"

write_config nostd
refused "no standards" "launch-standards-missing: acme/api has no .claude/standards.json on origin/nostd" feat/c2-3-nostd c2-3 -- 23 c
write_config

assert_empty "$(ls "$TMP/claude-log")" "refusals: no claude session started"
assert_eq no "$([ -e "$TMP/state/claims" ] && echo yes || echo no)" "refusals: no claim log written"

# --- dry run -----------------------------------------------------------------
OUT=$(fleet claim --dry-run 21 c 2>&1); RC=$?
assert_eq 0 "$RC" "dry run: exits 0"
assert_contains "$OUT" "worktree: $TMP/worktrees/api-c2-1" "dry run: names the worktree"
assert_contains "$OUT" "branch: feat/c2-1-dry" "dry run: names the branch"
assert_contains "$OUT" "base: origin/main" "dry run: names the base"
assert_contains "$OUT" "identity: Ada Human <ada@example.invalid>" "dry run: names the commit identity"
assert_contains "$OUT" "session: headless" "dry run: names the session mode"
assert_contains "$OUT" '"src/**"' "dry run: prints the lane"
assert_contains "$OUT" "You are worker c executing work package C2.1" "dry run: prints the prompt"
assert_contains "$OUT" "test: true" "dry run: the prompt names the standards checks"
assert_eq no "$(remote_has feat/c2-1-dry)" "dry run: no branch pushed"
assert_eq no "$([ -e "$TMP/worktrees/api-c2-1" ] && echo yes || echo no)" "dry run: no worktree"
assert_eq no "$([ -e "$TMP/state" ] && echo yes || echo no)" "dry run: no state written"
assert_empty "$(ls "$TMP/claude-log")" "dry run: no claude session started"
OUT=$(fleet claim --dry-run --interactive 21 c 2>&1)
assert_contains "$OUT" "session: interactive" "dry run: --interactive names the interactive session"

# --- a real claim ------------------------------------------------------------
OUT=$(fleet claim 12 c 2>&1); RC=$?
assert_eq 0 "$RC" "claim: exits 0"
assert_eq yes "$(remote_has feat/c1-2-claim)" "claim: the package branch is pushed"
assert_eq "C1.2: scope" "$(git --git-dir "$TMP/remote.git" log -1 --format=%s feat/c1-2-claim)" "claim: the pushed head is the scope commit"
assert_eq "Ada Human <ada@example.invalid>" "$(git --git-dir "$TMP/remote.git" log -1 --format='%an <%ae>' feat/c1-2-claim)" "claim: the scope commit carries the clone's identity"
assert_nonempty "$(git --git-dir "$TMP/remote.git" show feat/c1-2-claim:.agentic/cells/feat/c1-2-claim/SCOPE.json 2>/dev/null)" "claim: the lane is committed"
wait_for_file "$TMP/claude-log/C1.2.1.env"
ENV=$(cat "$TMP/claude-log/C1.2.1.env" 2>/dev/null)
assert_contains "$ENV" "FLEET_WORKER_ID=c" "claim: the stub claude runs as worker c"
assert_contains "$ENV" "FLEET_ISSUE=12" "claim: FLEET_ISSUE is the issue"
assert_contains "$ENV" "FLEET_PACKAGE=C1.2" "claim: FLEET_PACKAGE is the package id"
assert_contains "$ENV" "CLAUDECODE=<unset>" "claim: CLAUDECODE is unset in the child"
assert_contains "$ENV" "cwd=$TMP/worktrees/api-c1-2" "claim: the session runs in the worktree"
ARGV=$(cat "$TMP/claude-log/C1.2.1.argv" 2>/dev/null)
assert_eq "-p" "$(printf '%s\n' "$ARGV" | head -1)" "claim: headless by default (claude -p)"
assert_contains "$ARGV" "--max-budget-usd" "claim: the budget is passed"
assert_contains "$ARGV" "--permission-mode" "claim: the permission flags are passed"
assert_contains "$ARGV" "Read the package with: gh issue view 12 --repo acme/host" "claim: the prompt names the package"
LOGS=$(ls "$TMP/state/claims" 2>/dev/null)
assert_contains "$LOGS" "c1-2-" "claim: the session log is under <stateDir>/claims/<slug>-<ts>.log"
assert_contains "$OUT" "$TMP/state/claims/c1-2-" "claim: the output names the log"
assert_empty "$(grep -v '^$' "$TMP/gh/writes.log")" "claim: no label or comment is written"

# A second claim of the same package is refused: the branch is held.
OUT=$(fleet claim 12 c 2>&1); RC=$?
assert_eq 1 "$RC" "reclaim: exits 1"
assert_contains "$OUT" "another worker holds it" "reclaim: the branch is held"

# --- interactive -------------------------------------------------------------
OUT=$(fleet claim --interactive 24 c < /dev/null 2>&1); RC=$?
assert_eq 0 "$RC" "interactive: exits with the session's status"
ARGV=$(cat "$TMP/claude-log/C2.4.1.argv" 2>/dev/null)
assert_eq 1 "$(printf '%s\n' "$ARGV" | grep -c '^You are worker c executing work package C2.4')" "interactive: claude gets the prompt"
assert_eq 1 "$(printf '%s\n' "$ARGV" | grep -c '^Read the package with')" "interactive: the prompt is one argument"
assert_eq 0 "$(printf '%s\n' "$ARGV" | grep -cx -e '-p' -e '--output-format')" "interactive: not headless"
assert_contains "$(cat "$TMP/claude-log/C2.4.1.env" 2>/dev/null)" "FLEET_WORKER_ID=c" "interactive: the worker env is set"
assert_eq yes "$(remote_has feat/c2-4-tty)" "interactive: the branch is pushed first"
CLAUDE_STUB_MODE_C2_5=fail node "$FLEET" claim --interactive 25 c --config "$TMP/fleet.config.json" < /dev/null > /dev/null 2>&1
assert_eq 3 "$?" "interactive: a failing session's exit status is fleet's"

finish
