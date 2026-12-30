#!/usr/bin/env bash
# Fixture test for GET /api/fleets/:id/blockers (A0.7): src/ui/routes/blockers.js
# on the fixture fleet of fixtures/ui/, with the BLOCKER.md files of
# fixtures/ui-blockers/. One entry per session whose worktree holds a BLOCKER.md
# in either place src/reap.js looks; recognized is what reap decides for it.
# Every path is the session record's (state.json), never the request's.
#
# The sessions, by issue:
#   12  the fixture's git worktree; no header, in the cell directory, untracked
#   13, 20  the fixture's closed sessions, their worktrees gone
#   30  a known Kind, at the worktree root
#   31  the root file is a symlink to a file outside the worktree
#   32  a Kind fleet does not know, in a file of more than 4000 characters
#   33  a session with no worktree
#   34  a file in both places: the root one is the one reap reads
#   35  the cell directory is a symlink to a directory outside the worktree
#   36  the root file is a symlink to a file inside the worktree
#   37  a worktree with no BLOCKER.md
#   38  the worktree path is itself a symlink to the worktree
#   39  BLOCKER.md is a directory
#   40  a dangling symlink at the root, and a file in the cell directory
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
MD="$FLEET/tests/fixtures/ui-blockers"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
ROOT="$FX/fleet"
CFG="$ROOT/fleet.config.json"
STATE="$ROOT/state/state.json"
WTS="$ROOT/worktrees"
OUT="$TMP/outside"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
export FLEET_UI_DIST="$TMP/no-dist"

# --- the worktrees ---------------------------------------------------------------------------
mkdir -p "$OUT/cell"
cp "$MD/outside.md" "$OUT/BLOCKER.md"
cp "$MD/outside.md" "$OUT/cell/BLOCKER.md"

# 12: written by the worker in its cell directory, on no commit of the branch.
CELL12="$WTS/api-p1-2/.agentic/cells/feat/p1-2"
mkdir -p "$CELL12"
cp "$MD/no-header.md" "$CELL12/BLOCKER.md"
assert_eq "?? .agentic/" "$(git -C "$WTS/api-p1-2" status --porcelain)" "#12: the BLOCKER.md is untracked in its git worktree"

mkdir -p "$WTS/p2-1"; cp "$MD/known.md" "$WTS/p2-1/BLOCKER.md"
mkdir -p "$WTS/p2-2"; ln -s "$OUT/BLOCKER.md" "$WTS/p2-2/BLOCKER.md"
mkdir -p "$WTS/p2-3"
{ cat "$MD/unknown-kind.md"; node -e "process.stdout.write('pad '.repeat(1500))"; } > "$WTS/p2-3/BLOCKER.md"
mkdir -p "$WTS/p2-5/.agentic/cells/feat/p2-5"
cp "$MD/known.md" "$WTS/p2-5/BLOCKER.md"; cp "$MD/no-header.md" "$WTS/p2-5/.agentic/cells/feat/p2-5/BLOCKER.md"
mkdir -p "$WTS/p2-6/.agentic/cells/feat"; ln -s "$OUT/cell" "$WTS/p2-6/.agentic/cells/feat/p2-6"
mkdir -p "$WTS/p2-7/notes"; cp "$MD/known.md" "$WTS/p2-7/notes/real.md"; ln -s notes/real.md "$WTS/p2-7/BLOCKER.md"
mkdir -p "$WTS/p2-8"; printf 'work\n' > "$WTS/p2-8/README.md"
mkdir -p "$WTS/p2-9-real"; cp "$MD/known.md" "$WTS/p2-9-real/BLOCKER.md"; ln -s "$WTS/p2-9-real" "$WTS/p2-9"
mkdir -p "$WTS/p2-10/BLOCKER.md"
mkdir -p "$WTS/p2-11/.agentic/cells/feat/p2-11"
ln -s "$WTS/p2-11/nowhere.md" "$WTS/p2-11/BLOCKER.md"; cp "$MD/no-header.md" "$WTS/p2-11/.agentic/cells/feat/p2-11/BLOCKER.md"

