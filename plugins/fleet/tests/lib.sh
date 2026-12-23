# Shared assertions for the fixture tests. Sourced by *.test.sh, never run alone.
#
# A test script sources this, calls the assert_* helpers, and ends with `finish`.
# Exit 0 means every assertion held; exit 1 means at least one did not.

TESTS_RUN=0
TESTS_FAILED=0

# The user config layer (src/config.js loadUserLayer) is read from
# FLEET_USER_CONFIG, else ~/.config/fleet/defaults.json. Point it at a file that
# cannot exist, so no suite reads the operator's own file. A test that wants a
# user layer sets FLEET_USER_CONFIG for its own command.
export FLEET_USER_CONFIG=/dev/null/fleet-tests-no-user-config.json

_pass() { TESTS_RUN=$((TESTS_RUN + 1)); printf '  ok    %s\n' "$1"; }
_fail() {
  TESTS_RUN=$((TESTS_RUN + 1))
  TESTS_FAILED=$((TESTS_FAILED + 1))
  printf '  FAIL  %s\n' "$1"
  [ -n "${2:-}" ] && printf '        %s\n' "$2"
  return 0
}

# assert_eq <expected> <actual> <label>
assert_eq() {
  if [ "$1" = "$2" ]; then _pass "$3"; else _fail "$3" "expected [$1], got [$2]"; fi
}

# assert_ne <not-expected> <actual> <label>
assert_ne() {
  if [ "$1" != "$2" ]; then _pass "$3"; else _fail "$3" "expected anything but [$1]"; fi
}

# assert_contains <haystack> <needle> <label>
assert_contains() {
  case "$1" in
    *"$2"*) _pass "$3" ;;
    *) _fail "$3" "[$1] does not contain [$2]" ;;
  esac
}

# assert_not_contains <haystack> <needle> <label>
assert_not_contains() {
  case "$1" in
    *"$2"*) _fail "$3" "[$1] unexpectedly contains [$2]" ;;
    *) _pass "$3" ;;
  esac
}

# assert_nonempty <value> <label>
assert_nonempty() {
  if [ -n "$1" ]; then _pass "$2"; else _fail "$2" "value was empty"; fi
}

# assert_empty <value> <label>
assert_empty() {
  if [ -z "$1" ]; then _pass "$2"; else _fail "$2" "expected empty, got [$1]"; fi
}

# assert_file <path> <label>
assert_file() {
  if [ -f "$1" ]; then _pass "$2"; else _fail "$2" "no such file: $1"; fi
}

# wait_for_file <path-or-glob> [timeout_s=15] — poll every 0.1 s until a file
# matches. A launched worker is spawned detached, so the claude stub's files can
# land after `fleet cycle` returns. Returns 1 on timeout; the assertion that
# reads the file then fails on its own terms.
wait_for_file() {
  local i=0 limit=$(( ${2:-15} * 10 ))
  until compgen -G "$1" > /dev/null; do
    [ "$i" -ge "$limit" ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}

# wait_for_count <dir> <pattern> <n> [timeout_s=15] — poll every 0.1 s until at
# least <n> files in <dir> match the glob <pattern>. It waits for "at least", so
# a surplus is left for the count assertion to report. Returns 1 on timeout.
wait_for_count() {
  local i=0 limit=$(( ${4:-15} * 10 ))
  until [ "$(compgen -G "$1/$2" | wc -l)" -ge "$3" ]; do
    [ "$i" -ge "$limit" ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}

# fixture_standards <clone dir> — commit a valid .claude/standards.json in a
# fixture clone, so a launch that requires the manifest takes the real path.
# Before it, commit a .claude/settings.json that enables agentic-work-packages
# from a placeholder marketplace, so an isolated launch (isolateWorkers) is not
# refused hooks-missing. The manifest is the last commit.
# The caller pushes. Silent on success; non-zero on any git failure.
fixture_standards() {
  mkdir -p "$1/.claude" || return 1
  printf '{"enabledPlugins": {"agentic-work-packages@example-market": true}}\n' > "$1/.claude/settings.json" || return 1
  git -C "$1" add .claude/settings.json || return 1
  git -C "$1" commit -q -m "fixture: project settings" || return 1
  printf '{"version": 1, "checks": [{"name": "test", "command": "true"}], "rules": []}\n' > "$1/.claude/standards.json" || return 1
  git -C "$1" add .claude/standards.json || return 1
  git -C "$1" commit -q -m "fixture: standards manifest" || return 1
}

# finish — print the tally and set the script's exit status.
finish() {
  printf '  --- %d checks, %d failed\n' "$TESTS_RUN" "$TESTS_FAILED"
  [ "$TESTS_FAILED" -eq 0 ] || exit 1
  exit 0
}
