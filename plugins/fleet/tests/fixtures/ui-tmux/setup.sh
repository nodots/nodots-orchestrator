#!/usr/bin/env bash
# The ui-tmux fixture fleet (N0.5):  bash setup.sh <dest> [<live pid>]
#
# The ui fixture fleet (../ui/setup.sh, which this package may not edit), with
# one change: worker a's running session (issue 12, P1.2) carries the terminal
# record a tmux launch writes (src/launch.js, N-D5):
#
#   "terminal": { "kind": "tmux", "socket": "<dest>/tmux/fleet.sock", "target": "fleet-P1.2:0" }
#
# Worker b's closed session gets the same kind of record, so the Workers view
# must tell a running tmux session from an ended one. No tmux server runs: the
# UI only reads the record. fleet.config.json keeps workerTerminal detached,
# since a tmux config makes fleet run `tmux -V` at load (src/config.js).
#
# e2e/server.js runs this script when FLEET_E2E_SETUP names it.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
DEST=${1:?usage: setup.sh <dest> [<live pid>]}
LIVE_PID=${2:-$PPID}

bash "$HERE/../ui/setup.sh" "$DEST" "$LIVE_PID"
DEST="$(cd "$DEST" && pwd -P)"
STATE="$DEST/fleet/state/state.json"

node - "$STATE" "$DEST/tmux/fleet.sock" <<'EOF'
const fs = require('node:fs');
const [file, socket] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const [issue, target] of [['12', 'fleet-P1.2:0'], ['13', 'fleet-P1.3:0']]) {
  if (!state.sessions[issue]) throw new Error(`ui-tmux/setup.sh: the ui fixture has no session ${issue}`);
  state.sessions[issue].terminal = { kind: 'tmux', socket, target };
}
fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
EOF
