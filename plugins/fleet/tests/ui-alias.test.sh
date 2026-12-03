#!/usr/bin/env bash
# Fixture test for the fleet ui alias (U3.4): `fleet ui` hands its arguments to bin/fleet-ui.js,
# fleet's usage lists it, and every flag in `fleet ui --help` is documented in the README and SKILL.
# No server starts: every check is --help or a usage error, so no port is bound and no gh runs.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FLEET_BIN="$FLEET/bin/fleet.js"
UI_BIN="$FLEET/bin/fleet-ui.js"
README="$FLEET/README.md"
SKILL="$FLEET/skills/fleet/SKILL.md"
DEV_GUIDE="$FLEET/../../docs/developer-guide.md"

TMP=$(mktemp -d)
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

# --- A. fleet ui --help exits 0 and names --peer -------------------------------------

HELP_OUT=$(node "$FLEET_BIN" ui --help 2>"$TMP/help.err"); HELP_RC=$?
assert_eq 0 "$HELP_RC" "fleet ui --help exits 0"
assert_contains "$HELP_OUT" "--peer" "fleet ui --help names --peer"
assert_empty "$(cat "$TMP/help.err")" "fleet ui --help writes nothing to stderr"

# The alias is a pass-through: its output is fleet-ui's own, byte for byte.
assert_eq "$(node "$UI_BIN" --help 2>&1)" "$HELP_OUT" "fleet ui --help prints what fleet-ui.js --help prints"

# --- B. the arguments reach fleet-ui.js unparsed -------------------------------------

# fleet-ui refuses a non-numeric --port with exit 64 and its own message: seeing that text
# proves the flag and its value were forwarded, not read by fleet.
PORT_ERR=$(node "$FLEET_BIN" ui --port abc 2>&1 >/dev/null); PORT_RC=$?
assert_eq 64 "$PORT_RC" "fleet ui --port abc is a usage error (exit 64)"
assert_contains "$PORT_ERR" "fleet-ui: --port needs a port number" "fleet ui forwards --port to fleet-ui.js"

HOST_ERR=$(node "$FLEET_BIN" ui --host 0.0.0.0 2>&1 >/dev/null); HOST_RC=$?
assert_eq 64 "$HOST_RC" "fleet ui --host is refused (exit 64)"
assert_contains "$HOST_ERR" "--host is refused" "fleet ui forwards --host to fleet-ui.js, which refuses it"

# --- C. fleet's usage lists the ui command ------------------------------------------

FLEET_HELP=$(node "$FLEET_BIN" --help 2>&1)
assert_contains "$FLEET_HELP" "fleet ui" "fleet --help lists the ui command"

# --- D. every flag in fleet ui --help is documented in the README and the SKILL -----

FLAGS=$(printf '%s\n' "$HELP_OUT" | grep -o -- '--[a-z][a-z-]*' | sort -u)
assert_nonempty "$FLAGS" "fleet ui --help names at least one flag"
for flag in $FLAGS; do
  if grep -q -- "$flag" "$README"; then _pass "README documents $flag"; else _fail "README documents $flag" "no mention of $flag in $README"; fi
  if grep -q -- "$flag" "$SKILL"; then _pass "SKILL documents $flag"; else _fail "SKILL documents $flag" "no mention of $flag in $SKILL"; fi
done

# --- E. the README, the SKILL and the developer guide name the alias ---------------

assert_contains "$(cat "$README")" "fleet ui" "README names fleet ui"
assert_contains "$(cat "$SKILL")" "fleet ui" "SKILL names fleet ui"
assert_contains "$(cat "$DEV_GUIDE")" "fleet ui" "developer guide names fleet ui"

finish
