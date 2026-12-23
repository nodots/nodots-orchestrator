#!/usr/bin/env bash
# Layered configuration (F0.5, #487): shipped defaults, then the user file
# (FLEET_USER_CONFIG, else ~/.config/fleet/defaults.json), then the fleet file,
# then each target. cfg.sources names the layer of each setting.
#
# What is proved:
#   I. lib.sh points FLEET_USER_CONFIG at a file that does not exist, so no
#      suite reads the operator's own file; ui/playwright.config.js sets it too.
#   U. a user file setting workerTerminal and permissions.allow applies to a
#      fleet config that sets neither; a fleet value replaces the user value;
#      models merge key by key; notify is replaced whole; env merges key by key
#      (user, then target); the decision-policy keys pass through.
#   P. allow rules from shipped, user and target all reach --allowedTools, each
#      with its layer; a user deny removes nothing from the allow list and
#      reaches --disallowedTools.
#   F. a user file with repo or targets fails naming the file and the key; a
#      file that is not JSON or cannot be read fails naming it; an absent file,
#      named or the default, is not an error; the default path is read.
#   S. checkConfigChange (the UI save) validates the fleet file alone.
#   D. fleet doctor prints "workerTerminal tmux (user:<file>)" and
#      "wipCap 3 (fleet:<file>)"; --json carries them; a user-layer
#      Bash(docker *) draws the broad-rule WARN naming the user file.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
USER_FIX="$HERE/fixtures/config-layers/user.json"
assert_file "$USER_FIX" "the user-layer fixture exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- I. isolation -----------------------------------------------------------------
assert_nonempty "${FLEET_USER_CONFIG:-}" "I: lib.sh sets FLEET_USER_CONFIG"
if [ -e "${FLEET_USER_CONFIG:-}" ]; then E=present; else E=absent; fi
assert_eq "absent" "$E" "I: the file lib.sh names does not exist"
assert_contains "$(cat "$FLEET_DIR/ui/playwright.config.js")" "process.env.FLEET_USER_CONFIG" "I: playwright.config.js sets FLEET_USER_CONFIG for the UI E2E server"

# A tmux that runs, so a user-layer workerTerminal tmux validates.
printf '#!/bin/sh\necho "tmux 3.4"\n' > "$TMP/tmux"; chmod +x "$TMP/tmux"
export TMUX_BIN="$TMP/tmux"

CFG="require('$FLEET_DIR/src/config')"
LAUNCH="require('$FLEET_DIR/src/launch')"
# load <user file> <fleet file> <js over c>: prints the result, or "ERR <message>".
load() { FLEET_USER_CONFIG="$1" node -e "try { const c = $CFG.loadConfig('$2'); console.log($3); } catch (e) { console.log('ERR ' + e.message); }"; }
# conf <file> <top-level members> <target members>
conf() {
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main"$3 }],
  "workers": { "a": { "mode": "local" } },
  "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state", "pluginRoot": "$PLUGIN"$2
}
JSON
}
U="user:$USER_FIX"

# --- U. merge ---------------------------------------------------------------------
conf "$TMP/plain.json" "" ""
F="fleet:$TMP/plain.json"
assert_eq "tmux" "$(load "$USER_FIX" "$TMP/plain.json" 'c.workerTerminal')" "U: a user workerTerminal applies to a fleet config that sets none"
assert_eq "$U" "$(load "$USER_FIX" "$TMP/plain.json" 'c.sources.workerTerminal')" "U: its layer is the user file"
assert_contains "$(load "$USER_FIX" "$TMP/plain.json" 'c.targets[0].permissions.allow.join("|")')" "Bash(npm test:*)" "U: a user allow rule applies to a target that sets none"
assert_eq "4 shipped" "$(load "$USER_FIX" "$TMP/plain.json" 'c.wipCap + " " + c.sources.wipCap')" "U: a setting no layer sets is shipped"
assert_eq "detached shipped" "$(load "$TMP/absent.json" "$TMP/plain.json" 'c.workerTerminal + " " + c.sources.workerTerminal')" "U: without a user file, workerTerminal is shipped"

conf "$TMP/fleet.json" ', "workerTerminal": "detached", "wipCap": 3, "models": { "cheapest": "fleet-cheapest" }' ""
F="fleet:$TMP/fleet.json"
assert_eq "detached|$F" "$(load "$USER_FIX" "$TMP/fleet.json" 'c.workerTerminal + "|" + c.sources.workerTerminal')" "U: a fleet value replaces the user value"
assert_eq "3|$F" "$(load "$USER_FIX" "$TMP/fleet.json" 'c.wipCap + "|" + c.sources.wipCap')" "U: wipCap from the fleet file"
assert_eq "fleet-cheapest|$F" "$(load "$USER_FIX" "$TMP/fleet.json" 'c.models.cheapest + "|" + c.sources["models.cheapest"]')" "U: models.cheapest from the fleet file"
assert_eq "user-strongest|$U" "$(load "$USER_FIX" "$TMP/fleet.json" 'c.models.strongest + "|" + c.sources["models.strongest"]')" "U: models.strongest from the user file (key by key)"
assert_eq "null|shipped" "$(load "$USER_FIX" "$TMP/fleet.json" 'c.models.default + "|" + c.sources["models.default"]')" "U: models.default shipped"
assert_eq "recommended|$U" "$(load "$USER_FIX" "$TMP/fleet.json" 'c.decisionPolicy + "|" + c.sources.decisionPolicy')" "U: decisionPolicy passes through from the user file"

