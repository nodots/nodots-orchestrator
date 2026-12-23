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
#   plugins/fleet/**                 fleet tests
#   plugins/agentic-work-packages/** agentic-work-packages tests and fleet tests
#                                    (fleet's tests load the plugin's hooks)
#   scripts/**, .github/**, .claude-plugin/**
#                                    scripts tests
#   .claude/**, .agentic/**, .gitignore, .gitleaks.toml
#                                    nothing (the static stages compare .claude/;
#                                    the CI workflow runs gitleaks)
#   anything else                    all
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
scripts_area() { area scripts/tests; }

while IFS= read -r p; do
  [ -n "$p" ] || continue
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
    plugins/fleet/*) fleet ;;
    plugins/agentic-work-packages/*) awp; fleet ;;
    scripts/* | .github/* | .claude-plugin/*) scripts_area ;;
    .claude/* | .agentic/* | .gitignore | .gitleaks.toml) ;;
    *) out+=(all) ;;
  esac
done

[ ${#out[@]} -eq 0 ] || printf '%s\n' "${out[@]}" | sort -u
