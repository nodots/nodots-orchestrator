#!/usr/bin/env bash
# The one test command. CI runs it, and so should you: bash scripts/test.sh
# Exits 0 when every check holds, non-zero on any failure.
#
# 1. The plugin hooks and their manual-install copies are byte-identical.
# 2. The installed worker hooks (.claude/hooks/) and contract (.claude/worker-contract.md)
#    are byte-identical to the plugin's. enforce-scope.cjs and require-handoff.cjs must be
#    installed; any other plugin hook that is installed must match too.
# 2b. The installed standards workflow, runner and validator (.github/) are byte-identical
#    to their assets.
# 3. Every .js and .sh under plugins/ parses (scripts/check-syntax.sh).
# 4. No changed file holds a private-key header or token (scripts/check-credentials.sh).
# 5. Every fixture test (*.test.sh) passes. A glob that matches nothing fails.
# 6. The UI package (plugins/fleet/ui) installs (with Playwright Chromium), lints, passes its unit tests, builds
#    to a temp directory and passes its Playwright e2e tests. Skipped when absent, and
#    in a run nested inside another scripts/test.sh run (FLEET_TEST_SH_NESTED is set):
#    scripts/tests/v0-gate.test.sh runs this script in copies of the tree, and the
#    outer run already covers the UI.
# 7. Every eval test (evals/tests/*.test.js, evals/gates/*.test.js) passes under node.
#    A glob that matches nothing fails. These tests stub the model; none may call one.
# 8. No test leaves a process or a tmux socket behind (T0.2). Stages 5-7 run under a
#    per-run root, /tmp/fts.XXXXXX, every run nested or not making its own, with
#    TMUX_TMPDIR=<root>/tmux and FLEET_TEST_PIDDIR=<root>/pids exported. After
#    each test, a registered pid still alive or a file under <root>/tmux is named
#    (`FAIL  <test> left process <pid> running: <command>`, `FAIL  <test> left
#    tmux socket <path>`), killed, and fails the run. The root is removed on exit.
#
# --changed runs stages 1-4, then the tests for the files changed against BASE_REF
#    (default origin/development; merge base to HEAD, plus untracked files), as
#    scripts/select-tests.sh maps them by area. A path no rule covers runs every
#    stage. The standards manifest runs this form on each pull request.
#
# REPO_ROOT overrides the tree under test; scripts/tests/test-sh.test.sh uses it.
# TEST_SH_STOP_AFTER=static runs stages 1-4 only, then prints ALL PASS or FAILED and
# exits as usual; scripts/tests/v0-gate.test.sh sets it for its seeded copies, whose
# defects the static stages catch. Unset or empty runs every stage; any other value
# exits 2 before any stage runs.
set -uo pipefail
shopt -s nullglob

stop_after=${TEST_SH_STOP_AFTER:-}
case "$stop_after" in
  ""|static) ;;
  *) echo "FAIL  TEST_SH_STOP_AFTER=$stop_after: the only value is static"; exit 2 ;;
esac

changed=
for arg in "$@"; do
  case "$arg" in
    --changed) changed=1 ;;
    *) echo "FAIL  unknown argument $arg: the only argument is --changed"; exit 2 ;;
  esac
done

SELF_DIR="$(cd "$(dirname "$0")" && pwd -P)"
REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd -P)}"
cd "$REPO_ROOT" || exit 1

AWP=plugins/agentic-work-packages
ASSETS=$AWP/skills/agentic-work-packages/assets
status=0
# Read before exporting: set here means this run is nested in another one.
nested=${FLEET_TEST_SH_NESTED:-}
export FLEET_TEST_SH_NESTED=1

