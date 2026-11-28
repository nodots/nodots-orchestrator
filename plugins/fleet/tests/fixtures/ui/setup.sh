#!/usr/bin/env bash
# The ui fixture fleet, set up at test time:  bash setup.sh <dest> [<live pid>]
#
# Every later UI package and gate reads this fixture and may not edit it. The
# files here are templates; this script copies them to <dest>, an empty or
# absent directory outside the repo, so no run writes into the tree:
#
#   <dest>/fleet/fleet.config.json   repo acme/host, epic 1; targets acme/api and acme/web;
#                                    workers a, b (local) and jack (external); no coordinators
#   <dest>/fleet/state/              state.json, cycles/ (five records), logs/12-1.log
#   <dest>/fleet/api                 a git repo for target acme/api, on main
#   <dest>/fleet/worktrees/api-p1-2  worker a's worktree, made with git worktree add on feat/p1-2
#   <dest>/gh-root/                  the stub directories behind fixtures/ui/gh; set
#                                    GH_STUB_ROOT to it
#   <dest>/bin/gh                    an executable that runs fixtures/ui/gh; set GH_BIN to it
#
# In state.json, @ROOT@ becomes <dest>/fleet and @LIVE_PID@ becomes <live pid>
# (default: this script's parent, the caller), so worker a's session is alive
# for as long as the caller runs.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
DEST=${1:?usage: setup.sh <dest> [<live pid>]}
LIVE_PID=${2:-$PPID}
case "$LIVE_PID" in ''|*[!0-9]*) echo "setup.sh: live pid must be a number, got [$LIVE_PID]" >&2; exit 64 ;; esac

mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi

cp -R "$HERE/fleet" "$DEST/fleet"
cp -R "$HERE/gh-root" "$DEST/gh-root"
ROOT="$DEST/fleet"

# The substitution values are paths and a number; the sed delimiter | is
# refused in the path so it cannot end the expression.
case "$ROOT" in *'|'*|*'&'*|*'\'*) echo "setup.sh: $ROOT holds a character sed would read" >&2; exit 64 ;; esac
STATE="$ROOT/state/state.json"
sed -e "s|@ROOT@|$ROOT|g" -e "s|\"@LIVE_PID@\"|$LIVE_PID|g" "$STATE" > "$STATE.tmp"
mv "$STATE.tmp" "$STATE"
chmod 700 "$ROOT/state"

# GH_BIN is spawned directly, so it must be executable whatever mode the
# checkout gave fixtures/ui/gh.
mkdir -p "$DEST/bin"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$HERE/gh" > "$DEST/bin/gh"
chmod 755 "$DEST/bin/gh"

# Target acme/api's clone, and worker a's worktree on the package branch.
git init -q -b main "$ROOT/api"
git -C "$ROOT/api" -c user.name=fixture -c user.email=fixture@example.invalid commit -q --allow-empty -m "fixture: acme/api"
mkdir -p "$ROOT/worktrees"
git -C "$ROOT/api" worktree add -q -b feat/p1-2 "$ROOT/worktrees/api-p1-2"
