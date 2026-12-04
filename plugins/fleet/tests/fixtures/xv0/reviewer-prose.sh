#!/usr/bin/env bash
# XV0 reviewer fixture: a reviewer whose verdict file wraps its JSON in prose,
# as a model often does, with a fail verdict and a file-level (line 0) finding.
# Invoked as a configured reviewer argv: reviewer-prose.sh <prompt> <worktree> <verdict file>.
# Records each run in XV0_REVIEWER_LOG/<pr>.<n>.env.
set -u
OUT="$3"
LOG="${XV0_REVIEWER_LOG:?}"
mkdir -p "$LOG"
PR="${FLEET_REVIEW_PR:-unknown}"
n=1; while [ -e "$LOG/$PR.$n.env" ]; do n=$((n + 1)); done
{ echo "head=$(git -C "$2" rev-parse HEAD 2>/dev/null)"; echo "FLEET_REVIEWER=${FLEET_REVIEWER-}"; } > "$LOG/$PR.$n.env"
printf 'Here is my verdict:\n{"verdict":"fail","findings":[{"file":"a.js","line":0,"claim":"c","evidence":"e"}]}' > "$OUT"
exit 0
