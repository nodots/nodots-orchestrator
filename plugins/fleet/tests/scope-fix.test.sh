#!/usr/bin/env bash
# `fleet fix-scope <issue> [--apply]`: rewrite the SCOPE.json values the fleet
# does not accept to the one accepted value each names.
#   A. fixBody: single-worker -> solo, strongest available -> strongest,
#      session default -> default; the rest of the body byte for byte; a value
#      naming two accepted values, or none, is left; a block that is not JSON
#      is left.
#   B. the CLI: usage (64); not a package of the epic (1, nothing written); no
#      problem (0, nothing written); the dry run writes nothing; --apply writes
#      the body and a comment naming each change; a problem left exits 1.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# --- A. fixBody -------------------------------------------------------------------
fix() { node -e "const r=require('$FLEET/src/scope-fix').fixBody(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify({c:r.changes.map(c=>c.field+':'+c.from+'>'+c.to),l:r.left,b:r.body}))"; }
BODY=$'**Part of** #1\n\nIntro "pattern": "single-worker" outside the block.\n\n### SCOPE.json\n```json\n{ "branch": "feat/a", "allowedPaths": ["src/**"],\n  "execution": { "model": "strongest available", "pattern": "single-worker", "window": "x" } }\n```\n\nTail.\n'
R=$(printf '%s' "$BODY" | fix)
assert_eq '["execution.pattern:single-worker>solo","execution.model:strongest available>strongest"]' "$(printf '%s' "$R" | node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(0,'utf8')).c))")" "A: pattern and model rewritten"
assert_eq "[]" "$(printf '%s' "$R" | node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(0,'utf8')).l))")" "A: nothing left"
WANT=${BODY/'"model": "strongest available", "pattern": "single-worker"'/'"model": "strongest", "pattern": "solo"'}
assert_eq "$(printf '%s' "$WANT")" "$(printf '%s' "$R" | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0,'utf8')).b)")" "A: only the two values change; the text outside the block is kept, even a look-alike pair"
R=$(printf '%s' "${BODY/strongest available/session default}" | fix)
assert_contains "$R" "execution.model:session default>default" "A: session default -> default"
R=$(printf '%s' "${BODY/'"single-worker", "window"'/'"review and test", "window"'}" | fix)
assert_contains "$R" 'execution.pattern [review and test] is not one of' "A: a value naming two accepted values is left"
R=$(printf '%s' "${BODY/'"single-worker", "window"'/'"swarm", "window"'}" | fix)
assert_contains "$R" 'execution.pattern [swarm] is not one of' "A: a value naming none is left"
R=$(printf '%s' "${BODY/'"window": "x" } }'/'"window": "x" }'}" | fix)
assert_contains "$R" 'SCOPE.json block is not valid JSON' "A: a block that is not JSON is left"
assert_contains "$R" '"c":[]' "A: and nothing is rewritten in it"

# --- B. the CLI ---------------------------------------------------------------------
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
export GH_STUB_DIR="$TMP/gh" GH_BIN="$STUB/gh"
node - "$TMP/gh" "$BODY" <<'JS'
const fs = require('fs'); const [dir, body] = process.argv.slice(2);
const ok = body.replace('"strongest available", "pattern": "single-worker"', '"strongest", "pattern": "solo"');
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 Bad values', body, state: 'OPEN', labels: ['agent-ready', 'cell:queued'] },
  { number: 11, title: 'T1.2 Fine', body: ok, state: 'OPEN', labels: ['agent-ready', 'cell:queued'] },
  { number: 12, title: 'T1.3 Two problems', body: body.replace('"window": "x"', '"window": "x", "mode": "orbit"'), state: 'OPEN', labels: ['agent-ready', 'cell:queued'] },
  { number: 13, title: 'X9.1 Other epic', body: body.replace('#1\n', '#2\n'), state: 'OPEN', labels: [] },
], null, 2));
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
cat > "$TMP/fleet.config.json" <<JSON
{ "repo": "acme/host", "epic": 1, "targets": [{ "repo": "acme/api", "localPath": "$TMP", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } }, "wipCap": 1, "worktreesDir": "$TMP/wt", "stateDir": "$TMP/state", "pluginRoot": "$PLUGIN" }
JSON
run_fleet() { OUT=$(node "$FLEET/bin/fleet.js" "$@" --config "$TMP/fleet.config.json" 2>"$TMP/err"); EXIT=$?; ERR=$(cat "$TMP/err"); }
writes() { cat "$TMP/gh/writes.log"; }
body_of() { node -e "console.log(require('$TMP/gh/issues.json').find(i=>i.number===$1).body)"; }

run_fleet fix-scope; assert_eq "64" "$EXIT" "B: no issue: 64"
run_fleet fix-scope 10 --aply; assert_eq "64" "$EXIT" "B: an unknown flag: 64"
run_fleet fix-scope 13 --apply
assert_eq "1" "$EXIT" "B: not a package of the epic: 1"
assert_contains "$ERR" "#13 is not a package of epic acme/host#1" "B: the refusal says so"
run_fleet fix-scope 11 --apply
assert_eq "0" "$EXIT" "B: no problem: 0"
assert_contains "$ERR" "has no problem; nothing to fix" "B: nothing to fix"
run_fleet fix-scope 10
assert_eq "0" "$EXIT" "B: the dry run exits 0"
assert_contains "$ERR" "dry run: would fix T1.1 (#10): execution.pattern single-worker -> solo; execution.model strongest available -> strongest" "B: the dry run names each change"
assert_empty "$(writes)" "B: the dry run and the refusals write nothing"
BEFORE=$(body_of 10)
run_fleet fix-scope 10 --apply
assert_eq "0" "$EXIT" "B: --apply exits 0"
assert_contains "$(writes)" "edit-body 10" "B: the body is written"
assert_contains "$(writes)" "comment acme/host 10" "B: a comment is posted"
assert_contains "$(node -e "console.log(JSON.stringify(require('$TMP/gh/comments.json')))")" 'single-worker` → `solo' "B: the comment names each change"
assert_eq "$(printf '%s' "${BEFORE/'"model": "strongest available", "pattern": "single-worker"'/'"model": "strongest", "pattern": "solo"'}")" "$(body_of 10)" "B: the new body is the old one with the two values rewritten"
run_fleet fix-scope 12 --apply
assert_eq "1" "$EXIT" "B: a problem left: exit 1"
assert_contains "$ERR" "left for a person: execution.mode [orbit] is not local or cloud" "B: the problem left is named"
assert_contains "$(writes)" "edit-body 12" "B: the fixable values are still written"

finish