printf '{"notify": {"desktop": true}}\n' > "$TMP/user-notify.json"
assert_eq "true|user:$TMP/user-notify.json" "$(load "$TMP/user-notify.json" "$TMP/plain.json" 'c.notify.desktop + "|" + c.sources.notify')" "U: a user notify applies to a fleet config that sets none"
conf "$TMP/fleet-notify.json" ', "notify": { "ntfy": { "server": "http://127.0.0.1:9", "topic": "t" } }' ""
assert_eq "false|fleet:$TMP/fleet-notify.json" "$(load "$TMP/user-notify.json" "$TMP/fleet-notify.json" 'c.notify.desktop + "|" + c.sources.notify')" "U: a fleet notify replaces the user notify whole"

conf "$TMP/env.json" "" ', "env": { "FLEET_LAYER_TEST": "target" }'
assert_eq "target|target" "$(load "$USER_FIX" "$TMP/env.json" 'c.targets[0].env.FLEET_LAYER_TEST + "|" + c.sources["targets[0].env.FLEET_LAYER_TEST"]')" "U: a target env value replaces the user one"
assert_eq "--max-old-space-size=4096|$U" "$(load "$USER_FIX" "$TMP/env.json" 'c.targets[0].env.NODE_OPTIONS + "|" + c.sources["targets[0].env.NODE_OPTIONS"]')" "U: a user env value the target does not set applies"
assert_eq "shipped" "$(load "$TMP/absent.json" "$TMP/plain.json" 'c.sources["targets[0].env.NODE_OPTIONS"]')" "U: an env value no layer sets is shipped"
assert_eq "undefined" "$(load "$TMP/absent.json" "$TMP/plain.json" 'c.targets[0].env')" "U: without user or target env, the target carries no env (launch adds the shipped value)"

# --- P. rules reach the worker --------------------------------------------------
conf "$TMP/perm.json" "" ', "permissions": { "allow": ["Bash(make:*)"] }'
ARGS=$(FLEET_USER_CONFIG="$USER_FIX" node -e "const c=$CFG.loadConfig('$TMP/perm.json'); console.log($LAUNCH.buildArgs(c,{prompt:'P',sessionId:'S',target:c.targets[0]}).join('\n'))")
ALLOWED=$(printf '%s\n' "$ARGS" | sed -n '/^--allowedTools$/,/^--disallowedTools$/p')
DENIED=$(printf '%s\n' "$ARGS" | sed -n '/^--disallowedTools$/,$p')
for r in 'Bash(git status:*)' 'Bash(npm test:*)' 'Bash(make:*)' 'Bash(git push:*)'; do
  assert_contains "$ALLOWED" "$r" "P: $r is passed after --allowedTools"
done
assert_contains "$DENIED" 'Bash(git push:*)' "P: the user deny Bash(git push:*) is passed after --disallowedTools"
assert_contains "$DENIED" 'Bash(gh pr merge:*)' "P: the shipped deny list is still passed"
layer() { FLEET_USER_CONFIG="$USER_FIX" node -e "const c=$CFG.loadConfig('$TMP/perm.json'); const e=c.sources['targets[0].permissions.$1'].find(x=>x.rule===process.argv[1]); console.log(e ? e.layer : 'none')" "$2"; }
assert_eq "shipped" "$(layer allow 'Bash(git status:*)')" "P: a shipped allow rule records shipped"
assert_eq "$U" "$(layer allow 'Bash(npm test:*)')" "P: a user allow rule records the user file"
assert_eq "target" "$(layer allow 'Bash(make:*)')" "P: a target allow rule records target"
assert_eq "$U" "$(layer deny 'Bash(git push:*)')" "P: a user deny rule records the user file"
assert_eq "shipped" "$(layer deny 'Bash(gh pr merge:*)')" "P: a shipped deny rule records shipped"

# --- F. what the user file may hold -------------------------------------------------
for key in repo targets; do
  printf '{"%s": 1}\n' "$key" > "$TMP/user-$key.json"
  OUT=$(load "$TMP/user-$key.json" "$TMP/plain.json" '"accepted"')
  assert_contains "$OUT" "ERR" "F: a user file with $key fails"
  assert_contains "$OUT" "$TMP/user-$key.json" "F: the failure names the user file ($key)"
  assert_contains "$OUT" "$key" "F: the failure names the key $key"
