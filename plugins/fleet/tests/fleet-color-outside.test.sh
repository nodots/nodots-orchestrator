#!/usr/bin/env bash
# The fleet color outside the UI (G0.5): a fleet's tmux worker windows and its
# ntfy notices carry the fleet color (G0.3), `cfg.color` or
# defaultColor(repo, epic).
#
# What is proved:
#   H. the hex values: launch.FLEET_HEX is the dark value of every name in the
#      UI's palette (ui/src/palette.js), name for name. fleetColor(cfg) is
#      cfg.color, or defaultColor(cfg.repo, cfg.epic) without one; fleetHex is
#      its dark hex.
#   U. spawnTmux against a recording tmux stub: after the window is made, two
#      set-window-option calls on its target set window-status-style and
#      window-status-current-style to fg=<hex>. Without a color no option is
#      set. A color that is not "#" and six lowercase hex digits is not sent
#      to tmux. A style call that fails returns the window with styleError
#      and does not throw.
#   N. ntfy: with a recording curl and the stub ntfy server, the POST carries
#      Tags: <name>,<emoji tag> for a color that has an ntfy emoji tag, and
#      Tags: <name> for one that has none. With no `color` key the name is
#      defaultColor(repo, epic), the one GET /api/fleets shows
#      (fleet-color.test.sh). The desktop notice carries no color.
#   L. a launch into tmux (real tmux behind a wrapper stub): both window styles
#      are the fleet color's hex, read back with show-window-options; with no
#      `color` key it is the default color's. With the wrapper failing
#      set-window-option the launch is still running in its window, and the
#      worker log holds one line naming the failure.
#
# L needs tmux. Without it: SKIP, and a failure when CI is set (N-D6).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
SOCK="fleet-color-$$"
export FLEET_TMUX_SOCKET="$SOCK"
# No user layer: an operator's own defaults.json must not reach these loads.
export FLEET_USER_CONFIG="$TMP/no-user-layer.json"
SERVER_PID=

# --- reaping (T0.2), as launch-tmux.test.sh ------------------------------------
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
register_pid() { # <pid>
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
registered_live() {
  local pid=${1##*/} st want
  st=$(ps -o stat= -p "$pid" 2> /dev/null); st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ] || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "$pid" 2> /dev/null)" = "$want" ]
}
reap_registered() {
  local f i=0 live=() still
  for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && live+=("$f"); done
  for f in ${live[@]+"${live[@]}"}; do kill -TERM "${f##*/}" 2> /dev/null; done
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 50 ]; do
    sleep 0.1; i=$((i + 1))
    still=()
    for f in "${live[@]}"; do registered_live "$f" && still+=("$f"); done
    live=(${still[@]+"${still[@]}"})
  done
  for f in ${live[@]+"${live[@]}"}; do kill -KILL "${f##*/}" 2> /dev/null; done
}
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2> /dev/null
  reap_registered
  if command -v tmux > /dev/null 2>&1; then
    env -u TMUX tmux -f /dev/null -L "$SOCK" kill-server 2> /dev/null
    rm -f "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/$SOCK"
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

L="require('$SRC/launch')"
PAL="require('$SRC/palette')"
js() { node -e "try { console.log($1) } catch (e) { console.log('ERR ' + e.message) }"; }

# --- H. the hex values -----------------------------------------------------------
# The UI's palette is an ES module; its dark values are read from its text.
UI_DARK=$(node -e '
  const t = require("fs").readFileSync(process.argv[1], "utf8");
  const out = [];
  for (const m of t.matchAll(/^\s*([a-z]+): \{ light: \x27[0-9a-f]{6}\x27, dark: \x27([0-9a-f]{6})\x27 \},$/gm)) out.push(`${m[1]}=#${m[2]}`);
  console.log(out.join(" "));
' "$FLEET_DIR/ui/src/palette.js")
assert_eq "10" "$(printf '%s\n' $UI_DARK | wc -l | tr -d ' ')" "the UI palette is read: ten names with a dark value"
assert_eq "$UI_DARK" "$(js "Object.entries($L.FLEET_HEX).map(([k, v]) => k + '=' + v).join(' ')")" "FLEET_HEX is the UI palette's dark value, name for name"
assert_eq "$(js "$PAL.COLOR_NAMES.join(' ')")" "$(js "Object.keys($L.FLEET_HEX).join(' ')")" "FLEET_HEX has every palette name, in order"
assert_eq "green #a3ebb3" "$(js "$L.fleetColor({color:'green',repo:'acme/host',epic:1}) + ' ' + $L.fleetHex({color:'green',repo:'acme/host',epic:1})")" "a set color gives its name and dark hex"
DEFAULT=$(js "$PAL.defaultColor('acme/host', 1)")
DEFAULT_HEX=$(js "$L.FLEET_HEX[$PAL.defaultColor('acme/host', 1)]")
assert_contains " $(js "$PAL.COLOR_NAMES.join(' ')") " " $DEFAULT " "the default color of acme/host#1 is a palette name"
assert_ne "green" "$DEFAULT" "the default color of acme/host#1 is not the color the launch fixture sets"
assert_eq "$DEFAULT $DEFAULT_HEX" "$(js "$L.fleetColor({repo:'acme/host',epic:1}) + ' ' + $L.fleetHex({repo:'acme/host',epic:1})")" "without color the name and hex are defaultColor(repo, epic)'s"

# --- U. spawnTmux against a recording stub -----------------------------------------
# The stub records each argv as one JSON line. has-session fails (no session),
# new-session prints a pane pid and a target, set-window-option fails while
# $TMP/style-fail exists.
USTUB="$TMP/tmux-stub"
cat > "$USTUB" <<SH
#!/usr/bin/env bash
node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\n")' "$TMP/tmux-calls.jsonl" "\$@"
for a in "\$@"; do
  case "\$a" in
    has-session) exit 1 ;;
    new-session) echo "4242 fleet-x:0"; exit 0 ;;
    set-window-option) if [ -f "$TMP/style-fail" ]; then echo "stub: no such window" >&2; exit 1; fi; exit 0 ;;
  esac
