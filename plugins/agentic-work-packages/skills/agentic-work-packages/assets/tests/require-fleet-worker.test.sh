#!/usr/bin/env bash
# Fixture test for require-fleet-worker.cjs (X1.6).
#
# The opt-in PreToolUse Edit|Write hook refuses, in a session without
# FLEET_WORKER_ID, a write on a branch that carries a work package lane
# (SCOPE.json), and a write of any SCOPE.json lane file. With the variable set
# it does nothing. The repository is found from the target file, not the
# session's cwd, so a file in another worktree is judged by that worktree's
# branch. A hook that cannot evaluate fails open, and says so.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HOOK_SRC="$(cd ../hooks && pwd -P)/require-fleet-worker.cjs"
assert_file "$HOOK_SRC" "the hook under test exists"

TMPROOT=$(mktemp -d)
trap 'rm -rf "$TMPROOT"' EXIT
TMPROOT=$(cd "$TMPROOT" && pwd -P)   # physical path: git reports physical paths
ERRFILE="$TMPROOT/stderr"

new_repo() { # new_repo <dir> <branch>
  mkdir -p "$1"
  git init -q -b "$2" "$1"
  git -C "$1" config user.email "fixture@example.invalid"
  git -C "$1" config user.name "Fixture"
  printf '# readme\n' > "$1/README.md"
  git -C "$1" add -A
  git -C "$1" commit -qm "fixture"
}

# --- lane repo: branch feat/pkg with .agentic/cells/feat/pkg/SCOPE.json -------
LANE="$TMPROOT/lane"
new_repo "$LANE" development
git -C "$LANE" checkout -q -b feat/pkg
mkdir -p "$LANE/.agentic/cells/feat/pkg" "$LANE/src"
printf '{ "allowedPaths": ["src/**"] }\n' > "$LANE/.agentic/cells/feat/pkg/SCOPE.json"
printf 'x\n' > "$LANE/src/a.ts"
git -C "$LANE" add -A
git -C "$LANE" commit -qm "scope"

# --- a repo whose branch has no SCOPE.json ------------------------------------
PLAIN="$TMPROOT/plain"
new_repo "$PLAIN" development

# --- legacy cell dir and root SCOPE.json --------------------------------------
LEGACY="$TMPROOT/legacy"
new_repo "$LEGACY" feat/old
mkdir -p "$LEGACY/.auto-shop/cells/feat/old"
printf '{}\n' > "$LEGACY/.auto-shop/cells/feat/old/SCOPE.json"
ROOTSCOPE="$TMPROOT/rootscope"
new_repo "$ROOTSCOPE" feat/root
printf '{}\n' > "$ROOTSCOPE/SCOPE.json"

# --- worktrees: main checkout on development, a linked one on feat/wt ---------
MAIN="$TMPROOT/main"
new_repo "$MAIN" development
WT="$TMPROOT/wt"
git -C "$MAIN" worktree add -q -b feat/wt "$WT"
mkdir -p "$WT/.agentic/cells/feat/wt"
printf '{}\n' > "$WT/.agentic/cells/feat/wt/SCOPE.json"

OUTSIDE="$TMPROOT/outside"
mkdir -p "$OUTSIDE"

# run_hook <worker-id|-> <tool> <abs file path> [cwd]  -> sets EXIT, OUT, ERR
# Always invoked from outside every fixture repo.
run_hook() {
  local worker="$1" tool="$2" file="$3" cwd="${4:-$TMPROOT}" json
  json=$(node -e 'process.stdout.write(JSON.stringify({hook_event_name:"PreToolUse",cwd:process.argv[1],tool_name:process.argv[2],tool_input:{file_path:process.argv[3]}}))' "$cwd" "$tool" "$file")
  if [ "$worker" = "-" ]; then
    OUT=$(cd "$TMPROOT" && printf '%s' "$json" | env -u FLEET_WORKER_ID node "$HOOK_SRC" 2>"$ERRFILE")
  else
    OUT=$(cd "$TMPROOT" && printf '%s' "$json" | FLEET_WORKER_ID="$worker" node "$HOOK_SRC" 2>"$ERRFILE")
  fi
  EXIT=$?
  ERR=$(cat "$ERRFILE")
}

# --- AC1: no FLEET_WORKER_ID, an Edit on a branch with a lane -----------------
run_hook - Edit "$LANE/src/a.ts"
assert_eq 2 "$EXIT" "unset · Edit on a lane branch is refused"
assert_contains "$ERR" "src/a.ts" "unset · the refusal names the file"
assert_contains "$ERR" "feat/pkg" "unset · the refusal names the branch"
assert_contains "$ERR" "fleet cycle --apply" "unset · the refusal names fleet cycle --apply"
assert_contains "$ERR" "fleet claim" "unset · the refusal names fleet claim"
assert_contains "$ERR" "require-fleet-worker" "unset · the refusal names the hook"
assert_empty "$OUT" "unset · the refusal writes nothing to stdout"

