#!/usr/bin/env bash
# Fixture test for the fleet-ui config route (U1.6): src/ui/routes/config.js.
#   GET /api/fleets/:id/config  -> { file, raw, loaded }
#   GET /api/fleets/:id/doctor  -> `fleet doctor --config <file>` as an async child of
#                                  $FLEET_UI_FLEET_BIN, at most once per 60 s, its lines
#                                  as { level, text }
# The server runs on the fixture fleet of U0.3 with a stub fleet command; no network.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
BIN="$FLEET/bin/fleet-ui.js"
ROUTE="$FLEET/src/ui/routes/config.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

FX="$TMP/fx"
bash "$FIX/setup.sh" "$FX" "$$" > /dev/null 2>&1 || { _fail "fixtures/ui/setup.sh sets the fixture up"; finish; }
CFG="$FX/fleet/fleet.config.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"

# A stub fleet command: records its argv, prints one line of each kind doctor
# prints, one line on stderr, and exits 1 (a doctor with a FAIL).
STUB="$TMP/fleet-stub.js"
export STUB_CALLS="$TMP/stub-calls.log"
: > "$STUB_CALLS"
cat > "$STUB" <<'EOF'
require('fs').appendFileSync(process.env.STUB_CALLS, JSON.stringify(process.argv.slice(2)) + '\n');
const wait = Number(process.env.STUB_SLEEP_MS || 0);
setTimeout(() => {
  process.stdout.write('ok    gh (gh): gh version 2.0.0\n');
  process.stdout.write('WARN  coordinators: not set; fleet trusts agent-ready, cell:* and worker:* from any account\n');
  process.stdout.write('FAIL  label cell:queued: run bootstrap-github-labels.sh\n');
  process.stdout.write('a line of no level\n');
  process.stderr.write('stub: a note on stderr\n');
  process.exit(1);
}, wait);
EOF

# --- the server ------------------------------------------------------------------------
FLEET_UI_FLEET_BIN="$STUB" FLEET_UI_DIST="$TMP/no-dist" node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }

# --- GET /api/fleets/:id/config ----------------------------------------------------------
C=$(get /api/fleets/fleet/config)
assert_eq "$CFG" "$(printf '%s' "$C" | js 'b.file')" "config: file is the config file's path"
assert_eq "$(js 'b' < "$CFG")" "$(printf '%s' "$C" | js 'b.raw')" "config: raw is the file's own JSON, key for key"
assert_eq "undefined" "$(printf '%s' "$C" | js 'String(b.raw.wipCap)')" "config: raw has no default filled in"
assert_eq "4 [] acme/api,acme/web $FX/fleet/state $FX/fleet/worktrees" \
  "$(printf '%s' "$C" | js '[b.loaded.wipCap, JSON.stringify(b.loaded.coordinators), b.loaded.targets.map(t => t.repo).join(","), b.loaded.stateDir, b.loaded.worktreesDir].join(" ")')" \
  "config: loaded is the loadConfig result (defaults filled, paths resolved)"
assert_eq "$(node -e "console.log(JSON.stringify(require('$FLEET/src/config').loadConfig('$CFG')))")" "$(printf '%s' "$C" | js 'b.loaded')" "config: loaded equals loadConfig(file)"
assert_eq "404" "$(code /api/fleets/nope/config)" "config: an unknown fleet id is a 404"
assert_eq "401" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/fleets/fleet/config")" "config: no token is a 401"

# --- GET /api/fleets/:id/doctor ----------------------------------------------------------
assert_eq "404" "$(code /api/fleets/nope/doctor)" "doctor: an unknown fleet id is a 404, and starts no child"
assert_eq "0" "$(wc -l < "$STUB_CALLS" | tr -d ' ')" "doctor: no child before the first request"
D=$(get /api/fleets/fleet/doctor)
assert_eq '[{"level":"ok","text":"gh (gh): gh version 2.0.0"},{"level":"warn","text":"coordinators: not set; fleet trusts agent-ready, cell:* and worker:* from any account"},{"level":"fail","text":"label cell:queued: run bootstrap-github-labels.sh"},{"level":"info","text":"a line of no level"},{"level":"stderr","text":"stub: a note on stderr"}]' \
  "$(printf '%s' "$D" | js 'b.lines')" "doctor: each line of the stubbed run, with its level"