done
exit 0
SH
chmod +x "$USTUB"
# spawn <color js> -> JSON of spawnTmux's result, or "ERR <message>"
spawn() { rm -f "$TMP/tmux-calls.jsonl"; js "JSON.stringify(require('$SRC/exec').spawnTmux({tmux:'$USTUB',socket:'s',session:'fleet-x',window:'T1.3',argv:['true']$1}))"; }
styles() { node -e 'console.log(require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).filter(a=>a.includes("set-window-option")).map(a=>a.slice(a.indexOf("set-window-option")).join(" ")).join("\n"))' "$TMP/tmux-calls.jsonl"; }
OUT=$(spawn ",color:'#84f7f6'")
assert_eq '{"pid":4242,"target":"fleet-x:0","socket":"s"}' "$OUT" "spawnTmux with a color returns the window as before"
assert_eq "set-window-option -t =fleet-x:0 window-status-style fg=#84f7f6
set-window-option -t =fleet-x:0 window-status-current-style fg=#84f7f6" "$(styles)" "both window styles are set to fg=<hex> on the new window"
assert_eq "new-session" "$(node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse);console.log(l[1].find(a=>/^(new|set)-/.test(a)))' "$TMP/tmux-calls.jsonl")" "the window is made before it is styled"
OUT=$(spawn "")
assert_eq '{"pid":4242,"target":"fleet-x:0","socket":"s"}' "$OUT" "spawnTmux without a color returns the window"
assert_eq "" "$(styles)" "without a color no window option is set"
OUT=$(spawn ",color:'#{pane_pid}'")
assert_eq "" "$(styles)" "a color that is not # and six hex digits is not sent to tmux"
assert_contains "$OUT" '"styleError":"color [#{pane_pid}] is not' "the refused color is reported as styleError"
assert_contains "$OUT" '"pid":4242' "the refused color leaves the window started"
touch "$TMP/style-fail"
OUT=$(spawn ",color:'#84f7f6'")
rm -f "$TMP/style-fail"
assert_contains "$OUT" '"pid":4242,"target":"fleet-x:0"' "a style failure does not throw: the window is returned"
assert_contains "$OUT" '"styleError":"tmux -L s set-window-option window-status-style for window T1.3 failed: stub: no such window; the window keeps the default style"' "the style failure is returned as styleError, naming the option and tmux's message"

# --- N. ntfy -------------------------------------------------------------------------
REAL_CURL=$(command -v curl)
assert_nonempty "$REAL_CURL" "curl is installed (the recorder runs the real one)"
STUB="$TMP/stub"; REC="$TMP/rec"; NTFY="$TMP/ntfy"
mkdir -p "$STUB" "$REC" "$NTFY" "$TMP/clone"
cp "$HERE/stubs/notify-recorder.sh" "$STUB/curl"; cp "$HERE/stubs/notify-recorder.sh" "$STUB/notifier"; chmod +x "$STUB/curl" "$STUB/notifier"
export NOTIFY_RECORDER_DIR="$REC" NOTIFY_RECORDER_CURL="$REAL_CURL"
node "$HERE/stubs/ntfy-server.js" "$NTFY" & SERVER_PID=$!
wait_for_file "$NTFY/port" 10 && _pass "the stub ntfy server listens" || _fail "the stub ntfy server listens" "no port file"
PORT=$(cat "$NTFY/port")
# nconf <file> <top-level JSON members, each with a leading comma, or nothing>
nconf() {
  cat > "$1" <<JSON
{ "repo": "acme/host", "epic": 1, "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone" }],
  "workers": { "a": { "mode": "local" } }, "pluginRoot": "$PLUGIN", "stateDir": "$TMP/nstate",
  "notify": { "desktop": true, "ntfy": { "server": "http://127.0.0.1:$PORT", "topic": "fleet-test" } }$2 }
