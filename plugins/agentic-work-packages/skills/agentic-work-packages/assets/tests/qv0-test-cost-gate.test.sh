#!/usr/bin/env bash
# QV0 gate: the test-cost phase's parts agree. A manifest splits its checks
# between pull request and merge, and a worker runs them all once before one
# push.
#
#   1. A temp repo with one `pr` and one `merge` check: check-standards.js
#      accepts the manifest; run-checks.js --when pr runs one check, --when
#      merge the other, no flag both.
#   2. Negative: `when: "nightly"` is rejected; `--when nightly` exits 2 and
#      runs nothing.
#   3. The worker contract's §6 says to run every check in the worktree before
#      the push, whatever its `when`; the installed copy matches the asset.
#   4. fleet's standards prompt, built for a GitHub Actions target from the
#      same manifest, says the same and does not say "Do not run them all here".
#   5. A [READY] PR with no stamp and every other check green passes
#      scripts/check-stamp.js; one with a red check fails.
#   6. working-agreements.md and gate.md carry the no-exact-set and
#      extend-before-add rules.
#
# The gate edits nothing it verifies: it reads the implementation and the
# text, and writes only to a temp directory.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SCRIPTS="$(cd ../scripts && pwd -P)"
VALIDATE="$SCRIPTS/check-standards.js"
RUN="$SCRIPTS/run-checks.js"
ROOT="$(cd ../../../../../.. && pwd -P)"
SKILL=plugins/agentic-work-packages/skills/agentic-work-packages
CONTRACT_ASSET="$ROOT/$SKILL/assets/worker-contract.md"
CONTRACT_INSTALLED="$ROOT/.claude/worker-contract.md"
LAUNCH="$ROOT/plugins/fleet/src/launch.js"
STAMP="$ROOT/scripts/check-stamp.js"
AGREEMENTS="$ROOT/$SKILL/references/working-agreements.md"
GATE="$ROOT/$SKILL/references/gate.md"

assert_file "$VALIDATE" "the validator exists"
assert_file "$RUN" "the check runner exists"
assert_file "$CONTRACT_ASSET" "the contract asset exists"
assert_file "$CONTRACT_INSTALLED" "the installed contract exists"
assert_file "$LAUNCH" "fleet's launch.js exists"
assert_file "$STAMP" "scripts/check-stamp.js exists"
assert_file "$AGREEMENTS" "working-agreements.md exists"
assert_file "$GATE" "gate.md exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

git_q() { git -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }

# A doc wraps its lines and marks words with backticks and asterisks; compare
# the words.
words() { tr '\n' ' ' | tr -d '`*' | tr -s ' '; }

# repo <dir> <when of the second check> — a committed repo whose manifest has
# a `pr` check and a second check with the given `when`. Each check appends its
# name to $TMP/<basename>.ran, outside the repo.
repo() {
  local dir=$1 when=$2 log
  log="$TMP/$(basename "$1").ran"
  mkdir -p "$dir/.claude"
  git_q init -q "$dir"
  printf '# rules\n' > "$dir/RULES.md"
  cat > "$dir/.claude/standards.json" <<JSON
{
  "version": 1,
  "checks": [
    { "name": "unit", "command": "echo unit >> '$log'", "when": "pr" },
    { "name": "e2e", "command": "echo e2e >> '$log'", "when": "$when" }
  ],
  "rules": [{ "doc": "RULES.md", "check": "unit" }]
}
JSON
  git_q -C "$dir" add -A
  git_q -C "$dir" commit -q -m fixture
}

# run_when <repo> [run-checks args] — sets RC, OUT (stdout), ERR and RAN, the
# names of the checks that ran, space-separated, in order.
run_when() {
  local dir=$1 log
  log="$TMP/$(basename "$1").ran"
  shift
  rm -f "$log"
  OUT=$(node "$RUN" --root "$dir" "$@" 2> "$TMP/run.err"); RC=$?
  ERR=$(cat "$TMP/run.err")
  RAN=$([ -f "$log" ] && tr '\n' ' ' < "$log" | sed 's/ $//')
}

# --- 1. one pr check and one merge check --------------------------------------
SPLIT="$TMP/split"
repo "$SPLIT" merge

MANIFEST_JSON=$(node "$VALIDATE" --root "$SPLIT" --json 2> "$TMP/split.err")
assert_eq 0 "$?" "split: check-standards.js accepts a manifest with a pr and a merge check"
assert_empty "$(cat "$TMP/split.err")" "split: the validator prints nothing on stderr"
assert_eq "unit=pr e2e=merge" \
  "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).checks.map(c => c.name + "=" + c.when).join(" "))' "$MANIFEST_JSON")" \
  "split: the validated manifest carries each check's when"

run_when "$SPLIT" --when pr
assert_eq 0 "$RC" "--when pr: exits 0"
assert_eq "unit" "$RAN" "--when pr: runs the pr check and only it"
assert_contains "$OUT" "1 of 1 checks passed (when pr," "--when pr: the summary counts one check"

run_when "$SPLIT" --when merge
assert_eq 0 "$RC" "--when merge: exits 0"
assert_eq "e2e" "$RAN" "--when merge: runs the merge check and only it"
assert_contains "$OUT" "1 of 1 checks passed (when merge," "--when merge: the summary counts one check"

run_when "$SPLIT"
assert_eq 0 "$RC" "no flag: exits 0"
assert_eq "unit e2e" "$RAN" "no flag: runs both checks, in manifest order"
assert_contains "$OUT" "2 of 2 checks passed" "no flag: the summary counts both checks"

