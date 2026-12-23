#!/usr/bin/env bash
# The tmux check in fleet doctor (#476). With `workerTerminal: "tmux"`, doctor
# checks the tmux binary with `tmux -V`, the flag tmux takes, as loadConfig
# does; tmux has no `--version`. A detached config has no tmux in its bins, and
# doctor prints no tmux line.
#
# The tmux stub behaves as tmux 3.4 does: `-V` prints the version and exits 0;
# `--version` prints the usage to stderr and exits 1.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
assert_file "$FLEET" "fleet.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
cat > "$STUB/tmux" <<'SH'
#!/usr/bin/env bash
if [ "$#" -eq 1 ] && [ "$1" = "-V" ]; then echo "tmux 3.4"; exit 0; fi
echo "usage: tmux [-2CDlNuVv] [-c shell-command] [-f file] [-L socket-name]" >&2
exit 1
SH
chmod +x "$STUB/tmux"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" TMUX_BIN="$STUB/tmux"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE FLEET_STUB_LOGIN

node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]'); fs.writeFileSync(`${dir}/labels.json`, '{}');
fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '{}' > "$TMP/gh/ci.json"

# config <workerTerminal or empty>: write fleet.config.json.
config() {
  local term=""; [ -n "$1" ] && term="\"workerTerminal\": \"$1\","
  cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1, $term
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 99
}
JSON
}
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
tmux_line() { printf '%s\n' "$1" | grep -E '^(ok   |FAIL ) tmux '; }

# --- A. workerTerminal tmux: doctor checks tmux with -V ----------------------------
config tmux
OUT=$(fleet doctor 2>/dev/null)
assert_eq "ok    tmux ($STUB/tmux): tmux 3.4" "$(tmux_line "$OUT")" "A: the tmux line is ok with the version"
assert_empty "$(printf '%s\n' "$OUT" | grep '^FAIL  tmux')" "A: no tmux FAIL line"

# --- B. detached: no tmux line -----------------------------------------------------
config ''
OUT=$(fleet doctor 2>/dev/null)
assert_empty "$(tmux_line "$OUT")" "B: a detached config prints no tmux line"

finish