JSON
}
# send <config> <ntfy|desktop>: one notice through src/notify.js; prints ok or the error.
send() {
  CURL_BIN="$STUB/curl" FLEET_NOTIFIER_BIN="$STUB/notifier" node -e '
    const { loadConfig } = require(process.argv[1] + "/config");
    const notify = require(process.argv[1] + "/notify");
    const cfg = loadConfig(process.argv[2]);
    const msg = { title: "fleet: alarm x", body: "b", click: null };
    const r = process.argv[3] === "ntfy" ? notify.sendNtfy(cfg, msg) : notify.sendDesktop(cfg, msg, "linux");
    console.log(r.ok ? "ok" : r.error);
  ' "$SRC" "$1" "$2" 2>&1
}
lastreq() { node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse);const r=l[l.length-1];console.log(eval(process.argv[2]))' "$NTFY/requests.jsonl" "$1"; }
lastcall() { node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse).filter(c=>c.name===process.argv[2]);const c=l[l.length-1];console.log(eval(process.argv[3]))' "$REC/calls.jsonl" "$1" "$2"; }

nconf "$TMP/green.json" ', "color": "green"'
assert_eq "ok" "$(send "$TMP/green.json" ntfy)" "an ntfy notice of a green fleet is sent"
assert_eq "green,green_circle" "$(lastreq 'r.headers.tags')" "the POST carries Tags: the color name and its emoji tag"
assert_eq "fleet: alarm x" "$(lastreq 'r.headers.title')" "the Title is unchanged"
nconf "$TMP/teal.json" ', "color": "teal"'
assert_eq "ok" "$(send "$TMP/teal.json" ntfy)" "an ntfy notice of a teal fleet is sent"
assert_eq "teal" "$(lastreq 'r.headers.tags')" "a color with no emoji tag sends the name alone"
nconf "$TMP/plain.json" ''
assert_eq "ok" "$(send "$TMP/plain.json" ntfy)" "an ntfy notice of a fleet with no color key is sent"
assert_eq "$DEFAULT" "$(lastreq 'r.headers.tags.split(",")[0]')" "with no color key the tag is defaultColor(repo, epic)"
assert_eq "$(js "require('$SRC/notify').ntfyTags({repo:'acme/host',epic:1})")" "$(lastreq 'r.headers.tags')" "a config object with no color gives the same Tags as the loaded one"
ALL_TAGS=$(js "$PAL.COLOR_NAMES.map(n => require('$SRC/notify').ntfyTags({color:n})).join(' ')")
assert_eq "red,red_circle orange,orange_circle gold,yellow_circle green,green_circle teal blue,large_blue_circle purple,purple_circle pink brown,brown_circle slate" "$ALL_TAGS" "the Tags of every palette name"
assert_eq "ok" "$(send "$TMP/green.json" desktop)" "a desktop notice of a green fleet is sent"
assert_eq "-- fleet: alarm x b" "$(lastcall notifier 'c.argv.join(" ")')" "the desktop notice is unchanged: title and body, no color"

# --- L. a launch into tmux -------------------------------------------------------------
if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP fleet-color-outside launch: tmux not found\n'
  finish
fi
REAL_TMUX=$(command -v tmux)
tx() { "$REAL_TMUX" -f /dev/null -L "$SOCK" "$@"; }

git init -q --bare -b main "$TMP/remote.git"
rmdir "$TMP/clone"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

CREC="$TMP/crec"; mkdir -p "$TMP/gh" "$CREC"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
printf '#!/usr/bin/env bash\nexec node "%s/stubs/claude-stream.js" "$@"\n' "$HERE" > "$STUB/claude"; chmod +x "$STUB/claude"
# tmux: the real one, except that set-window-option fails while $TMP/style-fail exists.
cat > "$STUB/tmux" <<SH
#!/usr/bin/env bash
if [ -f "$TMP/style-fail" ]; then
  for a in "\$@"; do [ "\$a" = set-window-option ] && { echo "stub: told to fail the style" >&2; exit 1; }; done
fi
exec "$REAL_TMUX" "\$@"
SH
chmod +x "$STUB/tmux"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" CURL_BIN="$STUB/curl" TMUX_BIN="$STUB/tmux"
export CLAUDE_STUB_RECORD_DIR="$CREC"
export CLAUDE_STUB_MODES='{"T1.3":"hold:600000","T1.4":"hold:600000","T1.5":"hold:600000"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"

body() { printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":[],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"; }
node - "$TMP/gh" "$(body feat/t1-3-color)" "$(body feat/t1-4-color)" "$(body feat/t1-5-color)" <<'JS'
const fs = require('fs'); const [dir, b13, b14, b15] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 12, title: 'T1.3 Green', body: b13, state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:a'] },
  { number: 13, title: 'T1.4 Style fails', body: b14, state: 'OPEN', labels: [] },
  { number: 14, title: 'T1.5 Default color', body: b15, state: 'OPEN', labels: [] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

# lconf <file> <stateDir> <extra members>
lconf() {
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 3, "worktreesDir": "$TMP/wt", "stateDir": "$2",
  "pluginRoot": "$PLUGIN", "maxEscalations": 2, "noMovementLimit": 5, "sessionTimeoutMinutes": 60,
  "killGraceSeconds": 2, "workerTerminal": "tmux",
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }$3
}
JSON
}
lconf "$TMP/fleet.green.json" "$TMP/state" ', "color": "green"'
lconf "$TMP/fleet.plain.json" "$TMP/state" ''
session() { node -e "const s=require('$TMP/state/state.json').sessions[$1]; console.log($2)"; }
# style <issue> <option>: the option's value on that session's window.
style() { tx show-window-options -v -t "$(session "$1" 's.terminal.target')" "$2" 2>&1; }
cycle() { (cd "$TMP" && node "$FLEET" cycle --apply --json --config "$1"); }

OUT=$(cycle "$TMP/fleet.green.json" 2>"$TMP/cycle1.err")
wait_for_file "$CREC/T1.3.json" || _fail "the first worker started" "no $CREC/T1.3.json; $(cat "$TMP/cycle1.err")"
register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
register_pid "$(session 12 's.pid')"
assert_eq "running" "$(session 12 's.status')" "the launch into tmux is running"
assert_eq "fg=#a3ebb3" "$(style 12 window-status-style)" "window-status-style is the fleet color's hex"
assert_eq "fg=#a3ebb3" "$(style 12 window-status-current-style)" "window-status-current-style is the fleet color's hex"
assert_not_contains "$(cat "$TMP/state/logs/12-1.log" 2>/dev/null)" "fleet: tmux" "a styled launch logs no style failure"

# A style failure: the launch succeeds, with a log line.
for l in agent-ready cell:queued worker:a; do "$STUB/gh" issue edit 13 --add-label "$l" > /dev/null; done
touch "$TMP/style-fail"
OUT=$(cycle "$TMP/fleet.green.json" 2>"$TMP/cycle2.err")
rm -f "$TMP/style-fail"
wait_for_file "$CREC/T1.4.json" || _fail "the worker whose style failed started" "no $CREC/T1.4.json; $(cat "$TMP/cycle2.err")"
register_pid "$(session 13 's.pid')"
assert_eq "running tmux" "$(session 13 's.status + " " + (s.terminal && s.terminal.kind)')" "a style failure leaves the launch successful"
assert_contains "$OUT" '"attempt": 1' "the cycle reports the launch"
assert_not_contains "$OUT" '"stage": "tmux"' "the cycle reports no tmux launch failure"
assert_eq "T1.3,T1.4" "$(tx list-windows -a -F '#{window_name}' 2>&1 | sort | paste -sd, -)" "the unstyled window exists beside the styled one"
LOGLINE=$(command grep -c '^fleet: tmux -L .* set-window-option window-status-style for window T1.4 failed: stub: told to fail the style; the window keeps the default style$' "$TMP/state/logs/13-1.log" 2>/dev/null)
assert_eq "1" "$LOGLINE" "the worker log holds one line naming the style failure"
assert_contains "$(cat "$TMP/cycle2.err")" "set-window-option window-status-style for window T1.4 failed" "the cycle's stderr names the style failure"
assert_ne "fg=#a3ebb3" "$(style 13 window-status-style)" "the window whose style failed is not styled"

# No color key: the default color, the one GET /api/fleets shows.
for l in agent-ready cell:queued worker:a; do "$STUB/gh" issue edit 14 --add-label "$l" > /dev/null; done
OUT=$(cycle "$TMP/fleet.plain.json" 2>"$TMP/cycle3.err")
wait_for_file "$CREC/T1.5.json" || _fail "the worker of the fleet with no color key started" "no $CREC/T1.5.json; $(cat "$TMP/cycle3.err")"
register_pid "$(session 14 's.pid')"
assert_eq "fg=$DEFAULT_HEX" "$(style 14 window-status-style)" "with no color key window-status-style is the default color's hex"
assert_eq "fg=$DEFAULT_HEX" "$(style 14 window-status-current-style)" "with no color key window-status-current-style is the default color's hex"

finish
