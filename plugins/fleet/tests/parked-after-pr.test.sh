#!/usr/bin/env bash
# A worker that opens its [READY] PR, then hits a blocker and commits
# BLOCKER.md, is reaped parked (F0.2, #488), so `fleet unblock list` offers its
# ask. Driven end to end through `fleet cycle --apply` against a real git
# remote, the plugin scripts, and the gh and claude stubs.
#
# What is proved:
#   A. an open PR and a BLOCKER.md with a known Kind on the branch: reaped
#      parked, the PR named in detail and artifact.
#   B. `fleet unblock list` shows the ask; `fleet unblock apply --apply` on the
#      recommended option records the decision, removes BLOCKER.md, pushes and
#      posts REWORK at the pushed head; the next cycle sends the worker back
#      onto the open PR, and the prompt names the PR.
#   C. a merged PR with a BLOCKER.md (known Kind): reaped pr.
#   D. an open PR with a BLOCKER.md without a known Kind: reaped pr.
#
# The BLOCKER.md is tests/fixtures/parked-after-pr/BLOCKER.md: one ask, two
# parsed options, a recommendation.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
HERE=$(pwd -P)
BLOCKER_FIXTURE="$HERE/fixtures/parked-after-pr/BLOCKER.md"
assert_file "$FLEET" "fleet.js exists"
assert_file "$BLOCKER_FIXTURE" "the BLOCKER.md fixture exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- a real remote and clone --------------------------------------------------------
git init -q --bare -b main "$TMP/api.git"
git clone -q "$TMP/api.git" "$TMP/api" 2>/dev/null
git -C "$TMP/api" checkout -q -b main 2>/dev/null || true
git -C "$TMP/api" config user.email f@example.invalid; git -C "$TMP/api" config user.name fixture
printf '# api\n' > "$TMP/api/README.md"
git -C "$TMP/api" add -A && git -C "$TMP/api" commit -qm init && git -C "$TMP/api" push -q -u origin main
fixture_standards "$TMP/api" && git -C "$TMP/api" push -q origin main

# --- stubs ------------------------------------------------------------------------
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/api.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
export FLEET_STUB_LOGIN=coordinator
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/api']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE FLEET_CONFIG

