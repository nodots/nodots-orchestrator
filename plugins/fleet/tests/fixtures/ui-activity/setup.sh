#!/usr/bin/env bash
# The activity fixture (A0.3), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Three local fleets, state only: the activity read makes no tracker
# call, so no fleet has a gh.
#
#   <dest>/a/alpha.config.json    fleet "alpha", cycle records:
#     20261201T000000Z-old0   not JSON: a read that opens it fails
#     20261220T100000Z-a001   A1.1 (#4) dispatch feat/a1-1
#     20261220T110000Z-a002   A1.1 (#4) pr 40; a `verified` movement (no kind)
#     20261220T120000Z-a003   A1.1 (#4) merged, by the merge stage (ref: the sha)
#     20261220T121000Z-a004   A1.1 (#4) merged, by the sync (ref: its reason),
#                             and the dispatch of a001 again
#     20261220T123000Z-dry0   a dry run that would dispatch A1.9 (#9)
#     journal: ask:A1.2-a (#5) raised 12:50, answered 13:00 by ken, applied 13:00:01
#   <dest>/b/bravo.config.json    fleet "bravo", cycle records:
#     20261220T101500Z-b001   B2.1 (#7) escalated: timeout
#     20261220T140000Z-b002   the latch closes at 14:00
#     20261220T141000Z-b003   the same latch, still closed
#     journal: held:8 (#8) answered 14:59, failed 15:00
#   <dest>/c/charlie.config.json  fleet "charlie": one dispatch at 16:00, and an
#     events.jsonl that is a directory, so its journal cannot be read
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
DEST=${1:?usage: setup.sh <dest>}
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi

# one <dir> <config name> <host repo>
one() {
  local d="$DEST/$1"
  mkdir -p "$d/api" "$d/worktrees" "$d/state/cycles"
  chmod 700 "$d/state"
  cat > "$d/$2.config.json" <<JSON
{
  "repo": "$3", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "./api", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "./worktrees", "stateDir": "./state"
}
JSON
  printf '{"version": 1, "sessions": {}, "dispatches": {}, "streak": 0, "latched": null}\n' > "$d/state/state.json"
}
one a alpha acme/host-a
one b bravo acme/host-b
one c charlie acme/host-c

cp "$HERE"/alpha/cycles/* "$DEST/a/state/cycles/"
# Kept in the tree under a name that is not .json: it is not JSON.
cp "$HERE/alpha/old-record.txt" "$DEST/a/state/cycles/20261201T000000Z-old0.json"
cp "$HERE/alpha/events.jsonl" "$DEST/a/state/events.jsonl"
cp "$HERE"/bravo/cycles/* "$DEST/b/state/cycles/"
cp "$HERE/bravo/events.jsonl" "$DEST/b/state/events.jsonl"
cp "$HERE"/charlie/cycles/* "$DEST/c/state/cycles/"
mkdir "$DEST/c/state/events.jsonl"