done
printf '{not json\n' > "$TMP/user-bad.json"
OUT=$(load "$TMP/user-bad.json" "$TMP/plain.json" '"accepted"')
assert_contains "$OUT" "ERR" "F: a user file that is not JSON fails"
assert_contains "$OUT" "$TMP/user-bad.json" "F: the failure names the file"
mkdir -p "$TMP/user-dir.json"
OUT=$(load "$TMP/user-dir.json" "$TMP/plain.json" '"accepted"')
assert_contains "$OUT" "ERR" "F: a user file that cannot be read fails"
assert_contains "$OUT" "$TMP/user-dir.json" "F: that failure names the file"
printf '{"workerTerminal": "screen"}\n' > "$TMP/user-badval.json"
OUT=$(load "$TMP/user-badval.json" "$TMP/plain.json" '"accepted"')
assert_contains "$OUT" "$TMP/user-badval.json" "F: a bad user value fails naming the file"
assert_contains "$OUT" "workerTerminal" "F: and naming the key"
assert_eq "accepted" "$(load "$TMP/absent.json" "$TMP/plain.json" '"accepted"')" "F: an absent FLEET_USER_CONFIG file is not an error"
mkdir -p "$TMP/home"
assert_eq "accepted" "$(env -u FLEET_USER_CONFIG HOME="$TMP/home" node -e "try { $CFG.loadConfig('$TMP/plain.json'); console.log('accepted') } catch (e) { console.log('ERR ' + e.message) }")" "F: an absent default file is not an error"
mkdir -p "$TMP/home/.config/fleet"; cp "$USER_FIX" "$TMP/home/.config/fleet/defaults.json"
assert_eq "tmux|user:$TMP/home/.config/fleet/defaults.json" "$(env -u FLEET_USER_CONFIG HOME="$TMP/home" node -e "const c=$CFG.loadConfig('$TMP/plain.json'); console.log(c.workerTerminal + '|' + c.sources.workerTerminal)")" "F: without FLEET_USER_CONFIG, ~/.config/fleet/defaults.json is read"

# --- S. the UI save validates the fleet file alone ------------------------------------
# A user workerTerminal tmux with a tmux that does not run fails a load; the save
# of the same fleet file does not read the user file, so it passes.
OUT=$(TMUX_BIN=/bin/false load "$USER_FIX" "$TMP/plain.json" '"accepted"')
assert_contains "$OUT" "ERR" "S: the load with the user layer reads the user workerTerminal"
assert_eq "accepted" "$(TMUX_BIN=/bin/false FLEET_USER_CONFIG="$USER_FIX" node -e "const fs=require('fs'); $CFG.checkConfigChange('$TMP/plain.json', JSON.parse(fs.readFileSync('$TMP/plain.json','utf8'))); console.log('accepted')" 2>&1)" "S: checkConfigChange does not read the user layer"

# --- D. doctor --------------------------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q -u origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$TMP/claude-log"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
unset CLAUDECODE
for f in issues.json prs.json; do printf '[]' > "$TMP/gh/$f"; done
for f in labels.json comments.json timeline.json ci.json; do printf '{}' > "$TMP/gh/$f"; done
: > "$TMP/gh/writes.log"

conf "$TMP/doctor.json" ', "wipCap": 3' ""
DOC=$(FLEET_USER_CONFIG="$USER_FIX" node "$FLEET" doctor --config "$TMP/doctor.json" 2>/dev/null)
assert_contains "$DOC" "effective config" "D: doctor prints an effective config section"
assert_contains "$DOC" "workerTerminal tmux ($U)" "D: workerTerminal tmux (user:<file>)"
assert_contains "$DOC" "wipCap 3 (fleet:$TMP/doctor.json)" "D: wipCap 3 (fleet:<file>)"
assert_contains "$DOC" "targets[0].permissions.allow Bash(npm test:*) ($U)" "D: a user allow rule is listed with its layer"
WARN=$(printf '%s\n' "$DOC" | grep '^WARN' | grep 'Bash(docker \*)')
assert_nonempty "$WARN" "D: a user-layer Bash(docker *) draws the broad-rule WARN"
assert_contains "$WARN" "$U" "D: the WARN names the user file"
assert_empty "$(printf '%s\n' "$DOC" | grep '^WARN' | grep 'Bash(npm test')" "D: a narrow user rule draws no WARN"

JSON_OUT=$(FLEET_USER_CONFIG="$USER_FIX" node "$FLEET" doctor --json --config "$TMP/doctor.json" 2>/dev/null)
pick() { printf '%s' "$JSON_OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); const e=r.effectiveConfig.find(x=>x.path===process.argv[1]); console.log(e ? e.value + ' (' + e.layer + ')' : 'none')" "$1"; }
assert_eq "tmux ($U)" "$(pick workerTerminal)" "D: --json carries workerTerminal tmux (user:<file>)"
assert_eq "3 (fleet:$TMP/doctor.json)" "$(pick wipCap)" "D: --json carries wipCap 3 (fleet:<file>)"
assert_contains "$(printf '%s' "$JSON_OUT" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(r.checks.filter(c=>c.level==='WARN').map(c=>c.label+' '+c.detail).join('\n'))")" "Bash(docker *)" "D: --json carries the broad-rule WARN"

finish
