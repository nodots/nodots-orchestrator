#!/usr/bin/env bash
# TV0 gate (#467): Phase 0 of program T, end to end through `fleet cycle --apply`.
# Each package (T0.1-T0.5) proved its own unit; this gate proves the seams:
# tmux launch to kill to nothing left, sync to label, cycle to epic body, and
# latch to resume to progress line. Every check is named for its assertion.
#
# The fleet: workerTerminal "tmux" on a private socket, two ready packages, T1.1
# (#11) and T1.2 (#12), and T1.3 (#13), which is never ready. The stubs:
# tests/stubs/gh.js, tests/stubs/claude-stream.js as CLAUDE_BIN (run by the
# relay, mode hold:60000), and tests/stubs/notify-recorder.sh as curl and as the
# notifier, so no notice leaves the machine. The epic body is fixtures/tv0/epic.md.
#
#   1. Hangup. One cycle launches both. `tmux kill-window` ends T1.1's relay and
#      stub within 10 s, `tmux kill-server` T1.2's. The next cycle reaps both
#      with the codes in their exit files. Nothing is left in TMUX_TMPDIR.
#   2. Label. T1.2's PR, open with no stamp, reads cell:active after one cycle
#      (from cell:queued), and cell:awaiting-review once stamped at its head.
#   3. Epic, one pass. T1.2's PR merges; one cycle checks that line only and
#      appends one progress line. The body is compared byte for byte with the
#      fixture carrying exactly those changes.
#   4. No churn. Idle cycles edit nothing. The latch and the resume give one
#      progress line each.
#   5. Refusals. No edit without --apply, none of a package issue, and none of a
#      region whose end marker is missing; the merged line is still checked.
#
# fixtures/tv0/revert-proof.sh shows this gate failing with a package reverted.
#
# Needs tmux. Without it: SKIP, and a failure when CI is set (N-D6).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
EPIC_SRC="$HERE/fixtures/tv0/epic.md"

if ! command -v tmux > /dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then _fail "1: tmux is installed" "CI is set and tmux is not found (N-D6)"; finish; fi
  printf 'SKIP gate-tv0: tmux not found\n'
  finish
fi

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
unset TMUX TMUX_PANE CLAUDECODE
# scripts/test.sh sets both directories (T0.2). Run alone, the test makes its
# own; the socket's under /tmp, to stay inside the 104-byte macOS limit.
OWN_TMUX_DIR=""
if [ -z "${TMUX_TMPDIR:-}" ]; then OWN_TMUX_DIR=$(mktemp -d /tmp/ftv.XXXXXX); export TMUX_TMPDIR="$OWN_TMUX_DIR"; fi
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
SOCK="fleet-tv0-test-$$"
export FLEET_TMUX_SOCKET="$SOCK"
SOCKDIR="$TMUX_TMPDIR/tmux-$(id -u)"
ST="$TMP/state"; WT="$TMP/wt"; CFG="$TMP/fleet.config.json"; EPIC_MD="$TMP/epic.md"
tx() { tmux -f /dev/null -L "$SOCK" "$@"; }

