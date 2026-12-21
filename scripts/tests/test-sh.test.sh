#!/usr/bin/env bash
# Fixture test for scripts/test.sh: exits 0 on a healthy tree, non-zero on a
# failing test, an empty glob, a hook copy that differs, or an installed hook
# or contract under .claude/ that differs from the plugin's or is missing; and
# TEST_SH_STOP_AFTER=static stops after the static stages.
set -uo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "$(dirname "$0")"
. ../../plugins/fleet/tests/lib.sh

SCRIPT="$(cd .. && pwd -P)/test.sh"
assert_file "$SCRIPT" "scripts/test.sh exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

AWP=plugins/agentic-work-packages
HOOKS=$AWP/hooks
ASSETS=$AWP/skills/agentic-work-packages/assets

# fixture <name> — a healthy tree: hooks with matching copies, the worker hooks
# and contract installed under .claude/, one passing test.
fixture() {
  local d="$TMP/$1" h
  mkdir -p "$d/$HOOKS" "$d/$ASSETS/hooks" "$d/$ASSETS/tests" "$d/plugins/fleet/tests" "$d/scripts/tests" "$d/evals/tests" "$d/evals/gates" "$d/.claude/hooks"
  echo 'module.exports = 1;' > "$d/$HOOKS/a.cjs"
  echo 'module.exports = "scope";' > "$d/$HOOKS/enforce-scope.cjs"
  echo 'module.exports = "handoff";' > "$d/$HOOKS/require-handoff.cjs"
  for h in a.cjs enforce-scope.cjs require-handoff.cjs; do cp "$d/$HOOKS/$h" "$d/$ASSETS/hooks/$h"; done
  for h in enforce-scope.cjs require-handoff.cjs; do cp "$d/$HOOKS/$h" "$d/.claude/hooks/$h"; done
  echo '# Worker contract' > "$d/$ASSETS/worker-contract.md"
  cp "$d/$ASSETS/worker-contract.md" "$d/.claude/worker-contract.md"
  printf '#!/usr/bin/env bash\necho "  --- 3 checks, 0 failed"\nexit 0\n' > "$d/plugins/fleet/tests/ok.test.sh"
  printf 'console.log("  --- 4 checks, 0 failed");\n' > "$d/evals/tests/ok.test.js"
  printf 'console.log("  --- 5 checks, 0 failed");\n' > "$d/evals/gates/ok.test.js"
  mkdir -p "$d/$ASSETS/workflows" "$d/$ASSETS/scripts" "$d/.github/workflows" "$d/.github/standards"
  echo 'name: standards-checks' > "$d/$ASSETS/workflows/standards-checks.yml"
  echo 'module.exports = "run";' > "$d/$ASSETS/scripts/run-checks.js"
  echo 'module.exports = "check";' > "$d/$ASSETS/scripts/check-standards.js"
  cp "$d/$ASSETS/workflows/standards-checks.yml" "$d/.github/workflows/standards-checks.yml"
  cp "$d/$ASSETS/scripts/run-checks.js" "$d/.github/standards/run-checks.js"
  cp "$d/$ASSETS/scripts/check-standards.js" "$d/.github/standards/check-standards.js"
  echo "$d"
}

# run_in <tree> — run scripts/test.sh against a fixture tree.
run_in() { OUT=$(REPO_ROOT="$1" bash "$SCRIPT" 2>&1); RC=$?; }

T=$(fixture healthy)
run_in "$T"
assert_eq "0" "$RC" "healthy tree exits 0"
assert_contains "$OUT" "3 checks" "healthy tree prints the pass count per file"
assert_contains "$OUT" "plugins/fleet/tests/ok.test.sh" "healthy tree names the file"

T=$(fixture failing)
printf '#!/usr/bin/env bash\necho "  --- 2 checks, 1 failed"\nexit 1\n' > "$T/scripts/tests/bad.test.sh"
run_in "$T"
assert_ne "0" "$RC" "a failing .test.sh exits non-zero"
assert_contains "$OUT" "FAIL" "a failing .test.sh is reported"