echo "=== hook copies are byte-identical ==="
hooks=("$AWP"/hooks/*.cjs)
if [ ${#hooks[@]} -eq 0 ]; then
  echo "FAIL  No plugin hooks found - the glob matched nothing."
  status=1
fi
for h in "${hooks[@]}"; do
  name=$(basename "$h")
  if [ ! -f "$ASSETS/hooks/$name" ]; then
    echo "FAIL  Missing manual-install copy: $ASSETS/hooks/$name"
    status=1
  elif diff "$h" "$ASSETS/hooks/$name"; then
    echo "PASS  $name"
  else
    echo "FAIL  $name differs from $ASSETS/hooks/$name"
    status=1
  fi
done

echo "=== installed worker hooks and contract match the plugin copies ==="
# The worker hooks must be installed. Any other plugin hook that is installed must match too.
required_hooks=" enforce-scope.cjs require-handoff.cjs "
for h in "${hooks[@]}"; do
  name=$(basename "$h")
  if [ ! -f ".claude/hooks/$name" ]; then
    case "$required_hooks" in
      *" $name "*) echo "FAIL  Missing installed hook: .claude/hooks/$name"; status=1 ;;
    esac
  elif diff ".claude/hooks/$name" "$h"; then
    echo "PASS  .claude/hooks/$name"
  else
    echo "FAIL  .claude/hooks/$name differs from $h"
    status=1
  fi
done
for name in $required_hooks; do
  if [ ! -f "$AWP/hooks/$name" ]; then
    echo "FAIL  Missing plugin hook: $AWP/hooks/$name"
    status=1
  fi
done
if [ ! -f .claude/worker-contract.md ]; then
  echo "FAIL  Missing installed contract: .claude/worker-contract.md"
  status=1
elif diff .claude/worker-contract.md "$ASSETS/worker-contract.md"; then
  echo "PASS  .claude/worker-contract.md"
else
  echo "FAIL  .claude/worker-contract.md differs from $ASSETS/worker-contract.md"
  status=1
fi

echo "=== installed standards workflow and scripts match the assets ==="
for pair in \
  ".github/workflows/standards-checks.yml:$ASSETS/workflows/standards-checks.yml" \
  ".github/standards/run-checks.js:$ASSETS/scripts/run-checks.js" \
  ".github/standards/check-standards.js:$ASSETS/scripts/check-standards.js"; do
  installed=${pair%%:*}
  asset=${pair#*:}
  if [ ! -f "$installed" ]; then
    echo "FAIL  Missing installed copy: $installed"
    status=1
  elif [ ! -f "$asset" ]; then
    echo "FAIL  Missing asset: $asset"
    status=1
  elif diff "$installed" "$asset"; then
    echo "PASS  $installed"
  else
    echo "FAIL  $installed differs from $asset"
    status=1
  fi
done

echo "=== syntax (parse check, not a style lint) ==="
if ! REPO_ROOT="$REPO_ROOT" bash "$SELF_DIR/check-syntax.sh"; then status=1; fi

echo "=== credentials in changed files ==="
if ! REPO_ROOT="$REPO_ROOT" bash "$SELF_DIR/check-credentials.sh"; then status=1; fi

if [ "$stop_after" = static ]; then
  echo "STOPPED after static stages (TEST_SH_STOP_AFTER=static)"
  if [ $status -eq 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
  exit $status
fi

# --- with --changed, the tests for the changed files ---
tests=("$ASSETS"/tests/*.test.sh plugins/fleet/tests/*.test.sh scripts/tests/*.test.sh)
run_ui=1
run_evals=1
if [ -n "$changed" ]; then
  BASE_REF="${BASE_REF:-origin/development}"
  if ! base=$(git merge-base "$BASE_REF" HEAD 2> /dev/null); then
    echo "FAIL  --changed: cannot resolve a merge base with '$BASE_REF'. Fetch it or set BASE_REF."
    exit 1
  fi
  changed_files=$({ git diff --name-only "$base"; git ls-files --others --exclude-standard; } | sort -u)
  selection=$(printf '%s\n' "$changed_files" | REPO_ROOT="$REPO_ROOT" bash "$SELF_DIR/select-tests.sh")
  echo "=== changed against $BASE_REF: $(printf '%s\n' "$changed_files" | grep -c .) file(s) ==="
  if printf '%s\n' "$selection" | grep -qx all; then
    echo "a changed path maps to no area: every stage runs"
  else
    tests=()
    while IFS= read -r t; do [ -n "$t" ] && tests+=("$t"); done < <(printf '%s\n' "$selection" | sed -n 's/^test //p')
    printf '%s\n' "$selection" | grep -qx ui || run_ui=
    printf '%s\n' "$selection" | grep -qx evals || run_evals=
    echo "selected: ${#tests[@]} fixture test(s), ui ${run_ui:+yes}${run_ui:-no}, evals ${run_evals:+yes}${run_evals:-no}"
    if [ ${#tests[@]} -eq 0 ] && [ -z "$run_ui" ] && [ -z "$run_evals" ]; then
      echo "no test maps to the changed files"
      if [ $status -eq 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
      exit $status
    fi
  fi
fi

# --- the per-run root and the leak check (T0.2) ---
# One root per run, nested runs included, under /tmp so a tmux socket path in it
# stays inside the 104-byte macOS limit. Every test's tmux socket lands in
# <root>/tmux (TMUX_TMPDIR). A test registers each process it starts as a file
# <root>/pids/<pid> holding `ps -o lstart= -p <pid>`, so a reused pid is not
# taken for it. After every test the check names, kills and fails on each
# registered process still alive and each file left under <root>/tmux. It
# matches nothing outside the root: no other run's processes, no live fleet's.
RUN_ROOT=$(mktemp -d /tmp/fts.XXXXXX) || { echo "FAIL  cannot create the run root under /tmp"; exit 1; }
mkdir -p "$RUN_ROOT/tmux" "$RUN_ROOT/pids" || { echo "FAIL  cannot populate the run root $RUN_ROOT"; rm -rf "$RUN_ROOT"; exit 1; }
export TMUX_TMPDIR="$RUN_ROOT/tmux" FLEET_TEST_PIDDIR="$RUN_ROOT/pids"
echo "run root: $RUN_ROOT"

# registered_live <pid file> — its pid runs, is not a zombie, and started when registered.
registered_live() {
  local pid=${1##*/} want st
  st=$(ps -o stat= -p "$pid" 2> /dev/null)
  st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ] || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "$pid" 2> /dev/null)" = "$want" ]
}

