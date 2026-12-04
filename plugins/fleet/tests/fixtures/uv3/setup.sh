#!/usr/bin/env bash
# The UV3 gate's two fleets, set up at test time:  bash setup.sh <dest> [<live pid>]
#
# Copies to <dest>, an empty or absent directory outside the repo; nothing in
# the tree is written:
#
#   <dest>/local/             the ui fixture fleet (fixtures/ui/setup.sh), repo
#                             acme/host epic 1, whose epic body gets the line
#                             **Depends on programs:** acme/other#7 (U-D7)
#   <dest>/other/             the peer's fleet, as its own machine has it: repo
#                             acme/other epic 7, target acme/other (clone/ and
#                             remote.git/), worker x (external), state/, and gh/,
#                             tests/stubs/gh.js's directory, from other/*.json
#   <dest>/bin/gh             fixtures/uv3/gh.js with UV3_ROOT=<dest>; set GH_BIN to it
#   <dest>/calls.log          every gh call, as fixtures/uv3/gh.js logs it
#
# A cycle on the peer's fleet is `fleet cycle --apply --config <dest>/other/fleet.config.json`
# with GH_BIN set; it posts its report, summary and all, to acme/other#7 in gh/.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
DEST=${1:?usage: setup.sh <dest> [<live pid>]}
LIVE_PID=${2:-$PPID}
PLUGIN="$(cd "$HERE/../../../../agentic-work-packages" && pwd -P)"

mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi

# --- the local fleet, and its epic's line --------------------------------------------
bash "$HERE/../ui/setup.sh" "$DEST/local" "$LIVE_PID" > /dev/null
node -e '
  const fs = require("fs"); const f = process.argv[1];
  const issues = JSON.parse(fs.readFileSync(f, "utf8"));
  issues.find(i => i.number === 1).body += "\n\n**Depends on programs:** acme/other#7";
  fs.writeFileSync(f, JSON.stringify(issues, null, 2));
' "$DEST/local/gh-root/acme__host/issues.json"

# --- the peer's fleet -----------------------------------------------------------------
O="$DEST/other"
mkdir -p "$O/gh"
git init -q --bare -b main "$O/remote.git"
git init -q -b main "$O/clone"
g() { git -C "$O/clone" -c user.name=fixture -c user.email=fixture@example.invalid "$@"; }
g remote add origin "$O/remote.git"
g commit -q --allow-empty -m "fixture: acme/other"
g push -q origin main
g checkout -q -b feat/o1-1
g commit -q --allow-empty -m "O1.1: ingest"
g push -q origin feat/o1-1
SHA=$(g rev-parse HEAD)
g checkout -q main

cp "$HERE/other/issues.json" "$O/gh/issues.json"
sed "s/@SHA@/$SHA/" "$HERE/other/prs.json" > "$O/gh/prs.json"
printf '{}' > "$O/gh/comments.json"
printf '{}' > "$O/gh/labels.json"
: > "$O/gh/writes.log"

cat > "$O/fleet.config.json" <<JSON
{
  "repo": "acme/other",
  "epic": 7,
  "targets": [{ "repo": "acme/other", "localPath": "$O/clone", "defaultBranch": "main" }],
  "workers": { "x": { "mode": "external" } },
  "worktreesDir": "$O/worktrees",
  "stateDir": "$O/state",
  "pluginRoot": "$PLUGIN"
}
JSON

# --- gh -----------------------------------------------------------------------------
mkdir -p "$DEST/bin"
: > "$DEST/calls.log"
printf '#!/bin/sh\nUV3_ROOT="%s" exec node "%s" "$@"\n' "$DEST" "$HERE/gh.js" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"
