#!/usr/bin/env bash
# claude stub for tests/worker-env.test.sh (F0.4): records its argv and its
# whole environment under CLAUDE_STUB_LOG, as <package>.argv and
# <package>.env.json, then prints a result and exits 0. Each file is written to
# a temporary name and renamed, so a reader never sees half of one.
set -u
LOG="${CLAUDE_STUB_LOG:?}"
PKG="${FLEET_PACKAGE:-unknown}"
mkdir -p "$LOG"
printf '%s\n' "$@" > "$LOG/$PKG.argv.tmp" && mv "$LOG/$PKG.argv.tmp" "$LOG/$PKG.argv"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.env))' "$LOG/$PKG.env.json.tmp" \
  && mv "$LOG/$PKG.env.json.tmp" "$LOG/$PKG.env.json"
printf '{"type":"result","is_error":false,"result":"recorded","session_id":"stub","total_cost_usd":0.01}\n'
