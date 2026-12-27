#!/usr/bin/env bash
# Fixture test for a fleet's color (G0.3): the top-level `color` key takes one
# of the palette names (src/palette.js) and nothing else; without it the fleet
# gets defaultColor(repo, epic), a stable hash of "<repo>#<epic>" into the
# palette; GET /api/fleets (src/ui/model.js fleetList) carries the color for
# local, peer and drop fleets.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
CFG="require('$FLEET_DIR/src/config.js')"
PAL="require('$FLEET_DIR/src/palette.js')"
assert_file "$FLEET_DIR/src/palette.js" "src/palette.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
PLUGIN="$TMP/awp"
mkdir -p "$PLUGIN/.claude-plugin" "$TMP/clone"
printf '{"name":"x"}' > "$PLUGIN/.claude-plugin/plugin.json"
# No user layer: an operator's own defaults.json must not reach these loads.
export FLEET_USER_CONFIG="$TMP/no-user-layer.json"

# conf <file> <top-level JSON members, each with a leading comma, or nothing>
conf() {
  cat > "$1" <<JSON
{ "repo": "acme/host", "epic": 7, "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone" }],
  "workers": { "a": { "mode": "local" } }, "pluginRoot": "$PLUGIN"$2 }
JSON
}
load() { node -e "try { const c = $CFG.loadConfig('$1'); console.log($2) } catch (e) { console.log('ERR ' + e.message) }"; }
NAMES=$(node -e "console.log($PAL.COLOR_NAMES.join(', '))")

# --- the palette -----------------------------------------------------------------------
assert_eq "10" "$(node -e "console.log(new Set($PAL.COLOR_NAMES).size)")" "the palette has ten distinct names"
assert_contains "$NAMES" "teal" "teal is a palette name"

# --- the key ---------------------------------------------------------------------------
conf "$TMP/teal.json" ', "color": "teal"'
assert_eq "teal" "$(load "$TMP/teal.json" 'c.color')" "color: \"teal\" loads"
assert_eq "fleet:$TMP/teal.json" "$(load "$TMP/teal.json" 'c.sources.color')" "a color the file sets is the fleet layer's"
ALL_OK=yes
for n in $(node -e "console.log($PAL.COLOR_NAMES.join(' '))"); do
  conf "$TMP/each.json" ", \"color\": \"$n\""
  [ "$(load "$TMP/each.json" 'c.color')" = "$n" ] || ALL_OK="no ($n)"
done
assert_eq "yes" "$ALL_OK" "every palette name loads as color"

conf "$TMP/hex.json" ', "color": "#123456"'
assert_eq "ERR fleet config: color [#123456] must be one of $NAMES" "$(load "$TMP/hex.json" 'c.color')" "color: \"#123456\" fails naming the key and the names"
conf "$TMP/chartreuse.json" ', "color": "chartreuse"'
assert_eq "ERR fleet config: color [chartreuse] must be one of $NAMES" "$(load "$TMP/chartreuse.json" 'c.color')" "color: \"chartreuse\" fails naming the key and the names"
conf "$TMP/upper.json" ', "color": "Teal"'
assert_contains "$(load "$TMP/upper.json" 'c.color')" "ERR fleet config: color [Teal]" "a name in another case fails"
conf "$TMP/num.json" ', "color": 3'
assert_contains "$(load "$TMP/num.json" 'c.color')" "ERR fleet config: color [3]" "a number fails"
conf "$TMP/null.json" ', "color": null'
assert_contains "$(load "$TMP/null.json" 'c.color')" "ERR fleet config: color [null]" "null fails"

# --- not a user-layer key --------------------------------------------------------------
printf '{ "color": "teal" }\n' > "$TMP/user.json"
conf "$TMP/plain.json" ''
assert_contains "$(FLEET_USER_CONFIG="$TMP/user.json" node -e "try { $CFG.loadConfig('$TMP/plain.json'); console.log('accepted') } catch (e) { console.log(e.message) }")" "color is not a user-layer key" "color in the user layer fails"

# --- the default -----------------------------------------------------------------------
DEF=$(node -e "console.log($PAL.defaultColor('acme/host', 7))")
assert_contains "$NAMES" "$DEF" "defaultColor gives a palette name"
assert_eq "$DEF" "$(load "$TMP/plain.json" 'c.color')" "no color: the fleet gets defaultColor(repo, epic)"
assert_eq "$DEF" "$(load "$TMP/plain.json" 'c.color')" "no color: the same on a second load"
assert_eq "shipped" "$(load "$TMP/plain.json" 'c.sources.color')" "the default color is the shipped layer's"
# Pinned values: the hash is part of the contract the CLI (G0.5) and the UI share.
assert_eq "$DEF" "$(node -e "const p = $PAL; console.log(p.COLOR_NAMES[p.fnv1a('acme/host#7') % p.COLOR_NAMES.length])")" "defaultColor is FNV-1a of <repo>#<epic> into the palette"
assert_eq "811c9dc5 e40c292c" "$(node -e "const p = $PAL; console.log(p.fnv1a('').toString(16), p.fnv1a('a').toString(16))")" "fnv1a matches the published FNV-1a 32-bit vectors"
SPREAD=$(node -e "const p = $PAL; const s = new Set(); for (let e = 1; e <= 200; e++) s.add(p.defaultColor('acme/host', e)); console.log(s.size)")
assert_eq "10" "$SPREAD" "200 epics of one repo reach every palette name"
assert_ne "$(node -e "console.log($PAL.defaultColor('acme/host', 7))")" "$(node -e "console.log($PAL.defaultColor('acme/host', 8))")" "the next epic of the repo gets another color"

# --- GET /api/fleets carries the color -------------------------------------------------
conf "$TMP/local.json" ', "color": "pink"'
mkdir -p "$TMP/drop" "$TMP/empty-drop"
cp fixtures/ui-drop/valid/snapshot.json "$TMP/drop/snapshot.json"
LIST=$(node -e "
  const { createModel } = require('$FLEET_DIR/src/ui/model.js');
  const peers = require('$FLEET_DIR/src/ui/peers.js');
  const { loadConfig } = $CFG;
  const m = createModel();
  const fleets = [
    { file: '$TMP/local.json', config: loadConfig('$TMP/local.json') },
    { file: '$TMP/plain.json', config: loadConfig('$TMP/plain.json') },
    { file: 'peer:acme/other#12', peer: { spec: 'acme/other#12', repo: 'acme/other', epic: 12, account: null, coordinators: null } },
    peers.dropFleet('$TMP/drop#lab'),
    peers.dropFleet('$TMP/empty-drop#none'),
  ];
  console.log(JSON.stringify(m.fleetList(fleets).map(f => [f.id, f.color])));
")
SNAP=$(node -e "const s = require('$TMP/drop/snapshot.json'); console.log($PAL.defaultColor(s.fleet.repo, s.fleet.epic))")
PEER=$(node -e "console.log($PAL.defaultColor('acme/other', 12))")
assert_eq "[[\"local\",\"pink\"],[\"plain\",\"$DEF\"],[\"peer-acme-other-12\",\"$PEER\"],[\"drop-lab\",\"$SNAP\"],[\"drop-none\",null]]" "$LIST" \
  "/api/fleets: a local fleet's color is its config's (set or default); a peer's and a drop's, the default of their repo and epic; a drop with no snapshot, null as its repo is"

finish