# --- 2. negative: nightly is not a when ---------------------------------------
run_when "$SPLIT" --when nightly
assert_eq 2 "$RC" "--when nightly: exits 2"
assert_empty "$RAN" "--when nightly: no check runs"
assert_contains "$ERR" "--when pr|merge|all" "--when nightly: the usage names the values allowed"

NIGHTLY="$TMP/nightly"
repo "$NIGHTLY" nightly
node "$VALIDATE" --root "$NIGHTLY" > /dev/null 2> "$TMP/nightly.err"
assert_eq 2 "$?" "when nightly: check-standards.js exits 2"
assert_contains "$(cat "$TMP/nightly.err")" 'checks[1].when: "nightly" must be "pr" or "merge"' "when nightly: stderr names the defect"
run_when "$NIGHTLY"
assert_eq 2 "$RC" "when nightly: run-checks.js exits 2"
assert_empty "$RAN" "when nightly: no check runs"

# --- 3. the worker contract: every check in the worktree before the push ------
# §6 only: from its heading to the next rule line.
SIX=$(awk '/^## 6\. /{on=1} on && /^---$/{exit} on' "$CONTRACT_ASSET" | words)
assert_nonempty "$SIX" "contract: §6 was found"
assert_contains "$SIX" "Run every checks[] command in the worktree, in order, once, before your first push, whatever its when (pr or merge)." \
  "contract §6: run every check in the worktree before the first push, whatever its when"
assert_contains "$SIX" "Push once" "contract §6: push once"
assert_not_contains "$SIX" "Do not run them all here" "contract §6: never told to leave the checks to CI"

diff_out=$(diff "$CONTRACT_ASSET" "$CONTRACT_INSTALLED" 2>&1)
assert_eq 0 "$?" "contract: diff exits 0"
assert_empty "$diff_out" "contract: the asset and .claude/worker-contract.md are identical"

# --- 4. fleet's standards prompt for a GitHub Actions target ------------------
# Built from the manifest section 1 validated, so the prompt and run-checks.js
# are judged on the same checks.
PROMPT=$(node - "$LAUNCH" "$MANIFEST_JSON" <<'JS'
const { buildPrompt } = require(process.argv[2]);
console.log(buildPrompt({ repo: 'acme/host', contractPath: '/c.md' }, {
  issue: { number: 10 }, id: 'T1.1', sc: { branch: 'feat/x', allowedPaths: ['src/**'], execution: { pattern: 'solo' } },
  workerId: 'a', target: { repo: 'acme/api', defaultBranch: 'main', ci: { gate: 'github-actions' }, standards: { manifest: '.claude/standards.json' } },
  attempt: 1, worktree: null,
  standards: { manifest: JSON.parse(process.argv[3]) },
}));
JS
)
assert_eq 0 "$?" "prompt: buildPrompt runs"
assert_contains "$PROMPT" "run every check in order in this worktree, once, before your first push, whatever its when;" \
  "prompt: a GitHub Actions target runs every check in the worktree before the push, whatever its when"
assert_contains "$PROMPT" "unit: echo unit" "prompt: names the pr check"
assert_contains "$PROMPT" "e2e: echo e2e" "prompt: names the merge check"
assert_contains "$PROMPT" "Then push once" "prompt: push once"
assert_not_contains "$PROMPT" "Do not run them all here" "prompt: does not say \"Do not run them all here\""

# --- 5. a green CI run at the head stands for the stamp -----------------------
HEAD_SHA=1111111111111111111111111111111111111111
SELF='{"name":"READY PRs carry a current VERIFIED stamp","workflowName":"Stamp check","status":"IN_PROGRESS","conclusion":""}'
OK='{"name":"standards","workflowName":"Standards checks","status":"COMPLETED","conclusion":"SUCCESS"}'
OK2='{"name":"Commit checks","workflowName":"CI","status":"COMPLETED","conclusion":"SUCCESS"}'
RED='{"name":"standards","workflowName":"Standards checks","status":"COMPLETED","conclusion":"FAILURE"}'

# stamp <checks-json-array> — a [READY] PR at HEAD_SHA with no comment.
stamp() {
  node -e 'process.stdout.write(JSON.stringify({ title: "[READY]: QV0 gate", headSha: process.argv[1], comments: [], checks: JSON.parse(process.argv[2]) }))' \
    "$HEAD_SHA" "$1" > "$TMP/pr.json"
  OUT=$(node "$STAMP" "$TMP/pr.json" 2>&1); RC=$?
}

stamp "[$SELF,$OK,$OK2]"
assert_eq 0 "$RC" "stamp: a READY PR with no stamp and every other check green passes"
assert_contains "$OUT" "no stamp needed" "stamp: the pass says no stamp is needed"

stamp "[$SELF,$RED,$OK2]"
assert_eq 1 "$RC" "stamp: a READY PR with no stamp and a red check fails"
assert_contains "$OUT" "standards FAILURE" "stamp: the failure names the red check"

# --- 6. the test-budget rules are in the references ---------------------------
AGREEMENTS_WORDS=$(words < "$AGREEMENTS")
GATE_WORDS=$(words < "$GATE")
assert_contains "$AGREEMENTS_WORDS" "never pin the exact set" "working-agreements.md: the no-exact-set rule"
assert_contains "$AGREEMENTS_WORDS" "Extend an existing test before adding a file." "working-agreements.md: the extend-before-add rule"
assert_contains "$GATE_WORDS" "or as an exact set" "gate.md: the no-exact-set rule"
assert_contains "$GATE_WORDS" "Extend before you add." "gate.md: the extend-before-add rule"

finish
