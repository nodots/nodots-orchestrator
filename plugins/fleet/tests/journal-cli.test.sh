#!/usr/bin/env bash
# `fleet journal` (J0.10, #555): the journal (<stateDir>/events.jsonl,
# src/journal.js) read from the command line, on the inbox fixture's fleet
# alpha (tests/fixtures/ui-inbox/setup.sh).
#
# What is proved:
#   A. --json prints { events, skipped } as journal.read answers it: the seeded
#      events, then the ones `fleet unblock apply --apply` wrote.
#   B. --limit, --issue and --since filter, alone and together.
#   C. without --json: one line per event, oldest first; a note with a line
#      break stays on its event's line.
#   D. usage: --bogus, a positional, and a --limit, --issue or --since that is
#      not one exit 64 and print nothing on stdout.
#   E. no journal yet: no event, exit 0; a torn line is counted in skipped and
#      named on stderr.
#   F. the command writes nothing: events.jsonl and the tracker are as they were.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT

unset FLEET_CONFIG FLEET_UI_FLEET_BIN GH_BIN GH_STUB_DIR GH_STUB_REMOTE
export FLEET_STUB_LOGIN=coordinator

FX="$TMP/fx"
bash "$FLEET_DIR/tests/fixtures/ui-inbox/setup.sh" "$FX" > /dev/null || { _fail "setup.sh" "exited $?"; finish; }
A="$FX/a"; B="$FX/b"
fleet() { node "$FLEET" "$@" --config "$A/alpha.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
keys() { js 'b.events.map(e => e.type + " " + e.key)'; }
# read_json [options as JSON] -- journal.read on alpha's state, as one line of JSON.
read_json() { node -e "console.log(JSON.stringify(require('$SRC/journal').read('$A/state', ${1:-{\}})))"; }
SEEDED='"raised parked:4","cleared parked:4","raised parked:4","raised alarm:escalation-cap#5"'

# --- A. --json ---------------------------------------------------------------------------------
OUT=$(fleet journal --json 2> "$TMP/err"); RC=$?
assert_eq 0 "$RC" "fleet journal --json exits 0"
assert_eq "[$SEEDED]|0" "$(printf '%s' "$OUT" | js 'JSON.stringify(b.events.map(e => e.type + " " + e.key)) + "|" + b.skipped')" "--json: the seeded events, oldest first, and skipped"
assert_empty "$(cat "$TMP/err")" "--json: nothing on stderr"

BEFORE=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
fleet unblock apply --item held:6 --option ready --note "go
now" --apply > /dev/null 2>&1; RC=$?
assert_eq 0 "$RC" "fleet unblock apply --apply exits 0"
SUM=$(cksum < "$A/state/events.jsonl"); WRITES=$(cat "$A/gh/writes.log")
OUT=$(fleet journal --json 2> /dev/null)
assert_eq "[$SEEDED,\"answered held:6\",\"applied held:6\"]" "$(printf '%s' "$OUT" | keys)" "--json: the events fleet unblock apply --apply wrote follow"
assert_eq "$(read_json)" "$(printf '%s' "$OUT" | js 'JSON.stringify(b)')" "--json: the same events journal.read answers, every field"
assert_eq 'coordinator coordinator|ready|6' "$(printf '%s' "$OUT" | js '(e => [e.by, e.option, e.issue].join("|"))(b.events[4])')" "--json: the answer's who, option and issue"

# --- B. the filters -------------------------------------------------------------------------------
assert_eq '["applied held:6"]' "$(fleet journal --json --limit 1 | keys)" "--limit 1: the newest event"
assert_eq '["answered held:6","applied held:6"]' "$(fleet journal --json --issue 6 | keys)" "--issue 6: that issue's events"
assert_eq '["answered held:6","applied held:6"]' "$(fleet journal --json --since "$BEFORE" | keys)" "--since: the events at or after it"
assert_eq '["raised parked:4"]' "$(fleet journal --json --issue 4 --since 2026-12-12T00:00:00Z --limit 5 | keys)" "--issue, --since and --limit together"
assert_eq "$(read_json '{ issue: 4, limit: 2 }')" "$(fleet journal --json --issue 4 --limit 2 | js 'JSON.stringify(b)')" "--issue 4 --limit 2: what journal.read answers"
assert_eq '[]' "$(fleet journal --json --issue 99 | keys)" "--issue with no event: none"

# --- C. one line per event --------------------------------------------------------------------------
OUT=$(fleet journal 2> /dev/null); RC=$?
assert_eq 0 "$RC" "fleet journal exits 0"
assert_eq 6 "$(printf '%s\n' "$OUT" | wc -l | tr -d ' ')" "one line per event"
assert_eq '2026-12-10T09:00:00.000Z  raised  parked:4  #4 N3.4  N3.4 is parked' "$(printf '%s\n' "$OUT" | sed -n 1p)" "a raised line: when, type, key, issue and package, detail"
assert_eq '2026-12-11T09:00:00.000Z  cleared  parked:4  #4 N3.4' "$(printf '%s\n' "$OUT" | sed -n 2p)" "a cleared line: no detail, nothing after the package"
L5=$(printf '%s\n' "$OUT" | sed -n 5p)
assert_contains "$L5" "  answered  held:6  #6 P2.3  by coordinator coordinator  ready (Add agent-ready now)  go now" "an answered line: who, the option and its label, the note on the one line"
assert_contains "$(printf '%s\n' "$OUT" | sed -n 6p)" "  applied  held:6  #6 P2.3" "an applied line"
assert_eq 1 "$(fleet journal --limit 1 | wc -l | tr -d ' ')" "--limit 1 without --json: one line"
assert_empty "$(fleet journal --issue 99)" "no event: nothing printed"

# --- D. usage -----------------------------------------------------------------------------------------
refused() {  # refused <label> <args...>
  local label=$1; shift
  local out rc
  out=$(fleet journal "$@" 2> "$TMP/err"); rc=$?
  assert_eq "64|" "$rc|$out" "$label: exit 64, nothing on stdout"
  assert_contains "$(cat "$TMP/err")" "fleet journal: usage: fleet journal [--json] [--limit <n>] [--issue <n>] [--since <iso>]" "$label: the usage line"
}
refused "--bogus" --bogus
assert_contains "$(cat "$TMP/err")" "unknown option --bogus" "--bogus: named"
refused "--json --bogus" --json --bogus
refused "--apply" --apply
refused "a positional" list
refused "--limit 0" --limit 0
refused "--limit x" --limit x
refused "--limit -1" --limit -1
refused "--limit 1.5" --limit 1.5
refused "--issue x" --issue x
refused "--issue 0" --issue 0
refused "--since yesterday" --since yesterday
assert_contains "$(cat "$TMP/err")" "--since" "--since yesterday: named"
OUT=$(node "$FLEET" journal --config "$A/alpha.config.json" --limit 2> "$TMP/err"); RC=$?
assert_eq "64|" "$RC|$OUT" "--limit with no value: exit 64"
OUT=$(node "$FLEET" journal --config "$A/alpha.config.json" --since 2> "$TMP/err"); RC=$?
assert_eq "64|" "$RC|$OUT" "--since with no value: exit 64"
# --limit and --since take a value: the next argument is not a positional.
assert_eq 2 "$(node "$FLEET" journal --limit 2 --config "$A/alpha.config.json" | wc -l | tr -d ' ')" "--limit takes its value"
assert_contains "$(node "$FLEET" --help 2>&1)" "fleet journal [--json] [--limit <n>] [--issue <n>] [--since <iso>]" "fleet --help lists the command"

# --- F. nothing written -----------------------------------------------------------------------------------
assert_eq "$SUM" "$(cksum < "$A/state/events.jsonl")" "fleet journal left events.jsonl as it was"
assert_eq "$WRITES" "$(cat "$A/gh/writes.log")" "fleet journal wrote nothing to the tracker"

# --- E. no journal; a torn line ------------------------------------------------------------------------------
rm -f "$B/state/events.jsonl"
OUT=$(node "$FLEET" journal --json --config "$B/bravo.config.json" 2> "$TMP/err"); RC=$?
assert_eq '0|{"events":[],"skipped":0}' "$RC|$(printf '%s' "$OUT" | js 'JSON.stringify(b)')" "no journal: no event, exit 0"
OUT=$(node "$FLEET" journal --config "$B/bravo.config.json" 2> /dev/null); RC=$?
assert_eq '0|' "$RC|$OUT" "no journal, no --json: nothing printed, exit 0"
test ! -e "$B/state/events.jsonl"; assert_eq 0 "$?" "no journal: reading made no file"
printf '{"at":"2026-12-22T00:00:00.000Z","type":"rai' >> "$A/state/events.jsonl"
OUT=$(fleet journal --json 2> "$TMP/err"); RC=$?
assert_eq '0|1|6' "$RC|$(printf '%s' "$OUT" | js 'b.skipped + "|" + b.events.length')" "a torn line: counted in skipped, the events still printed"
OUT=$(fleet journal 2> "$TMP/err"); RC=$?
assert_eq "0|6" "$RC|$(printf '%s\n' "$OUT" | wc -l | tr -d ' ')" "a torn line, no --json: the events' lines, exit 0"
assert_contains "$(cat "$TMP/err")" "1 line skipped" "a torn line, no --json: the count on stderr"

finish
