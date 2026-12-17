#!/usr/bin/env bash
# Fixture test for `fleet export` (L0.1): src/snapshot.js and the export
# subcommand of bin/fleet.js, on a copy of the ui fixture fleet (fixtures/ui/,
# set up by its setup.sh) with the fixture gh. The snapshot is compared with
# what fleet-ui's read API answers for the same fleet; no network.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
CLI="$FLEET/bin/fleet.js"
UI="$FLEET/bin/fleet-ui.js"
SNAP="$FLEET/src/snapshot.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
# tree_sum <dir> -- one checksum over every file's path and bytes under <dir>.
tree_sum() { (cd "$1" && find . -type f | LC_ALL=C sort | while read -r f; do printf '%s\n' "$f"; cat "$f"; done) | cksum; }

FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
ROOT="$FX/fleet"
CFG="$ROOT/fleet.config.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
CALLS="$GH_STUB_ROOT/calls.log"

# --- the reference answers: fleet-ui's read API on the same fleet ---------------------------
FLEET_UI_DIST="$TMP/no-dist" node "$UI" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
get() { curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT$1"; }
REF_PK=$(get /api/fleets/fleet/packages)
REF_CY=$(get '/api/fleets/fleet/cycles?limit=20')
REF_AL=$(get /api/fleets/fleet/alarms)
kill "${PIDS[0]}" 2>/dev/null; PIDS=()
assert_eq "12" "$(printf '%s' "$REF_PK" | js 'b.packages.length')" "reference: fleet-ui answers the fixture's 12 packages"
assert_eq "5" "$(printf '%s' "$REF_CY" | js 'b.cycles.length')" "reference: the fixture's 5 cycle records"

STATE_SUM=$(cksum < "$ROOT/state/state.json")
CYCLES_SUM=$(tree_sum "$ROOT/state/cycles")
: > "$CALLS"

# --- fleet export --out ------------------------------------------------------------------------
mkdir -p "$TMP/out"
OUT="$TMP/out/snapshot.json"
ERR=$(node "$CLI" export --config "$CFG" --out "$OUT" --host fixture-host 2>&1 >/dev/null); RC=$?
assert_eq "0" "$RC" "fleet export --out exits 0 ($ERR)"
assert_file "$OUT" "fleet export --out writes the file"
assert_eq "600" "$(stat -c '%a' "$OUT" 2>/dev/null || stat -f '%Lp' "$OUT")" "the snapshot's mode is 0600"
assert_eq "snapshot.json" "$(ls -A "$TMP/out" | tr '\n' ' ' | sed 's/ $//')" "no temporary file is left beside it"
S=$(cat "$OUT" 2>/dev/null || echo '{}')
assert_eq '{"ok":true,"problems":[]}' "$(node -e "console.log(JSON.stringify(require('$SNAP').validate(JSON.parse(require('fs').readFileSync('$OUT', 'utf8')))))" 2>&1)" "the snapshot passes validate"
assert_eq "fleet-snapshot/1 fixture-host" "$(printf '%s' "$S" | js '[b.schema, b.host].join(" ")')" "schema and --host"
assert_eq "true" "$(printf '%s' "$S" | js 'new Date(b.at).toISOString() === b.at')" "at is an ISO time"
assert_eq '{"repo":"acme/host","epic":1,"targets":["acme/api","acme/web"],"workers":{"a":"local","b":"local","jack":"external"}}' "$(printf '%s' "$S" | js 'b.fleet')" "fleet: repo, epic, targets and each worker's mode"
assert_eq '["closed","title"] false' "$(printf '%s' "$S" | js 'JSON.stringify(Object.keys(b.epic).sort()) + " " + b.epic.closed')" "epic: title and closed only, no body"
assert_eq "$(printf '%s' "$REF_PK" | js 'b.packages')" "$(printf '%s' "$S" | js 'b.packages.packages')" "packages.packages equals GET /packages"
assert_eq "$(printf '%s' "$REF_PK" | js 'b.edges')" "$(printf '%s' "$S" | js 'b.packages.edges')" "packages.edges equals GET /packages"
assert_eq "false" "$(printf '%s' "$S" | js '"fleet" in b.packages')" "packages carries no fleet field"
assert_eq "$(printf '%s' "$REF_CY" | js 'b.cycles.map(c => c.cycleId)')" "$(printf '%s' "$S" | js 'b.cycles.map(c => c.cycleId)')" "cycle ids equal GET /cycles?limit=20"
assert_eq "$(printf '%s' "$REF_AL" | js 'b.open')" "$(printf '%s' "$S" | js 'b.alarms.open')" "alarms.open equals GET /alarms open"
assert_eq "$(printf '%s' "$REF_AL" | js 'b.resolved')" "$(printf '%s' "$S" | js 'b.alarms.resolved')" "alarms.resolved equals GET /alarms resolved"
assert_eq "12:true 13:false 20:false" "$(printf '%s' "$S" | js 'b.sessions.sessions.map(s => s.issue + ":" + s.alive).join(" ")')" "sessions: each session and whether it is alive"
assert_eq "false" "$(printf '%s' "$S" | js '"stateDir" in b.sessions')" "sessions carries no stateDir"

# --- nothing that must not leave the machine -------------------------------------------------
LD3='pid worktree stateDir log logFile logPath exitPath out before sessionId transcript env token'
FOUND=$(printf '%s' "$S" | LD3="$LD3" node -e '
  const bad = new Set(process.env.LD3.split(" ")); const hits = [];
  const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (bad.has(k)) hits.push(k); walk(x); } };
  walk(JSON.parse(require("fs").readFileSync(0, "utf8"))); console.log("hits:" + [...new Set(hits)].join(","));')