# --- the session records ---------------------------------------------------------------------
node -e "
const fs = require('fs');
const [file, wts] = process.argv.slice(1);
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const add = (issue, n, worktree) => { s.sessions[issue] = { issue, id: 'P2.' + n, worker: 'b', mode: 'local', status: 'closed', attempt: 1, tier: 'default', branch: 'feat/p2-' + n, worktree, pid: null, startedAt: '2026-12-01T08:00:00.000Z' }; };
for (let n = 1; n <= 11; n++) add(29 + n, n, n === 4 ? null : wts + '/p2-' + n);
fs.writeFileSync(file, JSON.stringify(s, null, 2));
" "$STATE" "$WTS"

# --- the server: the fixture fleet, a GitHub peer and a drop fleet ----------------------------
node "$BIN" --config "$CFG" --peer 'acme/fleet2#5@x' --drop "$FLEET/tests/fixtures/ui-drop/valid#lab" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config, a peer and a drop fleet" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
B=/api/fleets/fleet/blockers

assert_eq "200" "$(code "$B")" "GET $B: 200"
R=$(get "$B")
# entry <issue> <expression over e> -- the expression on the entry of one issue.
entry() { printf '%s' "$R" | js "(e => e ? ($2) : 'no entry')(b.blockers.find(x => x.issue === $1))"; }

assert_eq '["blockers"]' "$(printf '%s' "$R" | js 'Object.keys(b)')" "the answer is { blockers }"
assert_eq "12,30,31,32,34,35,36,38,39,40" "$(printf '%s' "$R" | js 'b.blockers.map(e => e.issue).join(",")')" "one entry per session whose worktree holds a BLOCKER.md"
assert_eq "true" "$(printf '%s' "$R" | js 'b.blockers.every(e => Object.keys(e).join(",") === "issue,package,path,recognized,text")')" "each entry is { issue, package, path, recognized, text }"

# --- a known Kind: recognized, and its text is not sent --------------------------------------
assert_eq "P2.1 $WTS/p2-1/BLOCKER.md true null" "$(entry 30 '[e.package, e.path, e.recognized, JSON.stringify(e.text)].join(" ")')" \
  "#30: a file with a known Kind at the worktree root is recognized, with no text"

# --- no header: not recognized, with its text; an untracked file is found ---------------------
assert_eq "P1.2 $CELL12/BLOCKER.md false" "$(entry 12 '[e.package, e.path, e.recognized].join(" ")')" \
  "#12: an untracked file with no header, in the cell directory, is found and is not recognized"
assert_eq "$(cat "$MD/no-header.md")" "$(entry 12 'e.text.replace(/\n$/, "")')" "#12: its text is the file's"

# --- a Kind fleet does not know: not recognized, the first 4000 characters --------------------
assert_eq "false 4000" "$(entry 32 '[e.recognized, e.text.length].join(" ")')" "#32: an unknown Kind is not recognized; a long file gives 4000 characters"
assert_eq "$(node -e "console.log(JSON.stringify(require('fs').readFileSync(process.argv[1], 'utf8').slice(0, 4000)))" "$WTS/p2-3/BLOCKER.md")" "$(entry 32 'JSON.stringify(e.text)')" \
  "#32: they are the file's first 4000 characters, not bytes"

# --- both places: the one reap reads ----------------------------------------------------------
assert_eq "$WTS/p2-5/BLOCKER.md true" "$(entry 34 '[e.path, e.recognized].join(" ")')" "#34: a file in both places gives one entry, the root file's"
assert_eq "1" "$(printf '%s' "$R" | js 'b.blockers.filter(e => e.issue === 34).length')" "#34: one entry"
assert_eq "$WTS/p2-11/.agentic/cells/feat/p2-11/BLOCKER.md false" "$(entry 40 '[e.path, e.recognized].join(" ")')" \
  "#40: a dangling symlink at the root is no file, as for reap: the cell directory's file is the entry"

# --- symlinks ---------------------------------------------------------------------------------
assert_eq "$WTS/p2-2/BLOCKER.md null null" "$(entry 31 '[e.path, JSON.stringify(e.recognized), JSON.stringify(e.text)].join(" ")')" \
  "#31: a symlink to a file outside the worktree is named and not read: recognized and text are null"
assert_eq "$WTS/p2-6/.agentic/cells/feat/p2-6/BLOCKER.md null null" "$(entry 35 '[e.path, JSON.stringify(e.recognized), JSON.stringify(e.text)].join(" ")')" \
  "#35: a cell directory that is a symlink out of the worktree: its file is named and not read"