# --- reaping (T0.2) ------------------------------------------------------------
register_pid() { # <pid>
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
# alive <pid> — running and not a zombie.
alive() {
  local st
  st=$(ps -o stat= -p "$1" 2> /dev/null); st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ]
}
# registered_live <pid file> — alive, and the process that registered.
registered_live() {
  local want
  alive "${1##*/}" || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "${1##*/}" 2> /dev/null)" = "$want" ]
}
wait_gone() { # <pid> <timeout s>
  local i=0
  while alive "$1"; do
    [ "$i" -ge $(($2 * 10)) ] && return 1
    sleep 0.1; i=$((i + 1))
  done
}
# register_sessions — every relay the state names, and the tmux server.
register_sessions() {
  local p
  [ -f "$ST/state.json" ] && for p in $(node -e 'for (const s of Object.values(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sessions||{})) if (s.pid) console.log(s.pid)' "$ST/state.json"); do
    alive "$p" && register_pid "$p"
  done
  register_pid "$(tx display-message -p '#{pid}' 2> /dev/null)"
}
# reap_all — end every registered process, the server and its socket.
reap_all() {
  local f i=0 live=() still
  for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && live+=("$f"); done
  for f in ${live[@]+"${live[@]}"}; do kill -TERM "${f##*/}" 2> /dev/null; done
  while [ ${#live[@]} -gt 0 ] && [ $i -lt 70 ]; do
    sleep 0.1; i=$((i + 1))
    still=()
    for f in "${live[@]}"; do registered_live "$f" && still+=("$f"); done
    live=(${still[@]+"${still[@]}"})
  done
  for f in ${live[@]+"${live[@]}"}; do kill -KILL "${f##*/}" 2> /dev/null; done
  tx kill-server 2> /dev/null
  rm -f "$SOCKDIR/$SOCK"
  rmdir "$SOCKDIR" 2> /dev/null
}
cleanup() {
  reap_all
  [ -n "$OWN_TMUX_DIR" ] && rm -rf "$OWN_TMUX_DIR"
  rm -rf "$TMP"
}
trap cleanup EXIT

# --- the fixture fleet -----------------------------------------------------------
# The epic body is the fixture with a CR put on the one line that says it has it.
# Added here, so no git line-ending setting can strip it from a checkout.
awk '/^This line ends in CRLF/ { printf "%s\r\n", $0; next } { print }' "$EPIC_SRC" > "$EPIC_MD"
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2> /dev/null
git -C "$TMP/clone" checkout -q -b main 2> /dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

STUB="$TMP/stub"; REC="$TMP/rec"; NREC="$TMP/nrec"; GH="$TMP/gh"
mkdir -p "$STUB" "$GH" "$REC" "$NREC"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"
printf '#!/usr/bin/env bash\nexec node "%s/stubs/claude-stream.js" "$@"\n' "$HERE" > "$STUB/claude"
cp "$HERE/stubs/notify-recorder.sh" "$STUB/curl"; cp "$HERE/stubs/notify-recorder.sh" "$STUB/notifier"
chmod +x "$STUB/gh" "$STUB/claude" "$STUB/curl" "$STUB/notifier"
export GH_STUB_DIR="$GH" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_RECORD_DIR="$REC" NOTIFY_RECORDER_DIR="$NREC"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude" CURL_BIN="$STUB/curl" FLEET_NOTIFIER_BIN="$STUB/notifier"
# The curl stub records the call and runs this in place of curl: every send succeeds.
export NOTIFY_RECORDER_CURL=true
export CLAUDE_STUB_MODES='{"T1.1":"hold:60000","T1.2":"hold:60000"}'
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))' "$TMP/claude.json" "$TMP/clone"

# Sentinels: none may reach the settings region.
S_SERVER="sentinel-server.example.invalid"; S_TOPIC="sentinel-topic"; S_UI="sentinel-ui.example.invalid"; S_ENV="FLEET_TV0_SENTINEL_ENV"
export FLEET_TV0_SENTINEL_ENV="sentinel-value"

node - "$GH" "$EPIC_MD" <<'JS'
const fs = require('fs'); const [dir, epicMd] = process.argv.slice(2);
// Each package body also holds a checklist line and a region: fleet edits neither there.
const pkg = branch => `**Part of** #1 · **Phase 1 · x** · **Repo:** \`acme/api\`\n\n## Goal\nx\n\n- [ ] #12 · a line in a package body\n\n<!-- fleet:progress -->\n<!-- /fleet:progress -->\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: 'f', branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })}\n\`\`\`\n`;
const ready = ['agent-ready', 'cell:queued', 'worker:a'];
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: fs.readFileSync(epicMd, 'utf8'), state: 'OPEN', labels: ['epic'] },
  { number: 11, title: 'T1.1 Window killed', body: pkg('feat/t1-1-window'), state: 'OPEN', labels: ready },
  { number: 12, title: 'T1.2 Server killed', body: pkg('feat/t1-2-server'), state: 'OPEN', labels: ready },
  { number: 13, title: 'T1.3 Never merges', body: pkg('feat/t1-3-never'), state: 'OPEN', labels: [] },
], null, 2));
fs.writeFileSync(`${dir}/prs.json`, '[]');
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

# maxEscalations 0: a killed worker is reaped and held, so no relaunch follows.
cat > "$CFG" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 2, "worktreesDir": "$WT", "stateDir": "$ST",
  "pluginRoot": "$PLUGIN", "maxEscalations": 0, "noMovementLimit": 3, "sessionTimeoutMinutes": 60,
  "killGraceSeconds": 2, "workerTerminal": "tmux",
  "notify": { "desktop": true, "uiUrl": "http://$S_UI/", "fleetId": "tv0",
    "ntfy": { "server": "https://$S_SERVER", "topic": "$S_TOPIC", "tokenEnv": "$S_ENV" } },
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON

# --- helpers ------------------------------------------------------------------------
fleet() { (cd "$TMP" && node "$FLEET" "$@" --config "$CFG"); }
N=0
cycle() { N=$((N + 1)); fleet cycle --apply --json > "$TMP/out.json" 2> "$TMP/cycle-$N.err"; EXIT=$?; }
json() { node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(String(eval(process.argv[2])))' "$1" "$2" 2>&1; }
out() { json "$TMP/out.json" "$1"; }
session() { json "$ST/state.json" "(s => $2)(r.sessions[$1] || {})"; }
label() { # <issue> — its cell:* label in the tracker
  node -e 'const fs=require("fs"),[d,n]=process.argv.slice(1),o=JSON.parse(fs.readFileSync(`${d}/labels.json`,"utf8")); const l=o[n]||JSON.parse(fs.readFileSync(`${d}/issues.json`,"utf8")).find(i=>i.number===Number(n)).labels; process.stdout.write(l.filter(x=>x.startsWith("cell:")).join(","))' "$GH" "$1"
}
edits() { command grep -c '^edit-body ' "$GH/writes.log" || true; }
# save_body <file> — the epic body, byte for byte.
save_body() { node -e 'const fs=require("fs"),[d,f]=process.argv.slice(1); let b; try { b=JSON.parse(fs.readFileSync(`${d}/bodies.json`,"utf8"))[1]; } catch {} if (b===undefined) b=JSON.parse(fs.readFileSync(`${d}/issues.json`,"utf8"))[0].body; fs.writeFileSync(f,b)' "$GH" "$1"; }
# progress <body file> — the lines of its progress region.
progress() { awk '/^<!-- fleet:progress -->$/{on=1;next} /^<!-- \/fleet:progress -->$/{on=0} on' "$1"; }
checked() { command grep '^- \[x\] #' "$1" || true; }
open_pr() { # <pr> <issue> <branch> — opened by the worker, at its branch's real head
  local head; head=$(git --git-dir "$TMP/remote.git" rev-parse "refs/heads/$3")
  node -e 'const fs=require("fs"),[f,n,i,b,h]=process.argv.slice(1),p=JSON.parse(fs.readFileSync(f,"utf8")); p.push({number:Number(n),title:`[READY]: #${i}`,body:`Closes #${i}`,state:"OPEN",headRefName:b,headRefOid:h,isDraft:false,url:"u",repo:"acme/api"}); fs.writeFileSync(f,JSON.stringify(p,null,2))' "$GH/prs.json" "$1" "$2" "$3" "$head"
}
merge_pr() { "$GH_BIN" pr merge "$1" --repo acme/api --merge && "$GH_BIN" issue close "$2" --repo acme/host; }
# expect_body <base file> <out file> <progress lines file or -> <issue>... — the base
# with those issues' lines checked, the settings region holding renderSettings(cfg)
# and, given a file, the progress region holding its lines. Plain string edits on
# the known fixture, not epic-body.js, so the comparison is independent of it.
expect_body() {
  node -e '
    const fs = require("fs");
    const [fleetDir, cfgPath, base, outFile, prog, ...issues] = process.argv.slice(1);
    const cfg = require(`${fleetDir}/src/config`).loadConfig(cfgPath);
    const settings = require(`${fleetDir}/src/epic-body`).renderSettings(cfg);
    let b = fs.readFileSync(base, "utf8");
    const swap = (from, to) => { if (b.split(from).length !== 2) throw new Error(`not once in the base: ${from}`); b = b.replace(from, () => to); };
    const region = (name, text) => {
      const open = `\n<!-- fleet:${name} -->\n`, close = `\n<!-- /fleet:${name} -->\n`;
      const s = b.indexOf(open), e = b.indexOf(close);
      if (s < 0 || e < 0) throw new Error(`no region ${name} in the base`);
      b = b.slice(0, s + open.length) + text + b.slice(e);
    };
    for (const n of issues) swap(`\n- [ ] #${n} · `, `\n- [x] #${n} · `);
    region("settings", settings);
    if (prog !== "-") region("progress", fs.readFileSync(prog, "utf8").replace(/\n$/, ""));
    fs.writeFileSync(outFile, b);
  ' "$FLEET_DIR" "$CFG" "$@"
}
assert_same() { # <expected file> <actual file> <label>
  if cmp -s "$1" "$2"; then _pass "$3"; else _fail "$3" "$(diff "$1" "$2" 2>&1 | head -20)"; fi
}

assert_eq 1 "$(node -e 'process.stdout.write(String((require("fs").readFileSync(process.argv[1],"utf8").match(/\r\n/g)||[]).length))' "$EPIC_MD")" "3: the fixture epic has one CRLF line"

# --- 5. a dry run edits nothing, with settings to write ------------------------------
fleet cycle --json > "$TMP/out.json" 2> "$TMP/dry.err"
assert_eq 0 $? "5: the dry run exits 0"
assert_contains "$(out 'r.epic.changes.map(c=>c.type).join()')" "settings" "5: the dry run reports the settings change it would make"
assert_eq 0 "$(edits)" "5: a cycle without --apply logs no edit-body"

# --- 1. hangup --------------------------------------------------------------------------
cycle
register_sessions
assert_eq 0 "$EXIT" "1: the first applied cycle exits 0"
assert_eq "T1.1:1,T1.2:1" "$(out 'r.launched.map(l=>l.id+":"+l.attempt).sort().join()')" "1: the cycle launches both packages"
for k in T1.1 T1.2; do
  wait_for_file "$REC/$k.json" || _fail "1: $k's stub started" "$(cat "$TMP/cycle-$N.err")"
  # The first turn has begun, so the relay is past its start-up and reading its terminal.
  i=0; until command grep -q '"text":"echo: ' "$REC/$k.stdout" 2> /dev/null; do [ $i -ge 100 ] && break; sleep 0.1; i=$((i + 1)); done
done
assert_eq "T1.1,T1.2" "$(tx list-windows -a -F '#{window_name}' 2> /dev/null | sort | paste -sd, -)" "1: one window per package on the test socket"
R11=$(session 11 s.pid); R12=$(session 12 s.pid)
S11=$(json "$REC/T1.1.json" r.pid); S12=$(json "$REC/T1.2.json" r.pid)
T11=$(session 11 's.terminal.target')
for p in "$R11" "$S11" "$R12" "$S12"; do
  if alive "$p"; then _pass "1: a relay or stub runs before the kill"; else _fail "1: a relay or stub runs before the kill" "pid [$p]"; fi
done
for p in "$S11" "$S12"; do assert_file "$FLEET_TEST_PIDDIR/$p" "1: the stub registered itself for the leak check (T0.2)"; done

gone() { # <pid> <label>; the 10 s are shared by a kill's relay and stub
  local left=$((10 - (SECONDS - T0))); [ $left -lt 0 ] && left=0
  if wait_gone "$1" $left; then _pass "$2"; else
    _fail "$2" "$(ps -o pid,stat,command -p "$1" | cut -c1-160)"
    kill -KILL "$1" 2> /dev/null
  fi
}
T0=$SECONDS
tx kill-window -t "$T11"
gone "$R11" "1: kill-window: T1.1's relay is dead within 10 s"
gone "$S11" "1: kill-window: T1.1's stub is dead within 10 s"
if alive "$R12" && alive "$S12"; then _pass "1: kill-window leaves T1.2's relay and stub running"; else _fail "1: kill-window leaves T1.2's relay and stub running" "relay $R12, stub $S12"; fi
T0=$SECONDS
tx kill-server
gone "$R12" "1: kill-server: T1.2's relay is dead within 10 s"
gone "$S12" "1: kill-server: T1.2's stub is dead within 10 s"
X11=$(cat "$ST/logs/11-1.exit" 2> /dev/null); X12=$(cat "$ST/logs/12-1.exit" 2> /dev/null)
assert_eq 129 "$X11" "1: T1.1's exit file holds 129"
assert_eq 129 "$X12" "1: T1.2's exit file holds 129"

# --- 2. label; the same cycle reaps both ---------------------------------------------------
# T1.2 had opened its PR before the server went. No sync has run since the launch,
# so the label is still cell:queued: the state T0.3 fixes.
open_pr 102 12 feat/t1-2-server
assert_eq "cell:queued" "$(label 12)" "2: before the cycle, T1.2 with its open PR reads cell:queued"
cycle
register_sessions
assert_eq "11:escalate:exit 129 with no PR and no BLOCKER.md,12:pr:PR #102 OPEN" "$(out 'r.reaped.map(x=>x.issue+":"+x.outcome+":"+x.detail).sort().join()')" "1: the next cycle reaps both"
assert_eq "$X11 closed" "$(session 11 's.exitCode+" "+s.status')" "1: T1.1 is reaped with the code in its exit file"
assert_eq "$X12 closed" "$(session 12 's.exitCode+" "+s.status')" "1: T1.2 is reaped with the code in its exit file"
assert_eq "" "$(out 'r.launched.map(l=>l.id).join()')" "1: neither is relaunched"
assert_eq "cell:active" "$(label 12)" "2: an open PR with no stamp reads cell:active after one cycle"
assert_contains "$(out 'r.sync.changes.map(c=>c.number+" "+c.why).join("|")')" "12 PR #102 open, no current VERIFIED stamp" "2: the sync's reason is the unstamped PR"

HEAD12=$(git --git-dir "$TMP/remote.git" rev-parse refs/heads/feat/t1-2-server)
printf 'VERIFIED: fixture-run-1 @ %s\n\ntest: true\n' "$HEAD12" | "$GH_BIN" pr comment 102 --repo acme/api --body-file - > /dev/null
E0=$(edits)
cycle
assert_eq "cell:awaiting-review" "$(label 12)" "2: stamped VERIFIED at its head, it reads cell:awaiting-review"
assert_eq "$E0" "$(edits)" "4: a label change without movement edits no body"

# --- 3. epic, one pass ------------------------------------------------------------------------
save_body "$TMP/before.md"
merge_pr 102 12
fleet cycle --json > "$TMP/out.json" 2> "$TMP/dry.err"
assert_contains "$(out 'JSON.stringify(r.epic.changes)')" '{"type":"check","issue":12}' "5: a dry run after the merge reports the check it would make"
assert_eq "$E0" "$(edits)" "5: and logs no edit-body"

cycle
CID=$(out r.cycleId)
save_body "$TMP/after.md"
assert_eq movement "$(out r.outcome)" "3: the merge is movement"
assert_eq $((E0 + 1)) "$(edits)" "3: one cycle, one edit-body"
assert_eq "- [x] #12 · T1.2 Server killed, then merged" "$(diff <(checked "$TMP/before.md") <(checked "$TMP/after.md") | sed -n 's/^[<>] //p')" "3: the cycle checks exactly the merged package's line"
progress "$TMP/before.md" > "$TMP/p-before"; progress "$TMP/after.md" > "$TMP/p-after"
assert_eq "$(cat "$TMP/p-before")" "$(sed '$d' "$TMP/p-after")" "3: the earlier progress lines stand, and one line follows them"
assert_contains "$(tail -n 1 "$TMP/p-after")" " · $CID · fleet cycle $CID: MOVEMENT T1.2 merged:" "3: the appended line carries the cycle id"
assert_eq 1 "$(command grep -c "$CID" "$TMP/after.md")" "3: one line of the body holds the cycle id"
assert_eq "- 2026-12-01 09:00Z · by-hand · the log before fleet kept it" "$(head -n 1 "$TMP/p-after")" "3: the hand-written progress line is kept"
awk '/^<!-- fleet:settings -->$/{on=1;next} /^<!-- \/fleet:settings -->$/{on=0} on' "$TMP/after.md" > "$TMP/settings"
assert_eq "$(node -e 'const [d,c]=process.argv.slice(1); console.log(require(`${d}/src/epic-body`).renderSettings(require(`${d}/src/config`).loadConfig(c)))' "$FLEET_DIR" "$CFG" 2>&1)" "$(cat "$TMP/settings")" "3: the settings region equals renderSettings(cfg)"
assert_contains "$(cat "$TMP/settings")" "- notify: desktop, ntfy" "3: the settings name the notify channels"
for s in "$S_SERVER" "$S_TOPIC" "$S_UI" "$S_ENV" "$FLEET_TV0_SENTINEL_ENV"; do
  assert_not_contains "$(cat "$TMP/after.md")" "$s" "3: the body holds no [$s]"
done
expect_body "$EPIC_MD" "$TMP/want.md" "$TMP/p-after" 12 || _fail "3: the expected body is built" "see above"
assert_same "$TMP/want.md" "$TMP/after.md" "3: every byte outside the fleet-owned lines and regions is the fixture's"

# --- 4. no churn, latch, resume ------------------------------------------------------------------
E1=$(edits)
for k in 1 2; do
  cycle
  assert_eq exhaustion "$(out r.outcome)" "4: idle cycle $k has no movement"
  assert_eq "$E1" "$(edits)" "4: idle cycle $k logs no edit-body"
done
save_body "$TMP/idle.md"
assert_same "$TMP/after.md" "$TMP/idle.md" "4: two idle cycles leave the body as it was"
cycle
LID=$(out r.cycleId)
assert_eq 78 "$EXIT" "4: the third idle cycle latches"
REASON="tv0 gate"
fleet resume --reason "$REASON" > /dev/null 2> "$TMP/resume.err"
assert_eq 0 $? "4: fleet resume exits 0"
cycle
save_body "$TMP/resumed.md"; progress "$TMP/resumed.md" > "$TMP/p-resumed"
assert_eq 1 "$(command grep -c 'consecutive cycles without movement' "$TMP/p-resumed")" "4: the region holds the latch line once"
assert_contains "$(command grep 'consecutive cycles without movement' "$TMP/p-resumed")" " · $LID · " "4: the latch line carries the latching cycle's id"
assert_eq 1 "$(command grep -c " · resumed: $REASON\$" "$TMP/p-resumed")" "4: the region holds the resume line once"
assert_eq $(($(wc -l < "$TMP/p-after") + 2)) "$(($(wc -l < "$TMP/p-resumed")))" "4: the latch and the resume add two lines, no more"
E2=$(edits)
cycle
save_body "$TMP/further.md"
assert_eq "$E2" "$(edits)" "4: a further cycle logs no edit-body"
assert_same "$TMP/resumed.md" "$TMP/further.md" "4: a further cycle adds nothing"
expect_body "$EPIC_MD" "$TMP/want.md" "$TMP/p-resumed" 12 || _fail "4: the expected body is built" "see above"
assert_same "$TMP/want.md" "$TMP/further.md" "4: the rest of the body is still the fixture's"

# --- 5. refusals -----------------------------------------------------------------------------------
# The fixture again, without its progress end marker line (the inline mention stays).
node -e '
  const fs = require("fs"); const [md, gh, broken] = process.argv.slice(1);
  const b = fs.readFileSync(md, "utf8").replace("\n<!-- /fleet:progress -->\n", "\n");
  fs.writeFileSync(broken, b);
  const f = `${gh}/bodies.json`; const all = JSON.parse(fs.readFileSync(f, "utf8")); all[1] = b; fs.writeFileSync(f, JSON.stringify(all));
' "$EPIC_MD" "$GH" "$TMP/broken.md"
assert_eq 1 "$(command grep -c '<!-- /fleet:progress -->' "$TMP/broken.md")" "5: only the inline mention of the end marker is left"
open_pr 101 11 feat/t1-1-window
merge_pr 101 11
cycle
save_body "$TMP/broken-after.md"
assert_eq "epic-region-missing:progress" "$(out 'r.epic.notes.join()')" "5: the cycle notes epic-region-missing:progress"
assert_contains "$(checked "$TMP/broken-after.md")" "- [x] #11 · T1.1 Window killed" "5: the merged line is still checked"
expect_body "$TMP/broken.md" "$TMP/want.md" - 11 12 || _fail "5: the expected body is built" "see above"
assert_same "$TMP/want.md" "$TMP/broken-after.md" "5: the broken region and every other byte are unchanged"
assert_contains "$(json "$ST/state.json" 'r.epicPending.map(p=>p.key).join()')" "$(out r.cycleId)" "5: the progress line waits in the state"
assert_eq "edit-body 1" "$(command grep '^edit-body ' "$GH/writes.log" | sort -u)" "5: the log shows edit-body for the epic only, never a package"

# --- 1. nothing is left -------------------------------------------------------------------------------
register_sessions
LEFT=""; for f in "$FLEET_TEST_PIDDIR"/*; do [ -f "$f" ] && registered_live "$f" && LEFT="$LEFT ${f##*/}"; done
assert_empty "$LEFT" "1: no registered process outlives the kills"
reap_all
assert_empty "$(ls -A "$TMUX_TMPDIR")" "1: TMUX_TMPDIR is empty after cleanup"

finish