assert_eq "hits:" "$FOUND" "no L-D3 key at any depth"
STRS=$(printf '%s' "$S" | node -e '
  const out = []; const walk = v => { if (typeof v === "string") out.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); walk(x); } };
  walk(JSON.parse(require("fs").readFileSync(0, "utf8"))); console.log(out.join("\n"));')
assert_contains "$STRS" "acme/host" "every string and key of the snapshot is read"
assert_empty "$(printf '%s\n' "$STRS" | grep '^/')" "no string starts with /"
assert_empty "$(printf '%s\n' "$STRS" | grep -F "$FX")" "no string holds the fixture root"
assert_empty "$(printf '%s\n' "$STRS" | grep -F "$HOME")" "no string holds \$HOME"
assert_not_contains "$S" "$FX" "the file holds no fixture path"

# --- read-only ---------------------------------------------------------------------------------
assert_nonempty "$(cat "$CALLS")" "export reads the tracker"
assert_contains "$(cat "$CALLS")" '"issue","view","1"' "export reads the epic"
WRITES=$(grep -E '"(edit|comment|create|close|reopen|merge|label|delete|ready|review)"' "$CALLS")
assert_empty "$WRITES" "calls.log holds no write call"
assert_empty "$(grep -E '^\["pr","(edit|comment|create|close|merge|ready|review)"' "$CALLS")" "calls.log holds no pr write"
assert_empty "$(cat "$GH_STUB_ROOT"/*/writes.log "$GH_STUB_ROOT/writes.log" 2>/dev/null)" "every stub writes.log is empty"
assert_eq "$STATE_SUM" "$(cksum < "$ROOT/state/state.json")" "state.json is unchanged byte for byte"
assert_eq "$CYCLES_SUM" "$(tree_sum "$ROOT/state/cycles")" "cycles/ is unchanged byte for byte"

