#!/usr/bin/env bash
# A recording tmux for gate-nv0.test.sh, put in as TMUX_BIN.
#
# Every call appends one line to $NV0_TMUX_REC: {"argv": [...]}, then execs the
# real tmux ($NV0_REAL_TMUX) with the same argv. It never reads stdin, so the
# real tmux gets it untouched.
set -u
node -e '
  const fs = require("fs");
  const [log, ...argv] = process.argv.slice(1);
  fs.appendFileSync(log, JSON.stringify({ argv }) + "\n");
' "${NV0_TMUX_REC:?NV0_TMUX_REC is not set}" "$@" < /dev/null || exit 70
exec "${NV0_REAL_TMUX:?NV0_REAL_TMUX is not set}" "$@"
