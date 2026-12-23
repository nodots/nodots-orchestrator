#!/usr/bin/env bash
# Fixture test for scripts/select-tests.sh: changed paths map to tests by area.
set -uo pipefail
cd "$(dirname "$0")"
. ../../plugins/fleet/tests/lib.sh

ROOT="$(cd ../.. && pwd -P)"
SEL="$ROOT/scripts/select-tests.sh"
ASSETS=plugins/agentic-work-packages/skills/agentic-work-packages/assets
assert_file "$SEL" "select-tests.sh exists"

sel() { printf '%s\n' "$@" | bash "$SEL"; }
count() { local n; n=$(cd "$ROOT" && ls $1 | wc -l); echo $((n)); }
FLEET_N=$(count 'plugins/fleet/tests/*.test.sh')
AWP_N=$(count "$ASSETS/tests/*.test.sh")
SCRIPTS_N=$(count 'scripts/tests/*.test.sh')

# A changed test runs itself, and nothing else.
assert_eq "test plugins/fleet/tests/gate-nv0.test.sh" "$(sel plugins/fleet/tests/gate-nv0.test.sh)" "a changed fleet test runs itself"
assert_eq "test scripts/tests/review-md.test.sh" "$(sel scripts/tests/review-md.test.sh)" "a changed scripts test runs itself"
assert_empty "$(sel plugins/fleet/tests/no-such.test.sh)" "a deleted test runs nothing"

# Docs outside the plugin assets run nothing.
assert_empty "$(sel CLAUDE.md docs/developer-guide.md plugins/fleet/README.md)" "docs run nothing"
assert_empty "$(sel .claude/settings.json .agentic/cells/x/HANDOFF.md .gitignore .gitleaks.toml)" ".claude, .agentic, .gitignore, .gitleaks.toml run nothing"

# Areas.
OUT=$(sel plugins/fleet/src/notify.js)
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c '^test plugins/fleet/tests/')" "fleet src runs every fleet test"
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c .)" "fleet src runs nothing else"
assert_eq "ui" "$(sel plugins/fleet/ui/src/views/Workers.jsx)" "fleet ui runs the ui stage alone"
OUT=$(sel plugins/fleet/src/ui/routes/config.js)
assert_contains "$OUT" "ui" "the ui server runs the ui stage"
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c '^test plugins/fleet/tests/')" "and every fleet test"
OUT=$(sel plugins/agentic-work-packages/hooks/enforce-scope.cjs)
assert_eq "$((AWP_N + FLEET_N))" "$(printf '%s\n' "$OUT" | grep -c '^test ')" "a plugin hook runs the plugin's and fleet's tests"
OUT=$(sel "$ASSETS/worker-contract.md")
assert_eq "$((AWP_N + FLEET_N))" "$(printf '%s\n' "$OUT" | grep -c '^test ')" "an asset .md runs the plugin's and fleet's tests"
OUT=$(sel scripts/check-syntax.sh .github/workflows/ci.yml)
assert_eq "$SCRIPTS_N" "$(printf '%s\n' "$OUT" | grep -c '^test scripts/tests/')" "scripts and .github run the scripts tests"
assert_eq "evals" "$(sel evals/run.js)" "evals runs the eval tests"
PJ=$'test plugins/fleet/tests/config.test.sh\ntest plugins/fleet/tests/install.test.sh'
assert_eq "$PJ" "$(sel plugins/fleet/.claude-plugin/plugin.json)" "fleet's plugin.json runs the install and config tests"
assert_eq "$PJ" "$(sel plugins/agentic-work-packages/.claude-plugin/plugin.json)" "the plugin's plugin.json runs the install and config tests"

# Unknown paths run everything; output is unique.
assert_contains "$(sel package.json)" "all" "a path no rule covers runs everything"
assert_eq "1" "$(sel evals/a.js evals/b.js | grep -c .)" "selections are unique"
assert_empty "$(printf '' | bash "$SEL")" "no changed file selects nothing"

finish