# --- --dry-run -----------------------------------------------------------------------------------
mkdir -p "$TMP/cwd"
DRY=$(cd "$TMP/cwd" && node "$CLI" export --config "$CFG" --dry-run --host fixture-host 2>"$TMP/dry.err"); RC=$?
assert_eq "0" "$RC" "fleet export --dry-run exits 0 ($(cat "$TMP/dry.err"))"
strip() { js '(delete b.at, delete b.packages.fetchedAt, b)'; }
assert_eq "12 fixture-host" "$(printf '%s' "$DRY" | strip | js 'b.packages.packages.length + " " + b.host')" "--dry-run prints a snapshot"
assert_eq "$(printf '%s' "$S" | strip)" "$(printf '%s' "$DRY" | strip)" "--dry-run prints the same object (at and fetchedAt aside)"
assert_empty "$(ls -A "$TMP/cwd")" "--dry-run creates no file"
assert_eq "snapshot.json" "$(ls -A "$TMP/out" | tr '\n' ' ' | sed 's/ $//')" "--dry-run writes nothing beside the earlier snapshot"
assert_eq "$STATE_SUM" "$(cksum < "$ROOT/state/state.json")" "--dry-run leaves state.json unchanged"

# --- usage ---------------------------------------------------------------------------------------
node "$CLI" export --config "$CFG" > /dev/null 2>&1; assert_eq "64" "$?" "neither --out nor --dry-run: exit 64"
node "$CLI" export --config "$CFG" --out "$TMP/x.json" --dry-run > /dev/null 2>&1; assert_eq "64" "$?" "--out and --dry-run together: exit 64"
node "$CLI" export --config "$CFG" --out > /dev/null 2>&1; assert_eq "64" "$?" "--out with no file: exit 64"
node "$CLI" export --config "$CFG" --dry-run --host > /dev/null 2>&1; assert_eq "64" "$?" "--host with no label: exit 64"
node "$CLI" export --config "$CFG" --dry-run --bogus > /dev/null 2>&1; assert_eq "64" "$?" "an unknown option: exit 64"
assert_eq "" "$(ls "$TMP"/x.json 2>/dev/null)" "a refused export writes no file"
HELP=$(node "$CLI" help 2>&1)
assert_contains "$HELP" "fleet export [--config <file>] [--out <file> | --dry-run] [--host <label>]" "usage lists fleet export"
assert_contains "$HELP" "[--drop <dir>[#<label>] ...]" "usage lists fleet ui --drop"
assert_contains "$(node "$CLI" export --config "$CFG" --dry-run 2>/dev/null | js 'b.host')" "$(hostname)" "without --host, host is os.hostname()"