assert_eq "1 false false" "$(printf '%s' "$D" | js '[b.exitCode, b.passed, b.timedOut].join(" ")')" "doctor: the exit code; a non-zero exit has not passed"
assert_eq "[\"doctor\",\"--config\",\"$CFG\"]" "$(cat "$STUB_CALLS")" "doctor: one child, run as doctor --config <file>"
D2=$(get /api/fleets/fleet/doctor)
assert_eq "1" "$(wc -l < "$STUB_CALLS" | tr -d ' ')" "doctor: a second request inside 60 s starts no child"
assert_eq "$(printf '%s' "$D" | js 'b')" "$(printf '%s' "$D2" | js 'b')" "doctor: the second request answers the first run's result"

# --- the 60 s window, concurrency and the timeout, on the runner with a fake clock --------
: > "$STUB_CALLS"
OUT=$(FLEET_UI_FLEET_BIN="$STUB" STUB_SLEEP_MS=300 node -e "
  const { createDoctorRunner } = require('$ROUTE');
  let t = 1000;
  const run = createDoctorRunner({ now: () => t });
  const calls = () => require('fs').readFileSync(process.env.STUB_CALLS, 'utf8').split('\n').filter(Boolean).length;
  (async () => {
    const [a, b] = await Promise.all([run('$CFG'), run('$CFG')]);
    const out = [calls(), a === b];
    t += 59999; await run('$CFG'); out.push(calls());
    t += 1; await run('$CFG'); out.push(calls());
    console.log(out.join(' '));
  })().catch(e => { console.log('error: ' + e.message); });
" 2>&1)
assert_eq "1 true 1 2" "$OUT" "doctor: two requests at once share one child; 59.999 s later none starts; at 60 s one does"

: > "$STUB_CALLS"
OUT=$(FLEET_UI_FLEET_BIN="$STUB" STUB_SLEEP_MS=10000 node -e "
  const { createDoctorRunner } = require('$ROUTE');
  const run = createDoctorRunner({ timeoutMs: 200 });
  const t0 = Date.now();
  run('$CFG').then(r => console.log([r.timedOut, r.passed, JSON.stringify(r.exitCode), r.signal, Date.now() - t0 < 5000].join(' ')), e => console.log('error: ' + e.message));
" 2>&1)
assert_eq "true false null SIGKILL true" "$OUT" "doctor: a run past its timeout is killed and reported as timed out, never passed"

# A child that exits at once while a grandchild holds its stdout open: the run
# still settles at the timeout, never hangs (the exit came before the timer).
HOLD="$TMP/fleet-hold.js"
cat > "$HOLD" <<'EOF'
require('child_process').spawn('sleep', ['3'], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();
process.stdout.write('ok    first line\n');
process.exit(0);
EOF
OUT=$(FLEET_UI_FLEET_BIN="$HOLD" node -e "
  const { createDoctorRunner } = require('$ROUTE');
  const t0 = Date.now();
  const run = createDoctorRunner({ timeoutMs: 300 });
  const p = run('$CFG');
  const timer = setTimeout(() => { console.log('hung'); process.exit(0); }, 2500);
  p.then(r => { clearTimeout(timer); console.log([r.timedOut, r.passed, r.exitCode, Date.now() - t0 < 2500].join(' ')); }, e => console.log('error: ' + e.message));
" 2>&1)
assert_eq "true false 0 true" "$OUT" "doctor: a child that exited while its pipes are held open settles at the timeout, not passed"

OUT=$(FLEET_UI_FLEET_BIN="$TMP/no-such-fleet.js" node -e "
  const { createDoctorRunner } = require('$ROUTE');
  createDoctorRunner()('$CFG').then(r => console.log([r.passed, r.exitCode, r.lines.some(l => l.level === 'stderr' && /no-such-fleet/.test(l.text))].join(' ')), e => console.log('error: ' + e.message));
" 2>&1)
assert_eq "false 1 true" "$OUT" "doctor: a fleet command that cannot load fails with its stderr shown"

finish