run_hook - Write "$LANE/README.md"
assert_eq 2 "$EXIT" "unset · Write outside the lane's allowedPaths is refused too"

run_hook - Write "$LANE/src/new/deep/b.ts"
assert_eq 2 "$EXIT" "unset · Write of a new file in a new directory is judged by the nearest existing ancestor"

run_hook - Edit "$LEGACY/README.md"
assert_eq 2 "$EXIT" "unset · a lane in .auto-shop/cells/<branch>/ is honored"
run_hook - Edit "$ROOTSCOPE/README.md"
assert_eq 2 "$EXIT" "unset · a root SCOPE.json is honored"

# --- AC2: no FLEET_WORKER_ID, a write of SCOPE.json on any branch -------------
run_hook - Write "$PLAIN/.agentic/cells/x/SCOPE.json"
assert_eq 2 "$EXIT" "unset · Write of .agentic/cells/x/SCOPE.json on a branch with no lane is refused"
assert_contains "$ERR" ".agentic/cells/x/SCOPE.json" "unset · the SCOPE.json refusal names the file"
assert_contains "$ERR" "development" "unset · the SCOPE.json refusal names the branch"
assert_contains "$ERR" "fleet writes it" "unset · the SCOPE.json refusal says fleet writes it"
run_hook - Write "$PLAIN/.auto-shop/cells/feat/y/SCOPE.json"
assert_eq 2 "$EXIT" "unset · Write of .auto-shop/cells/<b>/SCOPE.json is refused"
run_hook - Write "$PLAIN/SCOPE.json"
assert_eq 2 "$EXIT" "unset · Write of a root SCOPE.json is refused"
run_hook - Edit "$LANE/.agentic/cells/feat/pkg/SCOPE.json"
assert_eq 2 "$EXIT" "unset · Edit of the lane's own SCOPE.json is refused"
assert_contains "$ERR" "fleet writes it" "unset · the lane's own SCOPE.json is a fleet file"
run_hook - Write "$PLAIN/src/SCOPE.json"
assert_eq 0 "$EXIT" "unset · a SCOPE.json elsewhere in the tree is not a lane file"

# --- AC3: with FLEET_WORKER_ID both pass; the unaffected cases pass -----------
run_hook c Edit "$LANE/src/a.ts"
assert_eq 0 "$EXIT" "set   · Edit on a lane branch passes"
assert_empty "$ERR" "set   · the pass is silent"
run_hook c Write "$PLAIN/.agentic/cells/x/SCOPE.json"
assert_eq 0 "$EXIT" "set   · Write of a SCOPE.json passes"

run_hook - Write "$PLAIN/README.md"
assert_eq 0 "$EXIT" "unset · Write on a branch with no SCOPE.json passes"
assert_empty "$ERR" "unset · that pass is silent"
run_hook - Write "$OUTSIDE/notes.md"
assert_eq 0 "$EXIT" "unset · Write outside any repo passes"
assert_empty "$ERR" "unset · that pass is silent"
run_hook - Write "$OUTSIDE/no/such/dir/SCOPE.json"
assert_eq 0 "$EXIT" "unset · a SCOPE.json outside any repo passes"

run_hook "" Edit "$LANE/src/a.ts"
assert_eq 2 "$EXIT" "an empty FLEET_WORKER_ID is not a worker session"

# --- AC4: the file's worktree decides, not the session cwd --------------------
run_hook - Edit "$WT/README.md" "$MAIN"
assert_eq 2 "$EXIT" "worktree · a file in a lane worktree is refused from a cwd in the main checkout"
assert_contains "$ERR" "feat/wt" "worktree · the refusal names the worktree's branch"
run_hook - Edit "$MAIN/README.md" "$WT"
assert_eq 0 "$EXIT" "worktree · a file in the main checkout passes from a cwd in the lane worktree"
run_hook - Write "$WT/src/new.ts" "$MAIN"
assert_eq 2 "$EXIT" "worktree · a new file in the lane worktree is refused"

# a relative path resolves against the event's cwd
run_hook - Edit "src/a.ts" "$LANE"
assert_eq 2 "$EXIT" "a relative file_path resolves against the event cwd"