T=$(fixture no-tests)
rm "$T/plugins/fleet/tests/ok.test.sh"
run_in "$T"
assert_ne "0" "$RC" "no matching test files exits non-zero"
assert_contains "$OUT" "matched nothing" "empty glob is reported"

T=$(fixture evals-pass)
run_in "$T"
assert_eq "0" "$RC" "passing eval tests exit 0"
assert_contains "$OUT" "PASS  evals/tests/ok.test.js  --- 4 checks" "a passing evals/tests file gets PASS and its tally"
assert_contains "$OUT" "PASS  evals/gates/ok.test.js  --- 5 checks" "a passing evals/gates file gets PASS and its tally"

T=$(fixture evals-tests-failing)
printf 'console.log("  --- 2 checks, 1 failed");\nprocess.exitCode = 1;\n' > "$T/evals/tests/bad.test.js"
run_in "$T"
assert_ne "0" "$RC" "a failing evals/tests file exits non-zero"
assert_contains "$OUT" "FAIL  evals/tests/bad.test.js" "a failing evals/tests file is reported as FAIL"

T=$(fixture evals-gates-failing)
printf 'throw new Error("boom");\n' > "$T/evals/gates/bad.test.js"
run_in "$T"
assert_ne "0" "$RC" "a throwing evals/gates file exits non-zero"
assert_contains "$OUT" "FAIL  evals/gates/bad.test.js" "a throwing evals/gates file is reported as FAIL"

T=$(fixture evals-tests-empty)
rm "$T/evals/tests/ok.test.js"
run_in "$T"
assert_ne "0" "$RC" "an empty evals/tests glob exits non-zero"
assert_contains "$OUT" "No eval tests found in evals/tests" "an empty evals/tests glob is reported"

T=$(fixture evals-gates-empty)
rm "$T/evals/gates/ok.test.js"
run_in "$T"
assert_ne "0" "$RC" "an empty evals/gates glob exits non-zero"
assert_contains "$OUT" "No eval tests found in evals/gates" "an empty evals/gates glob is reported"

T=$(fixture hook-differs)
echo 'module.exports = 2;' > "$T/$ASSETS/hooks/a.cjs"
run_in "$T"
assert_ne "0" "$RC" "a differing hook copy exits non-zero"

T=$(fixture hook-missing)
rm "$T/$ASSETS/hooks/a.cjs"
run_in "$T"
assert_ne "0" "$RC" "a missing hook copy exits non-zero"

