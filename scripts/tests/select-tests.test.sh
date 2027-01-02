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

# A changed test runs itself, and nothing else.
assert_eq "test plugins/fleet/tests/gate-nv0.test.sh" "$(sel plugins/fleet/tests/gate-nv0.test.sh)" "a changed fleet test runs itself"
assert_eq "test scripts/tests/review-md.test.sh" "$(sel scripts/tests/review-md.test.sh)" "a changed scripts test runs itself"
assert_empty "$(sel plugins/fleet/tests/no-such.test.sh)" "a deleted test runs nothing"

# Docs outside the plugin assets run nothing.
assert_empty "$(sel docs/developer-guide.md plugins/fleet/README.md)" "docs no test names run nothing"
assert_empty "$(sel .claude/settings.json .agentic/cells/x/HANDOFF.md .gitignore .gitleaks.toml | grep -v '^test scripts/tests/')" ".claude, .agentic, .gitignore, .gitleaks.toml run no area and not all"

# Areas.
OUT=$(sel plugins/fleet/src/notify.js)
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c '^test plugins/fleet/tests/')" "fleet src runs every fleet test"
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c .)" "fleet src runs nothing else"
assert_eq "ui" "$(sel plugins/fleet/ui/src/views/Workers.jsx)" "fleet ui runs the ui stage alone"
OUT=$(sel plugins/fleet/src/ui/routes/config.js)
assert_contains "$OUT" "ui" "the ui server runs the ui stage"
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c '^test plugins/fleet/tests/')" "and every fleet test"
# A server module the UI loads runs the ui stage too (#580).
OUT=$(sel plugins/fleet/src/unblock.js)
assert_eq "ui" "$(printf '%s\n' "$OUT" | grep -x ui)" "unblock.js, which the ui server loads, runs the ui stage"
assert_eq "$FLEET_N" "$(printf '%s\n' "$OUT" | grep -c '^test plugins/fleet/tests/')" "and every fleet test"
assert_eq "ui" "$(sel plugins/fleet/src/alarm-catalog.js | grep -x ui)" "alarm-catalog.js, which unblock.js builds its items from, runs the ui stage"
assert_empty "$(sel plugins/fleet/src/notify.js | grep -x ui)" "a module the ui server does not load does not run the ui stage"
# Every module of plugins/fleet/src/ that a file in src/ui/ requires directly.
UI_LOADS=$(node -e '
  const fs = require("fs"), path = require("path"), src = path.resolve(process.argv[1]), ui = path.join(src, "ui");
  const out = new Set();
  for (const f of fs.readdirSync(ui, { recursive: true })) {
    if (!f.endsWith(".js")) continue;
    const file = path.join(ui, f);
    for (const m of fs.readFileSync(file, "utf8").matchAll(/require\(\s*["\x27](\.[^"\x27]+)["\x27]\s*\)/g)) {
      const to = path.resolve(path.dirname(file), m[1].replace(/\.js$/, "") + ".js");
      if (path.dirname(to) === src) out.add(path.basename(to));
    }
  }
  console.log([...out].sort().join("\n"));' "$ROOT/plugins/fleet/src")
assert_contains "$UI_LOADS" "unblock.js" "the scan of src/ui/ finds the modules it requires"
MISSED=$(for m in $UI_LOADS; do sel "plugins/fleet/src/$m" | grep -qx ui || echo "$m"; done)
assert_empty "$MISSED" "every module src/ui/ requires runs the ui stage"
OUT=$(sel plugins/agentic-work-packages/hooks/enforce-scope.cjs)
assert_eq "$((AWP_N + FLEET_N))" "$(printf '%s\n' "$OUT" | grep -c '^test ')" "a plugin hook runs the plugin's and fleet's tests"
OUT=$(sel "$ASSETS/worker-contract.md")
assert_eq "$((AWP_N + FLEET_N))" "$(printf '%s\n' "$OUT" | grep -c '^test ')" "an asset .md runs the plugin's and fleet's tests"
assert_eq "test scripts/tests/check-syntax.test.sh" "$(sel scripts/check-syntax.sh)" "a script runs its own test"
assert_eq "test scripts/tests/select-tests.test.sh" "$(sel scripts/select-tests.sh)" "select-tests.sh runs select-tests.test.sh"
OUT=$(sel scripts/test.sh)
assert_contains "$OUT" "test scripts/tests/test-sh.test.sh" "scripts/test.sh runs test-sh.test.sh"
assert_contains "$OUT" "test scripts/tests/v0-gate.test.sh" "and v0-gate.test.sh, which names it"
assert_eq "$(printf '%s\n' 'test scripts/tests/check-stamp.test.sh' 'test scripts/tests/v1-gate.test.sh')" "$(sel scripts/check-stamp.js)" "check-stamp.js runs its test and v1-gate, which names it"
assert_empty "$(cd "$ROOT" && printf 'scripts/no-test-zz.sh\n' | bash "$SEL")" "a script with no test and no naming test runs nothing"
assert_empty "$(sel .github/workflows/ci.yml)" "a .github file no test names runs nothing"
assert_eq "test scripts/tests/evals-ci.test.sh" "$(sel .github/workflows/evals.yml)" "a workflow a test names runs that test"
assert_eq "test scripts/tests/pr-template.test.sh" "$(sel .github/pull_request_template.md)" "the PR template runs pr-template.test.sh"
assert_eq "test scripts/tests/review-md.test.sh" "$(sel REVIEW.md)" "REVIEW.md runs review-md.test.sh"
assert_contains "$(sel plugins/fleet/src/config.js)" "test scripts/tests/approval-config.test.sh" "a fleet source a scripts test names runs that test too"
assert_eq "test plugins/fleet/tests/install.test.sh" "$(sel .claude-plugin/marketplace.json)" "the marketplace runs fleet's install test"
assert_contains "$(sel evals/run.js)" "evals" "evals runs the eval tests"
assert_contains "$(sel evals/run.js)" "test scripts/tests/evals-runner.test.sh" "and the scripts test that names the file"
PJ=$'test plugins/fleet/tests/config.test.sh\ntest plugins/fleet/tests/install.test.sh'
assert_eq "$PJ" "$(sel plugins/fleet/.claude-plugin/plugin.json)" "fleet's plugin.json runs the install and config tests"
OUT=$(sel plugins/agentic-work-packages/.claude-plugin/plugin.json)
assert_contains "$OUT" "$PJ" "the plugin's plugin.json runs the install and config tests"
assert_empty "$(printf '%s\n' "$OUT" | grep -v -e '^test plugins/fleet/tests/\(install\|config\)\.test\.sh$' -e '^test scripts/tests/')" "and no area"

# Unknown paths run everything; output is unique.
assert_contains "$(sel package.json)" "all" "a path no rule covers runs everything"
assert_eq "1" "$(sel evals/a.js evals/b.js | grep -c .)" "selections are unique"
assert_empty "$(printf '' | bash "$SEL")" "no changed file selects nothing"

finish
