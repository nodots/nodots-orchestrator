#!/usr/bin/env bash
# Every hook runs in a target repo whose package.json sets "type": "module".
#
# Node loads a .js file there as an ES module, where require does not exist.
# The hooks ship as .cjs, which Node loads as CommonJS in any repo. Each hook is
# installed under .claude/hooks/ of such a repo and run: none may fail on
# require, and none may exit 1. A copy renamed .js must fail open (exit 0, one
# stderr line). require-handoff holds a fleet worker and allows any other
# session on a branch no SCOPE.json governs.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HOOKS="$(cd ../hooks && pwd -P)"

TMPROOT=$(mktemp -d)
trap 'rm -rf "$TMPROOT"' EXIT
TMPROOT=$(cd "$TMPROOT" && pwd -P)

REPO="$TMPROOT/repo"
mkdir -p "$REPO/.claude/hooks"
git -C "$REPO" init -q -b main
git -C "$REPO" config user.name test
git -C "$REPO" config user.email test@example.invalid
printf '{ "name": "esm-target", "type": "module" }\n' > "$REPO/package.json"
printf '# readme\n' > "$REPO/README.md"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m init
git -C "$REPO" checkout -q -b feat/other-tool
printf 'change\n' >> "$REPO/README.md"
cp "$HOOKS"/*.cjs "$REPO/.claude/hooks/"

STOP="{\"hook_event_name\":\"Stop\",\"stop_hook_active\":false,\"cwd\":\"$REPO\"}"
BASH_EVENT="{\"hook_event_name\":\"PreToolUse\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"ls\"},\"cwd\":\"$REPO\"}"
WRITE_EVENT="{\"hook_event_name\":\"PreToolUse\",\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$REPO/README.md\",\"content\":\"x\"},\"cwd\":\"$REPO\"}"

# run_hook <file> <stdin> [env...] -> sets EXIT, OUT, ERR. Runs from the repo,
# with FLEET_WORKER_ID unset unless an env assignment sets it.
run_hook() {
  local file=$1 input=$2
  shift 2
  OUT=$(cd "$REPO" && env -u FLEET_WORKER_ID CLAUDE_PROJECT_DIR="$REPO" "$@" node "$file" <<<"$input" 2>"$TMPROOT/stderr")
  EXIT=$?
  ERR=$(cat "$TMPROOT/stderr")
}

input_for() {
  case "$1" in
    require-handoff) printf '%s' "$STOP" ;;
    require-fleet-worker) printf '%s' "$WRITE_EVENT" ;;
    *) printf '%s' "$BASH_EVENT" ;;
  esac
}

for f in "$REPO"/.claude/hooks/*.cjs; do
  name=$(basename "$f" .cjs)
  run_hook "$f" "$(input_for "$name")" FLEET_WORKER_ID=w1
  assert_ne 1 "$EXIT" "$name.cjs does not exit 1 in a \"type\": \"module\" repo"
  assert_not_contains "$ERR" "require is not defined" "$name.cjs loads as CommonJS"
  assert_not_contains "$ERR" "loaded as an ES module" "$name.cjs does not take the ES module guard"
done

# require-handoff: a fleet worker on a dirty branch with no HANDOFF.md is held.
run_hook "$REPO/.claude/hooks/require-handoff.cjs" "$STOP" FLEET_WORKER_ID=w1
assert_eq 0 "$EXIT" "require-handoff exits 0 for a fleet worker"
assert_contains "$OUT" '"decision":"block"' "require-handoff blocks a fleet worker with no written state"

# Another tool's session: no FLEET_WORKER_ID, no SCOPE.json for the branch.
run_hook "$REPO/.claude/hooks/require-handoff.cjs" "$STOP"
assert_eq 0 "$EXIT" "require-handoff exits 0 for a session that is not a fleet worker"
assert_empty "$OUT" "require-handoff allows the stop of a session that is not a fleet worker"

# The same session on a branch a SCOPE.json governs is held.
CELL="$REPO/.agentic/cells/feat/other-tool"
mkdir -p "$CELL"
printf '{ "allowedPaths": ["README.md"], "forbiddenPaths": [] }\n' > "$CELL/SCOPE.json"
run_hook "$REPO/.claude/hooks/require-handoff.cjs" "$STOP"
assert_contains "$OUT" '"decision":"block"' "require-handoff blocks a branch a SCOPE.json governs"
rm -rf "$REPO/.agentic"

# A copy renamed .js loads as an ES module: it fails open, and says so.
for f in "$REPO"/.claude/hooks/*.cjs; do
  name=$(basename "$f" .cjs)
  cp "$f" "$REPO/.claude/hooks/$name.js"
  run_hook "$REPO/.claude/hooks/$name.js" "$(input_for "$name")" FLEET_WORKER_ID=w1
  assert_eq 0 "$EXIT" "$name.js exits 0 when loaded as an ES module"
  assert_contains "$ERR" "$name: loaded as an ES module" "$name.js names itself and the cause on stderr"
  assert_empty "$OUT" "$name.js prints nothing on stdout when loaded as an ES module"
done

finish