T=$(fixture no-hooks)
rm "$T/$HOOKS"/*.cjs
run_in "$T"
assert_ne "0" "$RC" "no hooks exits non-zero"
assert_contains "$OUT" "No plugin hooks found" "no hooks is reported as an empty glob"

T=$(fixture installed-healthy)
run_in "$T"
assert_eq "0" "$RC" "installed hooks and contract that match exit 0"
assert_contains "$OUT" "PASS  .claude/hooks/enforce-scope.cjs" "a matching installed hook gets a PASS line"
assert_contains "$OUT" "PASS  .claude/hooks/require-handoff.cjs" "each installed hook gets its own PASS line"
assert_contains "$OUT" "PASS  .claude/worker-contract.md" "a matching installed contract gets a PASS line"

T=$(fixture installed-hook-differs)
echo 'module.exports = "edited";' > "$T/.claude/hooks/enforce-scope.cjs"
run_in "$T"
assert_ne "0" "$RC" "an installed hook that differs exits non-zero"
assert_contains "$OUT" "FAIL  .claude/hooks/enforce-scope.cjs differs" "an installed hook that differs is named"

T=$(fixture installed-hook-missing)
rm "$T/.claude/hooks/require-handoff.cjs"
run_in "$T"
assert_ne "0" "$RC" "a missing installed hook exits non-zero"
assert_contains "$OUT" "FAIL  Missing installed hook: .claude/hooks/require-handoff.cjs" "a missing installed hook is named"

T=$(fixture installed-other-hook-differs)
echo 'module.exports = 3;' > "$T/.claude/hooks/a.cjs"
run_in "$T"
assert_ne "0" "$RC" "any other installed plugin hook that differs exits non-zero"
assert_contains "$OUT" "FAIL  .claude/hooks/a.cjs differs" "the other differing installed hook is named"

T=$(fixture contract-differs)
echo '# Edited contract' > "$T/.claude/worker-contract.md"
run_in "$T"
assert_ne "0" "$RC" "an installed contract that differs exits non-zero"
assert_contains "$OUT" "FAIL  .claude/worker-contract.md differs" "a differing contract is named"

T=$(fixture contract-missing)
rm "$T/.claude/worker-contract.md"
run_in "$T"
assert_ne "0" "$RC" "a missing installed contract exits non-zero"
assert_contains "$OUT" "FAIL  Missing installed contract: .claude/worker-contract.md" "a missing contract is named"

T=$(fixture standards-healthy)
run_in "$T"
assert_eq "0" "$RC" "installed standards workflow and scripts that match exit 0"
assert_contains "$OUT" "PASS  .github/workflows/standards-checks.yml" "a matching workflow gets a PASS line"
assert_contains "$OUT" "PASS  .github/standards/run-checks.js" "a matching runner gets a PASS line"
assert_contains "$OUT" "PASS  .github/standards/check-standards.js" "a matching validator gets a PASS line"

for f in .github/workflows/standards-checks.yml .github/standards/run-checks.js .github/standards/check-standards.js; do
  T=$(fixture "standards-differs-$(basename "$f")")
  echo 'edited' >> "$T/$f"
  run_in "$T"
  assert_ne "0" "$RC" "$f differing exits non-zero"
  assert_contains "$OUT" "FAIL  $f differs" "$f differing is named"

  T=$(fixture "standards-missing-$(basename "$f")")
  rm "$T/$f"
  run_in "$T"
  assert_ne "0" "$RC" "$f missing exits non-zero"
  assert_contains "$OUT" "FAIL  Missing installed copy: $f" "$f missing is named"
done

WF=$(cat "$REPO_DIR/$ASSETS/workflows/standards-checks.yml")
assert_eq "0" "$(printf '%s\n' "$WF" | grep -cE '\b(main|development)\b' | tr -d ' ')" "the workflow asset names no branch"
assert_eq "0" "$(printf '%s\n' "$WF" | grep -cE '^[[:space:]]+BASE_REF:' | tr -d ' ')" "the workflow sets no BASE_REF: the checks it runs read that name"
assert_contains "$WF" "vars.STANDARDS_BRANCH || github.event.repository.default_branch" "the push gate follows STANDARDS_BRANCH, else the default branch"
JOB_IF=$(printf '%s\n' "$WF" | grep -E '^    if:' || true)
assert_contains "$JOB_IF" "github.event_name == 'push'" "the branch gate is a job-level if"
assert_contains "$JOB_IF" "STANDARDS_BRANCH" "the job-level if carries the branch gate"
JOB_NAME=$(printf '%s\n' "$WF" | grep -E '^    name:' || true)
assert_contains "$JOB_NAME" "'standards (push)'" "the push run reports as standards (push)"
assert_eq "1" "$(printf '%s\n' "$WF" | grep -cE "^    name: .*'standards'" | tr -d ' ')" "only the pull_request run reports as standards"

# --- ui section: a stub npm on PATH stands in for the real one ---
# stub_npm <dir> <fail-on> — an npm that logs each call (args and FLEET_UI_OUT)
# to <dir>/npm.log and exits 1 when its args contain <fail-on>.
stub_npm() {
  mkdir -p "$1/bin"
  cat > "$1/bin/npm" <<EOF
#!/usr/bin/env bash
echo "\$* | FLEET_UI_OUT=\${FLEET_UI_OUT:-}" >> "$1/npm.log"
case " \$* " in *" $2 "*) echo "stub npm: failing on $2"; exit 1 ;; esac
exit 0
EOF
  chmod +x "$1/bin/npm"
}
# This file itself runs under scripts/test.sh, which marks nested runs with
# FLEET_TEST_SH_NESTED. Clear it so the run under test is a top-level one.
run_ui_in() { OUT=$(env -u FLEET_TEST_SH_NESTED PATH="$2/bin:$PATH" REPO_ROOT="$1" bash "$SCRIPT" 2>&1); RC=$?; }

T=$(fixture ui-absent)
run_in "$T"
assert_eq "0" "$RC" "an absent plugins/fleet/ui/ exits 0"
assert_contains "$OUT" "SKIP  plugins/fleet/ui/ absent" "an absent plugins/fleet/ui/ prints a skip line"

T=$(fixture ui-pass)
mkdir -p "$T/plugins/fleet/ui"
echo '{"name":"fixture-ui","type":"module"}' > "$T/plugins/fleet/ui/package.json"
S="$TMP/stub-ui-pass"; stub_npm "$S" "__never__"
run_ui_in "$T" "$S"
LOG=$(cat "$S/npm.log" 2>/dev/null || true)
assert_eq "0" "$RC" "a passing ui section exits 0"
assert_contains "$LOG" "--prefix plugins/fleet/ui ci" "the ui section runs npm ci"
assert_contains "$LOG" "--prefix plugins/fleet/ui run lint" "the ui section runs lint"
assert_contains "$LOG" "--prefix plugins/fleet/ui exec -- playwright install chromium" "the ui section installs Playwright Chromium"
assert_contains "$LOG" "--prefix plugins/fleet/ui test" "the ui section runs the unit tests"
assert_contains "$LOG" "--prefix plugins/fleet/ui run build" "the ui section runs the build"
assert_contains "$LOG" "--prefix plugins/fleet/ui run e2e" "the ui section runs the e2e tests"
BUILD_OUT=$(printf '%s\n' "$LOG" | grep -- 'run build' | sed 's/.*FLEET_UI_OUT=//')
assert_ne "" "$BUILD_OUT" "the build is given FLEET_UI_OUT"
case "$BUILD_OUT" in "$T"/*) inside=yes ;; *) inside=no ;; esac
assert_eq "no" "$inside" "the build writes outside the tree, to a temp directory"
assert_contains "$OUT" "PASS  ui: e2e" "a passing ui step gets a PASS line"

# <step>:<word in its npm args that makes the stub fail>
for pair in ci:ci browsers:install lint:lint test:test build:build e2e:e2e; do
  step=${pair%%:*}
  T=$(fixture "ui-fail-$step")
  mkdir -p "$T/plugins/fleet/ui"
  echo '{"name":"fixture-ui","type":"module"}' > "$T/plugins/fleet/ui/package.json"
  S="$TMP/stub-ui-fail-$step"; stub_npm "$S" "${pair#*:}"
  run_ui_in "$T" "$S"
  assert_ne "0" "$RC" "a failing ui $step exits non-zero"
  assert_contains "$OUT" "FAIL  ui: $step" "a failing ui $step is named"
done
LOG=$(cat "$TMP/stub-ui-fail-ci/npm.log" 2>/dev/null || true)
for later in "exec" "run lint" "test" "run build" "run e2e"; do
  assert_not_contains "$LOG" "--prefix plugins/fleet/ui $later" "a failing npm ci stops the ui section before $later"
done

# A scripts/test.sh run from inside another (scripts/tests/v0-gate.test.sh runs it
# in copies of the tree) skips the ui section: the outer run already covers it.
T=$(fixture ui-nested)
mkdir -p "$T/plugins/fleet/ui"
echo '{"name":"fixture-ui","type":"module"}' > "$T/plugins/fleet/ui/package.json"
S="$TMP/stub-ui-nested"; stub_npm "$S" "__never__"
OUT=$(FLEET_TEST_SH_NESTED=1 PATH="$S/bin:$PATH" REPO_ROOT="$T" bash "$SCRIPT" 2>&1); RC=$?
assert_eq "0" "$RC" "a nested run with plugins/fleet/ui/ exits 0"
assert_contains "$OUT" "SKIP  ui: nested scripts/test.sh run" "a nested run prints a ui skip line"
assert_eq "no" "$([ -s "$S/npm.log" ] && echo yes || echo no)" "a nested run calls no npm"
# The probe fails on purpose so scripts/test.sh prints its output.
T=$(fixture ui-nested-probe)
printf '#!/usr/bin/env bash\necho "probe nested=${FLEET_TEST_SH_NESTED:-unset}"\nexit 1\n' > "$T/plugins/fleet/tests/probe.test.sh"
OUT=$(env -u FLEET_TEST_SH_NESTED REPO_ROOT="$T" bash "$SCRIPT" 2>&1)
assert_contains "$OUT" "probe nested=1" "scripts/test.sh marks the fixture tests it runs as nested"

# --- TEST_SH_STOP_AFTER: "static" stops after the static stages ---
run_stop_in() { OUT=$(TEST_SH_STOP_AFTER="$2" REPO_ROOT="$1" bash "$SCRIPT" 2>&1); RC=$?; }

T=$(fixture stop-static-clean)
run_stop_in "$T" static
assert_eq "0" "$RC" "TEST_SH_STOP_AFTER=static on a clean tree exits 0"
assert_contains "$OUT" "STOPPED after static stages (TEST_SH_STOP_AFTER=static)" "TEST_SH_STOP_AFTER=static prints the STOPPED line"
assert_contains "$OUT" "ALL PASS" "TEST_SH_STOP_AFTER=static on a clean tree prints ALL PASS"
assert_contains "$OUT" "=== credentials in changed files ===" "TEST_SH_STOP_AFTER=static runs the credential stage"
assert_not_contains "$OUT" "=== fixture tests ===" "TEST_SH_STOP_AFTER=static does not run the fixture stage"
assert_not_contains "$OUT" "=== eval tests" "TEST_SH_STOP_AFTER=static does not run the eval stage"

T=$(fixture stop-static-syntax)
mkdir -p "$T/plugins/seed"
echo 'if then fi' > "$T/plugins/seed/broken.sh"
run_stop_in "$T" static
assert_ne "0" "$RC" "TEST_SH_STOP_AFTER=static with a seeded syntax error exits non-zero"
assert_contains "$OUT" "FAIL  plugins/seed/broken.sh (bash -n)" "TEST_SH_STOP_AFTER=static names the seeded file"
assert_contains "$OUT" "FAILED" "TEST_SH_STOP_AFTER=static with a seeded syntax error prints FAILED"
assert_not_contains "$OUT" "=== fixture tests ===" "TEST_SH_STOP_AFTER=static with a failure does not run the fixture stage"

T=$(fixture stop-unknown)
run_stop_in "$T" fixtures
assert_eq "2" "$RC" "an unknown TEST_SH_STOP_AFTER exits 2"
assert_contains "$OUT" "FAIL  TEST_SH_STOP_AFTER=fixtures: the only value is static" "an unknown TEST_SH_STOP_AFTER is named"
assert_not_contains "$OUT" "===" "an unknown TEST_SH_STOP_AFTER runs no stage"

T=$(fixture stop-unset)
OUT=$(env -u TEST_SH_STOP_AFTER REPO_ROOT="$T" bash "$SCRIPT" 2>&1); RC=$?
assert_eq "0" "$RC" "TEST_SH_STOP_AFTER unset exits 0"
assert_contains "$OUT" "=== fixture tests ===" "TEST_SH_STOP_AFTER unset runs the fixture stage"
assert_contains "$OUT" "=== eval tests" "TEST_SH_STOP_AFTER unset runs the eval stage"
assert_not_contains "$OUT" "STOPPED" "TEST_SH_STOP_AFTER unset prints no STOPPED line"

T=$(fixture stop-empty)
run_stop_in "$T" ""
assert_eq "0" "$RC" "an empty TEST_SH_STOP_AFTER exits 0"
assert_contains "$OUT" "=== fixture tests ===" "an empty TEST_SH_STOP_AFTER runs the fixture stage"

for a in workflows/standards-checks.yml scripts/run-checks.js scripts/check-standards.js; do
  T=$(fixture "standards-asset-missing-$(basename "$a")")
  rm "$T/$ASSETS/$a"
  run_in "$T"
  assert_ne "0" "$RC" "missing asset $a exits non-zero"
  assert_contains "$OUT" "FAIL  Missing asset: $ASSETS/$a" "missing asset $a is named"
done

# --- the leak check (T0.2): a per-run root, registered pids, tmux sockets ---
# live <pid> — the pid runs and is not a zombie.
live() { local s; s=$(ps -o stat= -p "$1" 2> /dev/null); s=${s// /}; [ -n "$s" ] && [ "${s:0:1}" != Z ]; }
# gone_within <pid> — poll up to 3 s for the pid to end.
gone_within() { local i=0; while live "$1"; do [ $i -ge 30 ] && return 1; sleep 0.1; i=$((i + 1)); done; }
# stop_pid <pid> — the seeded case cleans up after itself.
stop_pid() { [ -n "$1" ] && live "$1" && { kill -KILL "$1" 2> /dev/null; gone_within "$1"; }; return 0; }
# root_of — the run root scripts/test.sh printed in $OUT.
root_of() { printf '%s\n' "$OUT" | sed -n 's/^run root: //p' | head -n 1; }

# A seeded test that registers a process and leaves it running.
T=$(fixture leak-process)
cat > "$T/plugins/fleet/tests/leak.test.sh" <<'EOF'
#!/usr/bin/env bash
: "${FLEET_TEST_PIDDIR:?no per-run pid directory}"
sleep 300 > /dev/null 2>&1 &
p=$!
ps -o lstart= -p "$p" > "$FLEET_TEST_PIDDIR/$p"
echo "$p" > "$(dirname "$0")/leaked.pid"
echo "  --- 1 checks, 0 failed"
EOF
sleep 300 > /dev/null 2>&1 &
OUTSIDE=$!
run_in "$T"
LEAKED=$(cat "$T/plugins/fleet/tests/leaked.pid" 2> /dev/null)
ROOT=$(root_of)
assert_ne "0" "$RC" "a test that leaves a registered process fails the run"
assert_nonempty "$LEAKED" "the seeded test started its process"
assert_contains "$OUT" "FAIL  plugins/fleet/tests/leak.test.sh left process $LEAKED running" "the leaked process is named, with its test"
gone_within "${LEAKED:-0}" && _pass "the leaked process is killed" || _fail "the leaked process is killed" "pid $LEAKED is alive"
live "$OUTSIDE" && _pass "an unregistered process started outside the root is untouched" || _fail "an unregistered process started outside the root is untouched" "pid $OUTSIDE is gone"
assert_nonempty "$ROOT" "the run prints its root"
# Under scripts/test.sh this file runs with the outer run's root exported.
assert_ne "${FLEET_TEST_PIDDIR:-unset}" "$ROOT/pids" "a nested run makes its own root, not the outer run's"
assert_eq "no" "$([ -n "$ROOT" ] && [ -e "$ROOT" ] && echo yes || echo no)" "the run removes its root"
stop_pid "$OUTSIDE"; wait "$OUTSIDE" 2> /dev/null
stop_pid "$LEAKED"

# A seeded socket left in <root>/tmux: a real tmux server when tmux is installed,
# else a plain file where one would be.
T=$(fixture leak-socket)
cat > "$T/plugins/fleet/tests/sock.test.sh" <<'EOF'
#!/usr/bin/env bash
: "${TMUX_TMPDIR:?no per-run tmux directory}"
if command -v tmux > /dev/null 2>&1; then
  env -u TMUX tmux -f /dev/null -L seeded-sock new-session -d -s s 'sleep 300'
  env -u TMUX tmux -f /dev/null -L seeded-sock display-message -p '#{pid}' > "$(dirname "$0")/server.pid"
else
  mkdir -p "$TMUX_TMPDIR/tmux-$(id -u)" && : > "$TMUX_TMPDIR/tmux-$(id -u)/seeded-sock"
fi
echo "  --- 1 checks, 0 failed"
EOF
run_in "$T"
SERVER=$(cat "$T/plugins/fleet/tests/server.pid" 2> /dev/null)
ROOT=$(root_of)
assert_ne "0" "$RC" "a socket left in the run's tmux directory fails the run"
assert_contains "$OUT" "FAIL  plugins/fleet/tests/sock.test.sh left tmux socket" "the leftover socket is named, with its test"
assert_contains "$OUT" "seeded-sock" "the socket's name is printed"
if [ -n "$SERVER" ]; then
  gone_within "$SERVER" && _pass "the leftover socket's server is killed" || _fail "the leftover socket's server is killed" "pid $SERVER is alive"
fi
assert_eq "no" "$([ -n "$ROOT" ] && [ -e "$ROOT" ] && echo yes || echo no)" "the run removes its root, socket and all"
stop_pid "$SERVER"

# Two runs at once: one leaks, the other holds a registered process across the
# first one's check. Neither run touches the other's processes.
T1=$(fixture concurrent-holds)
cat > "$T1/plugins/fleet/tests/hold.test.sh" <<'EOF'
#!/usr/bin/env bash
: "${FLEET_TEST_PIDDIR:?no per-run pid directory}"
sleep 300 > /dev/null 2>&1 &
p=$!
ps -o lstart= -p "$p" > "$FLEET_TEST_PIDDIR/$p"
echo "$p" > "$(dirname "$0")/held.pid"
sleep 4
if kill -0 "$p" 2> /dev/null; then kill "$p"; wait "$p" 2> /dev/null; echo "  --- 1 checks, 0 failed"; exit 0; fi
echo "  --- 1 checks, 1 failed"; exit 1
EOF
T2=$(fixture concurrent-leaks)
cp "$TMP/leak-process/plugins/fleet/tests/leak.test.sh" "$T2/plugins/fleet/tests/leak.test.sh"
(REPO_ROOT="$T1" bash "$SCRIPT" > "$TMP/c1.out" 2>&1; echo $? > "$TMP/c1.rc") &
C1=$!
sleep 1
(REPO_ROOT="$T2" bash "$SCRIPT" > "$TMP/c2.out" 2>&1; echo $? > "$TMP/c2.rc") &
C2=$!
wait "$C1" "$C2"
assert_eq "0" "$(cat "$TMP/c1.rc" 2> /dev/null)" "a run whose test holds a registered process passes while another run leaks"
assert_ne "0" "$(cat "$TMP/c2.rc" 2> /dev/null)" "the leaking run fails"
assert_not_contains "$(cat "$TMP/c2.out")" "$(cat "$T1/plugins/fleet/tests/held.pid" 2> /dev/null || echo no-pid)" "the leaking run names none of the other run's processes"
stop_pid "$(cat "$T1/plugins/fleet/tests/held.pid" 2> /dev/null)"
stop_pid "$(cat "$T2/plugins/fleet/tests/leaked.pid" 2> /dev/null)"

finish