# Three packages, T2.1..T2.3 (#10..#12), whose PRs are #200..#202.
scope_body() { # branch id
  printf '**Part of** #1 · **Phase 0 · x** · **Repo:** `acme/api`\n\n## Goal\nGoal of %s.\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$2" "$1"
}
node - "$TMP/gh" $(for k in 1 2 3; do printf '%s ' "$(scope_body "feat/t2-$k" "T2.$k" | base64 -w0)"; done) <<'JS'
const fs = require('fs'); const [dir, ...bodies] = process.argv.slice(2);
const q = (k, body) => ({ number: 9 + k, title: `T2.${k} Package ${k}`, body: Buffer.from(body, 'base64').toString(), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] });
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  ...bodies.map((b, i) => q(i + 1, b)),
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 8, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 5
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
cycle() { OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); EXIT=$?; }
wait_exit() { local f="$TMP/state/logs/$1.exit" i=0; until [ -f "$f" ] || [ $i -ge 60 ]; do sleep 0.5; i=$((i + 1)); done; [ -f "$f" ]; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
jq_out() { printf '%s' "$OUT" | js "((r) => ($1))(b)"; }
session() { node -e "const s=require('$TMP/state/state.json').sessions['$1']; console.log(s.$2)"; }
pr_field() { node -e "const p=require('$TMP/gh/prs.json').find(x=>x.number===$1); console.log(p.$2)"; }
# set_pr <number> <field> <json value> -- what GitHub does to a PR (a push moves its head, a merge its state).
set_pr() { node -e "const f='$TMP/gh/prs.json',fs=require('fs');const a=JSON.parse(fs.readFileSync(f,'utf8'));a.find(x=>x.number===$1)['$2']=JSON.parse(process.argv[1]);fs.writeFileSync(f,JSON.stringify(a,null,2))" "$3"; }
remote_head() { git --git-dir "$TMP/api.git" rev-parse "$1"; }
comments() { node -e "const c = require('$TMP/gh/comments.json')['$1'] || []; console.log(JSON.stringify(c.map(x => x.body)))"; }
reaped() { jq_out "r.reaped.filter(x=>x.issue===$1).map(x=>x.outcome).join()"; }
# commit_blocker <issue> <file> -- the worker, after its PR is open, commits
# BLOCKER.md in its cell directory and pushes; GitHub moves the PR head.
commit_blocker() {
  local wt branch pr
  wt=$(session "$1" worktree); branch=$(session "$1" branch)
  mkdir -p "$wt/.agentic/cells/$branch"
  cp "$2" "$wt/.agentic/cells/$branch/BLOCKER.md"
  git -C "$wt" add ".agentic/cells/$branch/BLOCKER.md"
  git -C "$wt" -c user.name=stub -c user.email=stub@example.invalid commit -qm "$branch: BLOCKER.md"
  git -C "$wt" push -q origin HEAD
  pr=$(node -e "console.log(require('$TMP/gh/prs.json').find(x=>x.headRefName==='$branch').number)")
  set_pr "$pr" headRefOid "\"$(remote_head "$branch")\""
}

# reaped_rec <issue> <expr over x> -- the newest reap of <issue> in the cycle records.
reaped_rec() {
  node -e "
    const fs = require('fs'), d = '$TMP/state/cycles';
    const x = fs.readdirSync(d).filter(f => f.endsWith('.json')).sort()
      .flatMap(f => (JSON.parse(fs.readFileSync(d + '/' + f, 'utf8')).reaped || []).filter(e => e.issue === $1)).pop();
    const v = x ? ($2) : 'no reap of #$1';
    console.log(typeof v === 'string' ? v : JSON.stringify(v));"
}

# --- setup: each worker opens its PR, then commits BLOCKER.md --------------------------
# One launch at a time: `fleet launch` runs a cycle, and that cycle reaps the
# worker before it, so each BLOCKER.md is on its branch before the next launch.
# The stub worker exits after its PR; the test commits the BLOCKER.md for it.
for k in 1 2 3; do export "CLAUDE_STUB_MODE_T2_$k=pr"; done
sed 's/^\*\*Kind:\*\* human-decision$/**Kind:** whatever/' "$BLOCKER_FIXTURE" > "$TMP/unknown-kind.md"
assert_contains "$(cat "$TMP/unknown-kind.md")" "**Kind:** whatever" "setup: the unknown-Kind copy of the fixture"
fleet launch 10 --apply >/dev/null 2>"$TMP/launch.err"; wait_exit 10-1
commit_blocker 10 "$BLOCKER_FIXTURE"                                  # A: open PR, known Kind
fleet launch 11 --apply >/dev/null 2>>"$TMP/launch.err"; wait_exit 11-1
commit_blocker 11 "$BLOCKER_FIXTURE"; set_pr 201 state '"MERGED"'    # C: merged PR, known Kind
fleet launch 12 --apply >/dev/null 2>>"$TMP/launch.err"; wait_exit 12-1
commit_blocker 12 "$TMP/unknown-kind.md"                              # D: open PR, unknown Kind
assert_eq "[READY]: T2.1 done|[READY]: T2.2 done|[READY]: T2.3 done" "$(pr_field 200 title)|$(pr_field 201 title)|$(pr_field 202 title)" "setup: PRs #200 (T2.1) .. #202 (T2.3)"
for k in 1 2 3; do export "CLAUDE_STUB_MODE_T2_$k=silent"; done

# --- the reap ---------------------------------------------------------------------------
cycle
assert_eq 0 "$EXIT" "cycle --apply exits 0"
assert_eq "parked" "$(reaped_rec 10 x.outcome)" "A: an open PR with a known-Kind BLOCKER.md is reaped parked"
assert_eq "parked|parked" "$(session 10 status)|$(session 10 outcome)" "A: the session is parked"
assert_contains "$(reaped_rec 10 x.detail)" "PR #200" "A: the detail names the PR"
assert_contains "$(reaped_rec 10 x.detail)" "kind=human-decision" "A: the detail names the Kind"
assert_eq '{"type":"pr","ref":200,"state":"OPEN"}' "$(reaped_rec 10 x.artifact)" "A: the artifact is the PR"
assert_eq "pr" "$(reaped_rec 11 x.outcome)" "C: a merged PR with a known-Kind BLOCKER.md is reaped pr"
assert_eq "closed|pr" "$(session 11 status)|$(session 11 outcome)" "C: the session is closed"
assert_eq "pr" "$(reaped_rec 12 x.outcome)" "D: an open PR with a BLOCKER.md without a known Kind is reaped pr"
assert_eq "closed|pr" "$(session 12 status)|$(session 12 outcome)" "D: the session is closed"

# --- B. unblock list and apply ------------------------------------------------------------
OUT=$(fleet unblock list --json 2>"$TMP/list.err"); RC=$?
assert_eq 0 "$RC" "unblock list exits 0"
assert_eq '["ask:T2.1-a"]' "$(jq_out 'b.items.filter(i => i.source === "blocker").map(i => i.id)')" "B: the parked package's ask is listed"
ASK='b.items.find(i => i.id === "ask:T2.1-a")'
assert_eq 'b' "$(jq_out "$ASK.recommended")" "B: the recommended option is the one the blocker names"
assert_eq '200' "$(jq_out "$ASK.pr.number")" "B: the item carries the open PR"
assert_eq '["record","unpark","rework"]' "$(jq_out "$ASK.options.find(o => o.key === 'b').steps.map(s => s.kind)")" "B: deciding it records, unparks, and posts REWORK on the open PR"

: > "$TMP/gh/writes.log"
OUT=$(fleet unblock apply --item ask:T2.1-a --option b --note "config first" --apply 2>"$TMP/apply.err"); RC=$?
assert_eq 0 "$RC" "unblock apply --apply exits 0"
assert_eq '["record:true","unpark:true","rework:true"]' "$(jq_out 'b.ran.map(s => s.step + ":" + s.ok)')" "B: every step ran"
AFTER=$(remote_head feat/t2-1)
assert_eq "D	.agentic/cells/feat/t2-1/BLOCKER.md" "$(git --git-dir "$TMP/api.git" diff --name-status "$AFTER^" "$AFTER")" "B: the pushed commit removes BLOCKER.md"
assert_eq "1" "$(comments 'acme/host#1' | js 'b.filter(c => c.startsWith("T2.1-a decided (coordinator coordinator")).length')" "B: the decision is recorded on the epic"
assert_eq "[\"REWORK: coordinator @ $AFTER\"]" "$(comments 'acme/api#200')" "B: REWORK at the pushed head on PR #200"
set_pr 200 headRefOid "\"$AFTER\""   # GitHub moves the PR head to the pushed commit

# --- B. the next cycle sends the worker back onto the open PR ------------------------------
cycle
assert_eq 0 "$EXIT" "the next cycle exits 0"
assert_eq "pr" "$(reaped 10)" "B: with BLOCKER.md gone, the parked session closes as pr"
assert_eq "default|2" "$(jq_out "r.launched.filter(l=>l.issue===10).map(l=>l.tier+'|'+l.attempt).join()")" "B: T2.1 is re-dispatched, attempt 2"
wait_exit "10-2"
ARGV=$(cat "$TMP/claude-log/T2.1.2.argv" 2>/dev/null)
assert_contains "$ARGV" "REWORK by coordinator" "B: the prompt carries the REWORK"
assert_contains "$ARGV" "PR #200" "B: the prompt names the open PR"
assert_eq "" "$(jq_out "r.launched.filter(l=>l.issue===11||l.issue===12).map(l=>l.issue).join()")" "C, D: nobody else is re-dispatched"

finish
