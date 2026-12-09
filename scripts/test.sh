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

echo "=== fixture tests ==="
tests=("$ASSETS"/tests/*.test.sh plugins/fleet/tests/*.test.sh scripts/tests/*.test.sh)
if [ ${#tests[@]} -eq 0 ]; then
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
done

echo "=== ui (plugins/fleet/ui: npm ci, lint, unit tests, build, e2e) ==="
UI=plugins/fleet/ui
if [ ! -d "$UI" ]; then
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
    # The e2e step needs Chromium. Install it here, not only in ci.yml: the standards
    # workflow runs this script too, with no install step of its own. It does nothing
    # when the browser is already cached.
    ui_step browsers exec -- playwright install chromium
    ui_step lint run lint
    ui_step test test
    FLEET_UI_OUT="$ui_out_dir" ui_step build run build
    ui_step e2e run e2e
  fi
  rm -rf "$ui_out_dir"
fi

echo "=== eval tests (node, no model calls) ==="
for dir in evals/tests evals/gates; do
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
  done
done

if [ $status -eq 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
exit $status
