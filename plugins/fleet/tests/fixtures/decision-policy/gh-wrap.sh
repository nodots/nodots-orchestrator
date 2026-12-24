#!/usr/bin/env bash
# gh-wrap.sh <gh.js> <gh args...>: the gh stub, except that `issue comment`
# fails, writing nothing, when its body (stdin) contains DP_FAIL_COMMENT.
set -u
STUB=$1; shift
if [ "${1:-}" = issue ] && [ "${2:-}" = comment ] && [ -n "${DP_FAIL_COMMENT:-}" ]; then
  body=$(cat)
  case "$body" in
    *"$DP_FAIL_COMMENT"*) echo "gh: HTTP 502: Bad Gateway (DP_FAIL_COMMENT)" >&2; exit 1 ;;
  esac
  printf '%s' "$body" | exec node "$STUB" "$@"
fi
exec node "$STUB" "$@"
