#!/usr/bin/env bash
# Select the tests for a list of changed paths, by area. Used by
# `bash scripts/test.sh --changed`.
#
# Reads changed repo-relative paths on stdin, one per line. Prints one line per
# selection, sorted and unique:
#   test <path>   a fixture test (*.test.sh) to run
#   ui            the UI stage (plugins/fleet/ui)
#   evals         the eval tests (evals/tests, evals/gates)
#   all           a path no rule covers: run every stage
#
# Rules, first match wins:
#   a changed fixture test           itself (when it still exists)
#   assets/** of agentic-work-packages, .md included (hooks read them)
#                                    agentic-work-packages tests and fleet tests
#   plugins/{fleet,agentic-work-packages}/.claude-plugin/plugin.json
#                                    fleet's install and config tests (a release
#                                    bump; install.test.sh reads the version)
#   *.md elsewhere                  nothing (the static stages still run)
#   evals/**                         evals
#   plugins/fleet/ui/**              ui
#   plugins/fleet/src/ui/**, plugins/fleet/bin/fleet-ui.js
#                                    ui and fleet tests
#   plugins/fleet/src/<name>.js      ui and fleet tests, for each module a file in
#                                    src/ui/ requires directly, and alarm-catalog.js,
#                                    which unblock.js builds its items from
#                                    (select-tests.test.sh compares the list)
#   plugins/fleet/**                 fleet tests
#   plugins/agentic-work-packages/** agentic-work-packages tests and fleet tests
#                                    (fleet's tests load the plugin's hooks)
#   scripts/<name>.<ext>             scripts/tests/<name>.test.sh, when it exists
#                                    (scripts/test.sh: test-sh.test.sh)
#   .claude-plugin/**                fleet's install test
#   .github/**, scripts/** otherwise nothing (the static stages compare the
#                                    installed standards copies)
#   .claude/**, .agentic/**, .gitignore, .gitleaks.toml
#                                    nothing (the static stages compare .claude/;
#                                    the CI workflow runs gitleaks)
#   anything else                    all
#
# Then, for every changed path outside scripts/tests/: each scripts/tests test
# but select-tests.test.sh whose text names that path (e.g. REVIEW.md, .github/workflows/evals.yml,
# scripts/check-stamp.js, plugins/fleet/src/config.js).
#
# Run from the repo root (REPO_ROOT overrides).
set -uo pipefail
shopt -s nullglob
cd "${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd -P)}" || exit 1

ASSETS=plugins/agentic-work-packages/skills/agentic-work-packages/assets
out=()
area() { # <glob dir>
  local t
  for t in "$1"/*.test.sh; do out+=("test $t"); done
}
fleet() { area plugins/fleet/tests; }
awp() { area "$ASSETS/tests"; }
by_name() { # <scripts/ path>
  local stem=${1#scripts/}
  stem=${stem%.*}
  [ "$stem" = test ] && stem=test-sh
  [ -f "scripts/tests/$stem.test.sh" ] && out+=("test scripts/tests/$stem.test.sh")
}
paths=()

while IFS= read -r p; do
  [ -n "$p" ] || continue
  paths+=("$p")
  case "$p" in
    "$ASSETS"/tests/*.test.sh | plugins/fleet/tests/*.test.sh | scripts/tests/*.test.sh)
      [ -f "$p" ] && out+=("test $p") ;;
    "$ASSETS"/*) awp; fleet ;;
    plugins/fleet/.claude-plugin/plugin.json | plugins/agentic-work-packages/.claude-plugin/plugin.json)
      out+=("test plugins/fleet/tests/install.test.sh" "test plugins/fleet/tests/config.test.sh") ;;
    *.md) ;;
    evals/*) out+=(evals) ;;
    plugins/fleet/ui/*) out+=(ui) ;;
    plugins/fleet/src/ui/* | plugins/fleet/bin/fleet-ui.js) out+=(ui); fleet ;;
    plugins/fleet/src/alarm-catalog.js | plugins/fleet/src/config.js | plugins/fleet/src/exec.js | \
      plugins/fleet/src/journal.js | plugins/fleet/src/launch.js | plugins/fleet/src/palette.js | \
      plugins/fleet/src/reap.js | plugins/fleet/src/scope.js | plugins/fleet/src/snapshot.js | \
      plugins/fleet/src/store.js | plugins/fleet/src/tracker.js | plugins/fleet/src/trust.js | \
      plugins/fleet/src/unblock.js) out+=(ui); fleet ;;
    plugins/fleet/*) fleet ;;
    plugins/agentic-work-packages/*) awp; fleet ;;
    scripts/tests/*) ;;
    scripts/*) by_name "$p" ;;
    .claude-plugin/*) out+=("test plugins/fleet/tests/install.test.sh") ;;
    .github/*) ;;
    .claude/* | .agentic/* | .gitignore | .gitleaks.toml) ;;
    *) out+=(all) ;;
  esac
done

# scripts/tests that name a changed path.
for p in ${paths[@]+"${paths[@]}"}; do
  case "$p" in scripts/tests/*) continue ;; esac
  for t in scripts/tests/*.test.sh; do
    # select-tests.test.sh names paths as sample input, not as files it reads.
    [ "$t" = scripts/tests/select-tests.test.sh ] && continue
    grep -qF -- "$p" "$t" && out+=("test $t")
  done
done

[ ${#out[@]} -eq 0 ] || printf '%s\n' "${out[@]}" | sort -u