# --- review: symlinks, odd names, inherited git env ---------------------------
ln -s "$WT/README.md" "$PLAIN/link-to-lane.md"
run_hook - Edit "$PLAIN/link-to-lane.md"
assert_eq 2 "$EXIT" "review · a symlink into a lane worktree is judged by its target"
mkdir -p "$PLAIN/.agentic/cells/feat/x"
printf '{}\n' > "$PLAIN/.agentic/cells/feat/x/SCOPE.json"
ln -s "$PLAIN/.agentic/cells/feat/x/SCOPE.json" "$PLAIN/notes.json"
run_hook - Write "$PLAIN/notes.json"
assert_eq 2 "$EXIT" "review · a symlink to a lane file is a lane-file write"
run_hook - Write "$PLAIN/.agentic/cells/feat/x/scope.json"
assert_eq 2 "$EXIT" "review · a lane file is matched case-insensitively"
run_hook - Write "$LANE/..notes"
assert_eq 2 "$EXIT" "review · a name starting with two dots is inside the repo"
json=$(node -e 'process.stdout.write(JSON.stringify({cwd:process.argv[1],tool_name:"Edit",tool_input:{file_path:process.argv[2]}}))' "$MAIN" "$WT/README.md")
OUT=$(cd "$TMPROOT" && printf '%s' "$json" | env -u FLEET_WORKER_ID GIT_DIR="$MAIN/.git" GIT_WORK_TREE="$MAIN" node "$HOOK_SRC" 2>"$ERRFILE"); EXIT=$?
assert_eq 2 "$EXIT" "review · an inherited GIT_DIR does not decide the file's repository"

# a git that cannot run is loud, not a silent "outside any repo"
NOGIT="$TMPROOT/nogit-bin"
mkdir -p "$NOGIT"
ln -s "$(command -v node)" "$NOGIT/node"
json=$(node -e 'process.stdout.write(JSON.stringify({tool_name:"Edit",tool_input:{file_path:process.argv[1]}}))' "$LANE/src/a.ts")
OUT=$(cd "$TMPROOT" && printf '%s' "$json" | env -u FLEET_WORKER_ID PATH="$NOGIT" "$NOGIT/node" "$HOOK_SRC" 2>"$ERRFILE"); EXIT=$?
ERR=$(cat "$ERRFILE")
assert_eq 0 "$EXIT" "review · no git on PATH fails open"
assert_contains "$ERR" "require-fleet-worker" "review · no git on PATH is reported on stderr"
run_hook - Write "$LANE/.git/hooks/pre-commit"
assert_eq 0 "$EXIT" "review · a path inside .git fails open"
assert_contains "$ERR" "require-fleet-worker" "review · a path inside .git is reported on stderr"

# --- fail open, and loud ------------------------------------------------------
OUT=$(cd "$TMPROOT" && printf 'not json' | env -u FLEET_WORKER_ID node "$HOOK_SRC" 2>"$ERRFILE"); EXIT=$?
ERR=$(cat "$ERRFILE")
assert_eq 0 "$EXIT" "malformed hook input fails open"
assert_contains "$ERR" "require-fleet-worker" "malformed hook input is reported on stderr"
assert_eq 1 "$(printf '%s\n' "$ERR" | wc -l | tr -d ' ')" "the fail-open notice is one stderr line"

OUT=$(cd "$TMPROOT" && printf '{"tool_input":{}}' | env -u FLEET_WORKER_ID node "$HOOK_SRC" 2>"$ERRFILE"); EXIT=$?
assert_eq 0 "$EXIT" "an event with no file_path passes"

# --- the control header -------------------------------------------------------
HEADER=$(sed -n '1,/^ \*\//p' "$HOOK_SRC")
assert_not_contains "$HEADER" "process.stdin" "the control header range ends at the comment"
assert_contains "$HEADER" "Default:" "the control header states the default"
assert_contains "$HEADER" "Fail posture:" "the control header states the fail posture"
assert_contains "$HEADER" "Residue" "the control header states the residue"
assert_contains "$HEADER" "NotebookEdit" "the residue names NotebookEdit"
assert_contains "$HEADER" "MCP" "the residue names MCP tools"
assert_contains "$HEADER" "Bash" "the residue names Bash writes"

# --- wiring: opt-in only ------------------------------------------------------
if node -e '
  const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const pre = (s.hooks && s.hooks.PreToolUse) || [];
  const ok = pre.some(e => e.matcher === "Edit|Write" &&
    (e.hooks || []).some(h => (h.command || "").includes("require-fleet-worker.cjs")));
  process.exit(ok ? 0 : 1);
' ../settings-snippet-optional.json; then
  _pass "settings-snippet-optional.json wires PreToolUse Edit|Write to require-fleet-worker.cjs"
else
  _fail "settings-snippet-optional.json wires PreToolUse Edit|Write to require-fleet-worker.cjs" "no such matcher"
fi

for f in ../../../../hooks/hooks.json ../settings-snippet.json; do
  if grep -q "require-fleet-worker" "$f"; then
    _fail "$(basename "$f") does not wire require-fleet-worker.cjs (it is opt-in)" "found in $f"
  else
    _pass "$(basename "$f") does not wire require-fleet-worker.cjs (it is opt-in)"
  fi
done

if diff -q "$HOOK_SRC" ../../../../hooks/require-fleet-worker.cjs >/dev/null 2>&1; then
  _pass "the plugin and asset copies of the hook are byte-identical"
else
  _fail "the plugin and asset copies of the hook are byte-identical" "they differ"
fi

finish