# leak_check <label> — after a test: fail on, name and kill what it left.
leak_check() {
  local label=$1 f pid i live=() sock
  for f in "$FLEET_TEST_PIDDIR"/*; do
    pid=${f##*/}
    case $pid in ''|*[!0-9]*) rm -f "$f"; continue ;; esac
    if registered_live "$f"; then live+=("$f"); else rm -f "$f"; fi
  done
  # A process the test ended may still be on its way out: settle for up to 2 s.
  i=0
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 20 ]; do
    sleep 0.1; i=$((i + 1))
    local still=()
    for f in "${live[@]}"; do if registered_live "$f"; then still+=("$f"); else rm -f "$f"; fi; done
    live=(${still[@]+"${still[@]}"})
  done
  for f in ${live[@]+"${live[@]}"}; do
    pid=${f##*/}
    echo "FAIL  $label left process $pid running: $(ps -o command= -p "$pid" 2> /dev/null)"
    kill -TERM "$pid" 2> /dev/null
    status=1
  done
  i=0
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 30 ]; do
    local still=()
    for f in "${live[@]}"; do if registered_live "$f"; then still+=("$f"); else rm -f "$f"; fi; done
    live=(${still[@]+"${still[@]}"})
    [ ${#live[@]} -gt 0 ] && sleep 0.1
    i=$((i + 1))
  done
  for f in ${live[@]+"${live[@]}"}; do
    echo "      process ${f##*/} outlived SIGTERM by 3 s; sending SIGKILL"
    kill -KILL "${f##*/}" 2> /dev/null
    rm -f "$f"
  done
  while IFS= read -r sock; do
    echo "FAIL  $label left tmux socket $sock"
    command -v tmux > /dev/null 2>&1 && env -u TMUX tmux -S "$sock" kill-server > /dev/null 2>&1
    rm -f "$sock"
    status=1
  done < <(find "$TMUX_TMPDIR" -mindepth 1 ! -type d 2> /dev/null)
}
# On any exit, interrupted or not, reap what is left and remove the root.
trap 'leak_check "the run" > /dev/null; rm -rf "$RUN_ROOT"' EXIT

echo "=== fixture tests ==="
if [ -n "$changed" ] && [ ${#tests[@]} -eq 0 ]; then
  echo "SKIP  no changed file maps to a fixture test"
elif [ ${#tests[@]} -eq 0 ]; then
  echo "FAIL  No fixture tests found - the glob matched nothing."
  exit 1
fi
for t in "${tests[@]}"; do
  out=$(bash "$t" 2>&1)
  rc=$?
  summary=$(printf '%s\n' "$out" | grep -E -- '--- [0-9]+ checks' | tail -n 1 | sed 's/^ *//')
  if [ $rc -eq 0 ]; then
    echo "PASS  $t  ${summary:-(no tally printed)}"
  else
    echo "FAIL  $t  ${summary:-(no tally printed)}"
    printf '%s\n' "$out" | sed 's/^/      /'
    status=1
  fi
  leak_check "$t"
done

echo "=== ui (plugins/fleet/ui: npm ci, lint, unit tests, build, e2e) ==="
UI=plugins/fleet/ui
if [ -z "$run_ui" ]; then
  echo "SKIP  ui: no changed file maps to $UI"
elif [ ! -d "$UI" ]; then
  echo "SKIP  $UI/ absent"
elif [ -n "$nested" ]; then
  echo "SKIP  ui: nested scripts/test.sh run; the outer run covers $UI"
else
  ui_out_dir=$(mktemp -d)
  # ui_step <name> <npm args...> — run one npm step; on failure, print its output.
  ui_step() {
    local name=$1 out rc
    shift
    out=$(npm --prefix "$UI" "$@" 2>&1)
    rc=$?
    if [ $rc -eq 0 ]; then
      echo "PASS  ui: $name"
    else
      echo "FAIL  ui: $name (npm --prefix $UI $*, exit $rc)"
      printf '%s\n' "$out" | sed 's/^/      /'
      status=1
    fi
    return $rc
  }
  # npm ci failing leaves no node_modules; the later steps would only repeat the failure.
  if ui_step ci ci; then
    # The e2e step needs Chromium. Install it here: the standards workflow runs this
    # script with no install step of its own. It does nothing when the browser is
    # already cached.
    ui_step browsers exec -- playwright install chromium
    ui_step lint run lint
    ui_step test test
    FLEET_UI_OUT="$ui_out_dir" ui_step build run build
    ui_step e2e run e2e
  fi
  rm -rf "$ui_out_dir"
  leak_check "ui"
fi

echo "=== eval tests (node, no model calls) ==="
[ -n "$run_evals" ] || echo "SKIP  no changed file maps to the eval tests"
for dir in ${run_evals:+evals/tests evals/gates}; do
  evals=("$dir"/*.test.js)
  if [ ${#evals[@]} -eq 0 ]; then
    echo "FAIL  No eval tests found in $dir - the glob matched nothing."
    status=1
    continue
  fi
  for t in "${evals[@]}"; do
    out=$(node "$t" 2>&1)
    rc=$?
    summary=$(printf '%s\n' "$out" | grep -E -- '--- [0-9]+ checks' | tail -n 1 | sed 's/^ *//')
    if [ $rc -eq 0 ]; then
      echo "PASS  $t  ${summary:-(no tally printed)}"
    else
      echo "FAIL  $t  ${summary:-(no tally printed)}"
      printf '%s\n' "$out" | sed 's/^/      /'
      status=1
    fi
    leak_check "$t"
  done
done

if [ $status -eq 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
exit $status