assert_not_contains "$R" "OUTSIDE-THE-WORKTREE-MARKER" "no text of a file outside a worktree is in the answer"
assert_not_contains "$R" "$OUT" "nor is its path"
assert_eq "$WTS/p2-7/BLOCKER.md true" "$(entry 36 '[e.path, e.recognized].join(" ")')" "#36: a symlink to a file inside the worktree is read"
assert_eq "$WTS/p2-9/BLOCKER.md true" "$(entry 38 '[e.path, e.recognized].join(" ")')" "#38: a worktree path that is a symlink: its file is inside it, and is read"
assert_eq "$WTS/p2-10/BLOCKER.md null null" "$(entry 39 '[e.path, JSON.stringify(e.recognized), JSON.stringify(e.text)].join(" ")')" \
  "#39: a BLOCKER.md that is a directory is named and not read"

# --- no entry -----------------------------------------------------------------------------------
assert_eq "no entry" "$(entry 33 'e.path')" "#33: a session with no worktree gives no entry"
assert_eq "no entry no entry" "$(entry 13 'e.path') $(entry 20 'e.path')" "#13, #20: a worktree that is gone gives no entry"
assert_eq "no entry" "$(entry 37 'e.path')" "#37: a worktree with no BLOCKER.md gives no entry"

# --- recognized is reap's decision ---------------------------------------------------------------
REAP=$(node -e "
const fs = require('fs');
const { blockerFor } = require(process.argv[1] + '/src/reap');
const s = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).sessions;
const out = {};
for (const x of Object.values(s)) {
  if (!x.worktree || [31, 35, 39].includes(x.issue)) continue;
  const b = blockerFor(x);
  if (b) out[x.issue] = { path: b.path, recognized: b.known };
}
console.log(JSON.stringify(out));
" "$FLEET" "$STATE")
assert_eq "$REAP" "$(printf '%s' "$R" | js 'Object.fromEntries(b.blockers.filter(e => e.recognized !== null).map(e => [e.issue, { path: e.path, recognized: e.recognized }]))')" \
  "every file that is read: the path and the decision are reap.blockerFor's"

# --- the paths are the session records', never the request's -------------------------------------
assert_eq "$R" "$(get "$B?worktree=$OUT&path=$OUT/BLOCKER.md&issue=31")" "a path in the query changes nothing"
assert_eq "404" "$(code "$B/31")" "an extra segment: 404"
assert_eq "404" "$(code "$B/$(node -e "console.log(encodeURIComponent('$OUT/BLOCKER.md'))")")" "a path given as a segment: 404"
assert_eq "404" "$(code "/api/fleets/nope/blockers")" "an unknown fleet: 404"

# --- a peer is a 404 -------------------------------------------------------------------------------
assert_eq "404" "$(code "/api/fleets/peer-acme-fleet2-5/blockers")" "a GitHub peer: 404"
assert_contains "$(get "/api/fleets/peer-acme-fleet2-5/blockers" | js 'b.error')" "is a peer" "the 404 says it is a peer"
assert_eq "404" "$(code "/api/fleets/drop-lab/blockers")" "a drop fleet: 404"

# --- the route needs the token, and is a read -----------------------------------------------------
assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE$B")" "without the token: 401"
assert_eq "405" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" -d '{}' "$BASE$B")" "POST: 405"
BEFORE=$(cat "$STATE")
FILES=$(cd "$ROOT" && find . -not -path './api/.git/*' | sort)
: > "$GH_STUB_ROOT/calls.log"
get "$B" > /dev/null
assert_empty "$(cat "$GH_STUB_ROOT/calls.log")" "no tracker call"
assert_eq "$BEFORE" "$(cat "$STATE")" "state.json is unchanged"
assert_eq "$FILES" "$(cd "$ROOT" && find . -not -path './api/.git/*' | sort)" "no file is written or removed"

# --- read again on each request: a file removed, a file written ------------------------------------
rm "$WTS/p2-1/BLOCKER.md"
cp "$MD/known.md" "$WTS/p2-8/BLOCKER.md"
R=$(get "$B")
assert_eq "no entry" "$(entry 30 'e.path')" "#30: its BLOCKER.md removed, its entry is gone"
assert_eq "$WTS/p2-8/BLOCKER.md true" "$(entry 37 '[e.path, e.recognized].join(" ")')" "#37: a BLOCKER.md written since is found"

# --- no state.json: no sessions, no entries ---------------------------------------------------------
rm "$STATE"
assert_eq '{"blockers":[]}' "$(get "$B")" "a fleet with no state.json: no blockers"

finish