# --- scrub and validate, as a module -------------------------------------------------------------
UNIT=$(SNAP="$SNAP" node <<'JS'
const os = require('os');
const s = require(process.env.SNAP);
const r = s.scrub({ a: { pid: 1, keep: 'x', deep: [{ worktree: '/w', env: { A: 1 }, ok: 'acme/api' }] }, note: `see ${os.homedir()}/x`, list: ['/etc/passwd', 'C:\\Users\\x'] });
const out = [
  s.SCHEMA,
  JSON.stringify(r.value),
  JSON.stringify(r.leaks),
  JSON.stringify(s.scrub({ 'odd key': '/abs' }).leaks),
  s.validate({}).ok,
  s.validate({ schema: 'fleet-snapshot/2' }).problems.some(p => /schema/.test(p)),
  s.validate(null).ok,
];
console.log(out.join('\n'));
JS
)
assert_eq "fleet-snapshot/1" "$(printf '%s\n' "$UNIT" | sed -n 1p)" "SCHEMA is fleet-snapshot/1"
assert_eq '{"a":{"keep":"x","deep":[{"ok":"acme/api"}]},"note":"see '"$HOME"'/x","list":["/etc/passwd","C:\\Users\\x"]}' "$(printf '%s\n' "$UNIT" | sed -n 2p)" "scrub removes L-D3 keys at any depth and keeps the rest"
assert_eq '["$.note","$.list[0]","$.list[1]"]' "$(printf '%s\n' "$UNIT" | sed -n 3p)" "scrub lists each string that is an absolute path or holds the home directory, by JSON path"
assert_eq '["$[\"odd key\"]"]' "$(printf '%s\n' "$UNIT" | sed -n 4p)" "a key that is not an identifier is quoted in the JSON path"
assert_eq "false" "$(printf '%s\n' "$UNIT" | sed -n 5p)" "validate refuses an empty object"
assert_eq "true" "$(printf '%s\n' "$UNIT" | sed -n 6p)" "validate names a wrong schema"
assert_eq "false" "$(printf '%s\n' "$UNIT" | sed -n 7p)" "validate refuses null"
BROKEN=$(node -e "
  const s = require('$SNAP'); const o = JSON.parse(require('fs').readFileSync('$OUT', 'utf8'));
  const p = (f) => { const c = JSON.parse(JSON.stringify(o)); f(c); return s.validate(c).problems.join(' | '); };
  console.log([
    p(c => { c.fleet.epic = 'one'; }),
    p(c => { c.epic.closed = 'no'; }),
    p(c => { c.cycles.reverse(); }),
    p(c => { c.alarms.open = []; }),
    p(c => { c.sessions.stateDir = '/x'; }),
    p(c => { c.packages.edges = [{ from: 1 }]; }),
  ].join('\n'));
")
assert_contains "$(printf '%s\n' "$BROKEN" | sed -n 1p)" "fleet.epic" "validate names a fleet.epic that is not a number"
assert_contains "$(printf '%s\n' "$BROKEN" | sed -n 2p)" "epic.closed" "validate names an epic.closed that is not a boolean"
assert_contains "$(printf '%s\n' "$BROKEN" | sed -n 3p)" "newest first" "validate names cycles out of order"
assert_contains "$(printf '%s\n' "$BROKEN" | sed -n 4p)" "alarms" "validate names alarms that disagree with the cycles"
assert_contains "$(printf '%s\n' "$BROKEN" | sed -n 5p)" "stateDir" "validate names a removed key that is present"
assert_contains "$(printf '%s\n' "$BROKEN" | sed -n 6p)" "packages.edges" "validate names a malformed edge"

# --- a tracker read that fails -------------------------------------------------------------------
mv "$GH_STUB_ROOT/acme__web" "$GH_STUB_ROOT/acme__web.off"
ERR=$(node "$CLI" export --config "$CFG" --out "$TMP/out/fail.json" 2>&1 >/dev/null); RC=$?
assert_eq "70" "$RC" "a failed tracker read: exit 70"
assert_contains "$ERR" "acme/web" "the error names the read that failed"
assert_eq "" "$(ls "$TMP/out/fail.json" 2>/dev/null)" "a failed tracker read writes no file"
mv "$GH_STUB_ROOT/acme__web.off" "$GH_STUB_ROOT/acme__web"

# --- a leak: a cycle record with an unlisted key holding an absolute path --------------------------
NEWEST="$ROOT/state/cycles/20261128T080000Z-0005.json"
node -e "const f = process.argv[1]; const r = JSON.parse(require('fs').readFileSync(f, 'utf8')); r.scratchDir = process.argv[2]; require('fs').writeFileSync(f, JSON.stringify(r, null, 2));" "$NEWEST" "$ROOT/scratch"
rm -f "$OUT"
ERR=$(node "$CLI" export --config "$CFG" --out "$OUT" 2>&1 >/dev/null); RC=$?
assert_eq "70" "$RC" "a leak: exit 70"
assert_contains "$ERR" '$.cycles[0].scratchDir' "the error names the leak's JSON path"
assert_not_contains "$ERR" "$ROOT/scratch" "the error does not print the leaked value"
assert_eq "" "$(ls -A "$TMP/out")" "a leak writes no file"
DRY=$(node "$CLI" export --config "$CFG" --dry-run 2>/dev/null); RC=$?
assert_eq "70" "$RC" "a leak under --dry-run: exit 70"
assert_empty "$DRY" "a leak under --dry-run prints nothing to stdout"

finish
