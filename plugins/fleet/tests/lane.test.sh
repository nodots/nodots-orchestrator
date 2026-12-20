#!/usr/bin/env bash
# `fleet lane <issue> [--allow|--disallow|--forbid|--unforbid <glob>]... [--apply]`:
# change a package's SCOPE.json allowed and forbidden paths on its issue.
#   A. editBody: a glob added and one dropped, in the array's own layout (one a
#      line, or inline); the rest of the body byte for byte; a path under a
#      forbidden "<dir>/**" refused unless that glob is unforbidden in the same
#      edit; an unsafe glob, a --disallow not listed, nothing to change, and a
#      block that is not JSON each refused.
#   B. the CLI: usage (64); not a package of the epic (1); the dry run writes
#      nothing; --apply writes the body and a comment naming each change.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# --- A. editBody ------------------------------------------------------------------
edit() { node -e "const r=require('$FLEET/src/lane').editBody(require('fs').readFileSync(0,'utf8'),JSON.parse(process.argv[1]));process.stdout.write(JSON.stringify(r))" "$1"; }
field() { node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=r[process.argv[1]];process.stdout.write(typeof v==='string'?v:JSON.stringify(v))" "$1"; }
MULTI=$'**Part of** #1\n\nIntro "allowedPaths": ["x"] outside.\n\n### SCOPE.json\n```json\n{\n  "branch": "feat/a",\n  "allowedPaths": [\n    "src/**",\n    "test/a.ts"\n  ],\n  "forbiddenPaths": ["docs/ui/**", "CLAUDE.md"],\n  "execution": { "model": "default", "pattern": "solo" }\n}\n```\n\nTail.\n'
R=$(printf '%s' "$MULTI" | edit '{"allow":["lib/b.ts"],"disallow":["test/a.ts"]}')
assert_eq "true" "$(printf '%s' "$R" | field ok)" "A: one added, one dropped"
WANT=${MULTI/$'    "src/**",\n    "test/a.ts"\n'/$'    "src/**",\n    "lib/b.ts"\n'}
assert_eq "$(printf '%s' "$WANT")" "$(printf '%s' "$R" | field body)" "A: the multi-line array keeps its layout; the rest of the body, a look-alike pair outside the block included, is kept"
INLINE=${MULTI/$'[\n    "src/**",\n    "test/a.ts"\n  ]'/'["src/**", "test/a.ts"]'}
R=$(printf '%s' "$INLINE" | edit '{"allow":["lib/b.ts"]}')
assert_contains "$(printf '%s' "$R" | field body)" '"allowedPaths": ["src/**", "test/a.ts", "lib/b.ts"],' "A: an inline array stays inline"
R=$(printf '%s' "$MULTI" | edit '{"allow":["docs/ui/exceptions.json"]}')
assert_contains "$(printf '%s' "$R" | field error)" "is covered by forbiddenPaths [docs/ui/**]" "A: a path under a forbidden dir is refused"
R=$(printf '%s' "$MULTI" | edit '{"allow":["docs/ui/exceptions.json"],"unforbid":["docs/ui/**"]}')
assert_eq "true" "$(printf '%s' "$R" | field ok)" "A: allowed with the covering glob unforbidden in the same edit"
assert_contains "$(printf '%s' "$R" | field body)" '"forbiddenPaths": ["CLAUDE.md"],' "A: forbiddenPaths loses the glob, inline"
assert_contains "$(printf '%s' "$R" | field body)" $'    "test/a.ts",\n    "docs/ui/exceptions.json"\n  ],' "A: allowedPaths gains the path"
for bad in '/etc/passwd' '../x' ' src' ''; do
  R=$(printf '%s' "$MULTI" | edit "{\"allow\":[\"$bad\"]}")
  assert_contains "$(printf '%s' "$R" | field error)" "is not a safe glob" "A: unsafe glob [$bad] refused"
done
R=$(printf '%s' "$MULTI" | edit '{"disallow":["nope/**"]}')
assert_contains "$(printf '%s' "$R" | field error)" "not in allowedPaths: nope/**" "A: a --disallow not listed is refused"
R=$(printf '%s' "$MULTI" | edit '{"allow":["src/**"]}')
assert_contains "$(printf '%s' "$R" | field error)" "nothing to change" "A: nothing to change is refused"
R=$(printf '%s' "$MULTI" | edit '{"disallow":["src/**","test/a.ts"]}')
assert_contains "$(printf '%s' "$R" | field error)" "allowedPaths is empty" "A: dropping every path is refused"
R=$(printf '%s' "${MULTI/'"CLAUDE.md"]'/'"CLAUDE.md"'}" | edit '{"allow":["lib/b.ts"]}')
assert_contains "$(printf '%s' "$R" | field error)" "not valid JSON" "A: a block that is not JSON is refused"

# --- B. the CLI ---------------------------------------------------------------------
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
export GH_STUB_DIR="$TMP/gh" GH_BIN="$STUB/gh"
node - "$TMP/gh" "$MULTI" <<'JS'
const fs = require('fs'); const [dir, body] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 10, title: 'T1.1 Lane', body, state: 'OPEN', labels: ['agent-ready', 'cell:blocked'] },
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
body_of() { node -e "process.stdout.write(require('$TMP/gh/issues.json').find(i=>i.number===$1).body)"; }

run_fleet lane 10; assert_eq "64" "$EXIT" "B: no glob: 64"
run_fleet lane 10 --allow x --aply; assert_eq "64" "$EXIT" "B: an unknown flag: 64"
run_fleet lane --allow x; assert_eq "64" "$EXIT" "B: no issue: 64"
run_fleet lane 13 --allow lib/b.ts --apply
assert_eq "1" "$EXIT" "B: not a package of the epic: 1"
assert_contains "$ERR" "#13 is not a package of epic acme/host#1" "B: the refusal says so"
run_fleet lane 10 --allow docs/ui/exceptions.json --apply
assert_eq "1" "$EXIT" "B: a lane with a new problem: 1"
assert_contains "$ERR" "is covered by forbiddenPaths [docs/ui/**]" "B: the problem is named"
run_fleet lane 10 --allow docs/ui/exceptions.json --unforbid 'docs/ui/**'
assert_eq "0" "$EXIT" "B: the dry run exits 0"
assert_contains "$ERR" "dry run: would change the lane of T1.1 (#10): +docs/ui/exceptions.json unforbid docs/ui/**" "B: the dry run names each change"
assert_empty "$(writes)" "B: the dry run and the refusals write nothing"
run_fleet lane 10 --allow docs/ui/exceptions.json --unforbid 'docs/ui/**' --reason "N3.3 blocker" --apply
assert_eq "0" "$EXIT" "B: --apply exits 0"
assert_contains "$(writes)" "edit-body 10" "B: the body is written"
assert_contains "$(writes)" "comment acme/host 10" "B: a comment is posted"
C=$(node -e "console.log(JSON.stringify(require('$TMP/gh/comments.json')))")
assert_contains "$C" 'allowed: `docs/ui/exceptions.json`' "B: the comment names the allowed path"
assert_contains "$C" 'no longer forbidden: `docs/ui/**`' "B: and the glob no longer forbidden"
assert_contains "$C" 'Reason: N3.3 blocker' "B: and the reason"
assert_contains "$(body_of 10)" $'"docs/ui/exceptions.json"\n  ],' "B: the issue's allowedPaths lists the path"
assert_contains "$(body_of 10)" '"forbiddenPaths": ["CLAUDE.md"],' "B: and its forbiddenPaths drops the glob"

finish
