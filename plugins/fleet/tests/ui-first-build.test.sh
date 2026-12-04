#!/usr/bin/env bash
# fleet ui on a plugin installed from git, which has no ui/dist (#344). With no
# $FLEET_UI_DIST, fleet-ui builds the UI into <plugin root>/ui/dist before it
# serves: `npm ci` when ui/node_modules is absent, then `npm run build`, in the
# plugin's own ui folder. npm's output goes to stderr; stdout is the URL alone.
# A build that fails is exit 70 with a command that names the plugin's ui
# folder, and no server starts. A stub npm on PATH stands in for npm.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

# install <dir>: the plugin as the marketplace installs it: its files from git, no ui/dist, no node_modules.
install() {
  mkdir -p "$1/ui"
  cp -R "$FLEET/bin" "$FLEET/src" "$1/"
  cp "$FLEET/ui/package.json" "$FLEET/ui/package-lock.json" "$1/ui/"
}
ROOT="$TMP/cache/market/fleet/0.7.0"
install "$ROOT"

# npm stub: logs "<cwd> <args>"; `ci` makes node_modules; `run build` writes
# dist/index.html, or fails when NPM_STUB_FAIL names the step.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/npm" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "$PWD" "$*" >> "$NPM_STUB_LOG"
echo "npm stub: $*"
[ "${NPM_STUB_FAIL:-}" = "$*" ] && exit 1
case "$*" in
  ci) mkdir -p node_modules ;;
  "run build") mkdir -p dist && printf '<!doctype html><title>fleet</title>\n' > dist/index.html ;;
esac
SH
chmod +x "$TMP/bin/npm"
export NPM_STUB_LOG="$TMP/npm.log"
unset FLEET_UI_DIST

CFG="$TMP/fleet.config.json"
printf '{"repo":"acme/host","epic":1,"targets":[{"repo":"api","localPath":"./api"}],"workers":{"a":{"mode":"local"}},"pluginRoot":"%s"}\n' "$PLUGIN" > "$CFG"

# start <root> <out>: run that copy's fleet-ui; wait for the URL or its exit. Sets URL, RC.
start() {
  : > "$2"; RC=""
  PATH="$TMP/bin:$PATH" node "$1/bin/fleet-ui.js" --config "$CFG" --port 0 > "$2" 2> "$2.err" &
  local pid=$! i=0
  PIDS+=("$pid")
  until grep -q '^http://' "$2" 2>/dev/null; do
    if ! kill -0 "$pid" 2>/dev/null; then wait "$pid"; RC=$?; break; fi
    [ "$i" -ge 150 ] && break
    sleep 0.1; i=$((i + 1))
  done
  URL=$(grep '^http://' "$2" | head -n 1)
}

# --- A. a fresh install: built, then served -------------------------------------------
: > "$NPM_STUB_LOG"
start "$ROOT" "$TMP/a.out"
assert_eq "$ROOT/ui ci
$ROOT/ui run build" "$(cat "$NPM_STUB_LOG")" "A: npm ci, then npm run build, in the plugin's ui folder"
assert_file "$ROOT/ui/dist/index.html" "A: the build is in <plugin root>/ui/dist"
assert_contains "$(cat "$TMP/a.out.err")" "no UI build at $ROOT/ui/dist; building it in $ROOT/ui" "A: stderr says it is building, and where"
assert_contains "$(cat "$TMP/a.out.err")" "npm stub: run build" "A: npm's output goes to stderr"
assert_eq "1" "$(wc -l < "$TMP/a.out" | tr -d ' ')" "A: stdout holds the URL line alone"
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
assert_eq "200" "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/")" "A: GET / is 200"

# --- B. built already: no npm --------------------------------------------------------------
: > "$NPM_STUB_LOG"
start "$ROOT" "$TMP/b.out"
assert_ne "" "$URL" "B: the server starts"
assert_eq "" "$(cat "$NPM_STUB_LOG")" "B: a plugin with a build runs no npm"

# --- C. node_modules present, no dist: build without ci ------------------------------------
rm -rf "$ROOT/ui/dist"
: > "$NPM_STUB_LOG"
start "$ROOT" "$TMP/c.out"
assert_eq "$ROOT/ui run build" "$(cat "$NPM_STUB_LOG")" "C: with node_modules, npm run build alone"

# --- D. the build fails: exit 70, the command, no server -----------------------------------
ROOT2="$TMP/cache/market/fleet/0.7.1"
install "$ROOT2"
: > "$NPM_STUB_LOG"
NPM_STUB_FAIL="run build" start "$ROOT2" "$TMP/d.out"
assert_eq "70" "$RC" "D: a failed build exits 70"
assert_eq "" "$URL" "D: no server starts"
assert_contains "$(cat "$TMP/d.out.err")" "npm run build in $ROOT2/ui failed" "D: the failure names the step and the folder"
assert_contains "$(cat "$TMP/d.out.err")" "Build the UI with: npm --prefix $ROOT2/ui ci && npm --prefix $ROOT2/ui run build" "D: the command names the plugin's own ui folder"

# --- E. $FLEET_UI_DIST set: no build -------------------------------------------------------
: > "$NPM_STUB_LOG"
FLEET_UI_DIST="$TMP/nowhere" start "$ROOT2" "$TMP/e.out"
assert_ne "" "$URL" "E: with FLEET_UI_DIST the server starts"
assert_eq "" "$(cat "$NPM_STUB_LOG")" "E: with FLEET_UI_DIST no npm runs"

finish
