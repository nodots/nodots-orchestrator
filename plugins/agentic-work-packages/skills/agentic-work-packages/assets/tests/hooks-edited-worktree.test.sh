#!/usr/bin/env bash
# enforce-scope.cjs and require-handoff.cjs judge the worktree being edited.
#
# A hook copy in a main checkout, run from there, judges an Edit or Write by
# the linked worktree that owns the edited file: its branch and its
# SCOPE.json. A Write into a directory that does not exist yet is judged by the
# nearest existing directory. With no cwd in the event, require-handoff judges
# the process's cwd before the hook's own location.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HOOKS="$(cd ../hooks && pwd -P)"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

MAIN="$TMP/main"; WT="$TMP/wt"; BR=feat/t-fixture
git init -q -b main "$MAIN"
git -C "$MAIN" config user.email fixture@example.invalid; git -C "$MAIN" config user.name Fixture
printf 'base\n' > "$MAIN/README.md"
mkdir -p "$MAIN/.claude/hooks"; cp "$HOOKS/enforce-scope.cjs" "$HOOKS/require-handoff.cjs" "$MAIN/.claude/hooks/"
git -C "$MAIN" add -A && git -C "$MAIN" commit -qm base
git -C "$MAIN" worktree add -q -b "$BR" "$WT"
mkdir -p "$WT/.agentic/cells/$BR"
printf '{"allowedPaths":["src/**"],"forbiddenPaths":["src/secret/**"]}' > "$WT/.agentic/cells/$BR/SCOPE.json"

# edit <file> <run-from> [event cwd]: the hook's exit status
edit() {
  local ev; ev=$(node -e 'const [f,c]=process.argv.slice(1);const e={hook_event_name:"PreToolUse",tool_name:"Edit",tool_input:{file_path:f}};if(c)e.cwd=c;console.log(JSON.stringify(e))' "$1" "${3:-}")
  (cd "$2" && printf '%s' "$ev" | node "$MAIN/.claude/hooks/enforce-scope.cjs" >/dev/null 2>"$TMP/err"); echo $?
}
assert_eq 0 "$(edit "$WT/src/a.ts" "$MAIN")" "an in-lane edit in the worktree, run from main, is allowed"
assert_eq 2 "$(edit "$WT/docs/a.md" "$MAIN")" "an out-of-lane edit in the worktree, run from main, is refused"
assert_contains "$(cat "$TMP/err")" "Scope violation" "the refusal names the scope violation"
assert_eq 2 "$(edit "$WT/docs/a.md" "$MAIN" "$MAIN")" "the refusal holds when the event cwd is main"
assert_eq 2 "$(edit "$WT/src/secret/k.ts" "$MAIN")" "a forbidden path in the worktree is refused"
assert_eq 2 "$(edit "$WT/newdir/deep/a.ts" "$MAIN")" "a Write into a new directory outside the lane is refused"
assert_eq 0 "$(edit "$WT/src/newdir/a.ts" "$MAIN")" "a Write into a new directory in the lane is allowed"
assert_eq 0 "$(edit "$WT/HANDOFF.md" "$MAIN")" "HANDOFF.md stays writable"
assert_eq 2 "$(edit "$WT/docs/a.md" "$WT")" "run from the worktree, the verdict is the same"
assert_eq 0 "$(edit "$MAIN/docs/a.md" "$MAIN")" "the main checkout, with no SCOPE.json, is unrestricted"

# handoff <run-from> [event cwd]: stdout of the Stop hook
handoff() {
  local ev; ev=$(node -e 'const c=process.argv[1];const e={hook_event_name:"Stop"};if(c)e.cwd=c;console.log(JSON.stringify(e))' "${2:-}")
  (cd "$1" && printf '%s' "$ev" | node "$MAIN/.claude/hooks/require-handoff.cjs" 2>/dev/null)
}
mkdir -p "$WT/src"; printf 'x\n' > "$WT/src/a.txt"
assert_contains "$(handoff "$MAIN" "$WT")" '"decision":"block"' "Stop judges the event cwd worktree, not the hook location"
assert_contains "$(handoff "$WT")" '"decision":"block"' "with no event cwd, Stop judges the process cwd"
printf '# Handoff\n\n## Plan check\n\nPackage issue still matches: yes\n' > "$WT/HANDOFF.md"
assert_empty "$(handoff "$MAIN" "$WT")" "a HANDOFF.md with a Plan check allows the stop"

finish
