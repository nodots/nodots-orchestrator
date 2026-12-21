#!/usr/bin/env bash
# fleet-worker-tty (N0.2, N-D3): the relay a tmux window runs around
# `claude -p --input-format stream-json --output-format stream-json --verbose`.
# Driven here with a pipe or a FIFO for stdin, so no tmux is needed, against
# the stream-json stub (tests/stubs/claude-stream.js).
#
# What is proved:
#   S. the stub's events have the shapes in the real CLI's recorded output
#      (fixtures/worker-tty/real-2.1.353.ndjson): every event type, subtype and
#      content block type it writes is in the fixture, with no key the fixture
#      lacks.
#   A. one turn: the prompt is the first user message; the log holds the
#      stub's output byte for byte, mode 0600; the relay prints `echo: <prompt>`,
#      a tool line and a turn-ended line; the env file is gone and the stub's
#      environment equals its contents; the stub's cwd is --cwd; exit file 0.
#   B. hold: a line written while the turn is held reaches the stub as the
#      second user message; the exit file holds 0 after the last result.
#   C. exit:3 gives exit file 3 and relay exit 3.
#   D. SIGTERM to the relay reaches the stub (sigterm-record); exit file 143.
#   E. a prompt, a typed line and a --cwd holding $(touch x), #(touch y),
#      quotes and a newline arrive unchanged; neither x nor y is created.
#   F. bad argv exits 64 with a usage line and starts nothing.
#   G. blocker:<kind> writes BLOCKER.md with that Kind in the cwd, then ends.
#   H. a line that does not parse is printed raw.
#   X. the stub's added exits: in hold, stdin closing ends the hold, the
#      result is written and it exits 0; in sigterm-record, SIGHUP is recorded
#      and exits 129; its parent dying ends it.
#
# Every relay this test starts in the background, and every stub, is registered
# in $FLEET_TEST_PIDDIR; cleanup reaps them (T0.2).
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
RELAY="$FLEET_DIR/bin/fleet-worker-tty.js"
STUB="$HERE/stubs/claude-stream.js"
FIXTURE="$HERE/fixtures/worker-tty/real-2.1.353.ndjson"
NODE=$(command -v node)

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)

# --- reaping (T0.2) ------------------------------------------------------------
# Every process this test starts is registered in $FLEET_TEST_PIDDIR as a file
# <pid> holding its `ps -o lstart=`; the stub registers itself. scripts/test.sh
# sets the directory and fails the run on a registered process left alive. Run
# alone, the test registers under its own $TMP.
[ -n "${FLEET_TEST_PIDDIR:-}" ] || export FLEET_TEST_PIDDIR="$TMP/pids"
mkdir -p "$FLEET_TEST_PIDDIR"
register_pid() { # <pid>
  case "${1:-}" in '' | *[!0-9]*) return 0 ;; esac
  ps -o lstart= -p "$1" > "$FLEET_TEST_PIDDIR/$1" 2> /dev/null || rm -f "$FLEET_TEST_PIDDIR/$1"
}
# registered_live <pid file> — alive, not a zombie, and the process that registered.
registered_live() {
  local pid=${1##*/} st want
  st=$(ps -o stat= -p "$pid" 2> /dev/null); st=${st// /}
  [ -n "$st" ] && [ "${st:0:1}" != Z ] || return 1
  want=$(cat "$1" 2> /dev/null)
  [ -z "$want" ] || [ "$(ps -o lstart= -p "$pid" 2> /dev/null)" = "$want" ]
}
# reap_registered — SIGTERM each registered process alive, wait up to 5 s, SIGKILL the rest.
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
  reap_registered
  rm -rf "$TMP"
}
trap cleanup EXIT

REC="$TMP/rec"
mkdir -p "$REC"

# setup <case dir> <package> <mode> <prompt> — writes prompt and env.json.
setup() {
  mkdir -p "$1"
  printf '%s' "$4" > "$1/prompt"
  node -e '
    const [dir, pkg, mode, rec] = process.argv.slice(1);
    const env = {
      PATH: process.env.PATH,
      FLEET_PACKAGE: pkg,
      CLAUDE_STUB_RECORD_DIR: rec,
      FLEET_TEST_PIDDIR: process.env.FLEET_TEST_PIDDIR,
      CLAUDE_STUB_MODES: JSON.stringify(mode ? { [pkg]: mode } : {}),
      FLEET_ODD_VALUE: "a $(touch x) #(touch y) \"dq\" \x27sq\x27\nline two",
      // macOS libc sets this on any process started without it, or with
      // another uid in it. Set here as macOS would, so the env comparison
      // stays exact on macOS too; on Linux it is one more variable.
      __CF_USER_TEXT_ENCODING: "0x" + process.getuid().toString(16).toUpperCase() + ":0x0:0x0",
    };
    require("fs").writeFileSync(dir + "/env.json", JSON.stringify(env), { mode: 0o600 });
  ' "$1" "$2" "$3" "$REC"
}

# relay <case dir> <cwd> — runs the relay on that case; stdin is the caller's.
relay() {
  "$NODE" "$RELAY" --log "$1/log" --exit "$1/exit" --prompt-file "$1/prompt" \
    --env-file "$1/env.json" --cwd "$2" -- "$NODE" "$STUB"
}
# relay_bg <case dir> <cwd> — the same, for `relay_bg ... &`: the subshell
# execs node, so $! is the relay's own pid and a signal to it reaches the relay.
relay_bg() {
  exec "$NODE" "$RELAY" --log "$1/log" --exit "$1/exit" --prompt-file "$1/prompt" \
    --env-file "$1/env.json" --cwd "$2" -- "$NODE" "$STUB"
}

# json <file> <js expression over r> — evaluates against the parsed file.
json() { node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(eval(process.argv[2]))' "$1" "$2"; }

[ -f "$RELAY" ] || _fail "the relay exists" "no such file: $RELAY"
[ -f "$STUB" ] || _fail "the stub exists" "no such file: $STUB"

echo "S. the stub's events match the recorded real-CLI shapes"
setup "$TMP/s" S.1 "" "shape probe"
out=$(cd "$TMP" && CLAUDE_STUB_RECORD_DIR="$REC" FLEET_PACKAGE=S.1 CLAUDE_STUB_MODES='{}' "$NODE" "$STUB" -p \
  < <(printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"shape probe"}]}}'))
printf '%s\n' "$out" > "$TMP/s/stub.ndjson"
shape=$(node -e '
  const fs = require("fs");
  const read = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const real = read(process.argv[1]), stub = read(process.argv[2]);
  const kind = (e) => e.type + (e.subtype ? "/" + e.subtype : "");
  const bad = [];
  // keys of a (at path p) that no same-kind object in the fixture has
  const check = (a, refs, p) => {
    if (!refs.length) { bad.push(p + ": not in the fixture"); return; }
    for (const k of Object.keys(a)) {
      const withKey = refs.filter((r) => r && typeof r === "object" && k in r);
      if (!withKey.length) { bad.push(p + "." + k + ": no such key in the fixture"); continue; }
      const v = a[k];
      if (Array.isArray(v) && (k === "content")) {
        for (const [i, b] of v.entries()) {
          const peers = withKey.flatMap((r) => Array.isArray(r[k]) ? r[k] : []).filter((x) => x.type === b.type);
          check(b, peers, p + "." + k + "[" + i + ":" + b.type + "]");
        }
      } else if (v && typeof v === "object" && !Array.isArray(v) && k === "message") {
        check(v, withKey.map((r) => r[k]), p + "." + k);
      }
    }
  };
  for (const e of stub) check(e, real.filter((r) => kind(r) === kind(e)), kind(e));
  const kinds = [...new Set(stub.map(kind))].sort().join(",");
  console.log(kinds + (bad.length ? "\n" + bad.join("\n") : ""));
' "$FIXTURE" "$TMP/s/stub.ndjson" 2>&1)
assert_eq "assistant,result/success,system/init,user" "$shape" "the stub writes init, assistant, user and result events, each with only fixture keys"
assert_eq 1 "$(grep -c '"tool_use"' "$TMP/s/stub.ndjson")" "one tool use per user message"
assert_eq 1 "$(grep -c '"tool_result"' "$TMP/s/stub.ndjson")" "one tool result per user message, as a user event"
assert_contains "$out" '"text":"echo: shape probe"' "the assistant text is echo: <text>"

echo "A. one turn"
CWD_A="$TMP/cwd-a"; mkdir -p "$CWD_A"
setup "$TMP/a" A.1 "" "hello relay"
out=$(relay "$TMP/a" "$CWD_A" < /dev/null 2>&1); rc=$?
assert_eq 0 "$rc" "the relay exits 0"
assert_eq 0 "$(cat "$TMP/a/exit" 2> /dev/null)" "the exit file holds 0"
[ -e "$TMP/a/exit.tmp" ] && _fail "no exit.tmp is left" || _pass "no exit.tmp is left"
assert_eq "hello relay" "$(json "$REC/A.1.json" 'r.messages[0].message.content[0].text')" "the prompt is the first user message"
assert_eq "user user 1" "$(json "$REC/A.1.json" 'r.messages[0].type+" "+r.messages[0].message.role+" "+r.messages.length')" "it has the user message shape, and is the only one"
if cmp -s "$REC/A.1.stdout" "$TMP/a/log"; then _pass "the log holds the stub's output byte for byte"; else _fail "the log holds the stub's output byte for byte" "$(diff "$REC/A.1.stdout" "$TMP/a/log" | head -5)"; fi
assert_eq 600 "$(node -e 'console.log((require("fs").statSync(process.argv[1]).mode & 0o777).toString(8))' "$TMP/a/log")" "the log is 0600"
assert_contains "$out" "echo: hello relay" "the relay prints echo: <prompt>"
assert_contains "$out" "[tool] Bash" "the relay prints a tool line"
assert_contains "$out" "[turn ended]" "the relay prints a turn-ended line"
assert_not_contains "$out" '{"type"' "no raw event is printed"
[ -e "$TMP/a/env.json" ] && _fail "the env file is gone after start" || _pass "the env file is gone after start"
assert_eq "true" "$(node -e '
  const fs = require("fs");
  const want = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const got = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).env;
  const diff = [...new Set([...Object.keys(want), ...Object.keys(got)])].filter((k) => want[k] !== got[k]);
  console.log(diff.length ? "differs: " + JSON.stringify(diff.map((k) => [k, want[k], got[k]])) : "true");
' <(setup "$TMP/a-env" A.1 "" "" && cat "$TMP/a-env/env.json") "$REC/A.1.json")" "the stub's environment equals the env file's contents"
assert_eq "$CWD_A" "$(json "$REC/A.1.json" 'r.cwd')" "the stub's cwd is --cwd"
assert_eq '["-p"]' "$(json "$REC/S.1.json" 'JSON.stringify(r.argv)')" "the stub records its argv"

echo "B. a line typed while the turn is held"
CWD_B="$TMP/cwd-b"; mkdir -p "$CWD_B"
setup "$TMP/b" B.1 "hold:1500" "first"
mkfifo "$TMP/b/in"
exec 3<> "$TMP/b/in"
relay_bg "$TMP/b" "$CWD_B" < "$TMP/b/in" > "$TMP/b/out" 2>&1 3>&- &
RP=$!; register_pid "$RP"
wait_for_file "$REC/B.1.json" 10
i=0; until [ "$(json "$REC/B.1.json" 'r.messages.length' 2> /dev/null)" = 1 ] || [ $i -ge 100 ]; do sleep 0.1; i=$((i + 1)); done
printf 'second line\n' >&3
wait "$RP"; rc=$?
exec 3>&-
assert_eq 0 "$rc" "the relay exits 0"
assert_eq "first|second line" "$(json "$REC/B.1.json" 'r.messages.map((m) => m.message.content[0].text).join("|")')" "the typed line reaches the stub as the second user message"
assert_eq 0 "$(cat "$TMP/b/exit" 2> /dev/null)" "the exit file holds 0 after the last result"
assert_eq 1 "$(grep -c '"type":"result"' "$TMP/b/log")" "the typed line joins the held turn: one result (N-D7 c)"
assert_contains "$(cat "$TMP/b/out")" "echo: second line" "the relay prints the reply to the typed line"

echo "C. exit:3"
setup "$TMP/c" C.1 "exit:3" "fail please"
relay "$TMP/c" "$TMP" < /dev/null > /dev/null 2>&1; rc=$?
assert_eq 3 "$rc" "the relay exits 3"
assert_eq 3 "$(cat "$TMP/c/exit" 2> /dev/null)" "the exit file holds 3"
assert_contains "$(cat "$TMP/c/log")" "claude-stream stub: exit 3" "the stub's stderr is in the log"

echo "D. SIGTERM"
setup "$TMP/d" D.1 "sigterm-record" "run until stopped"
relay_bg "$TMP/d" "$TMP" < /dev/null > "$TMP/d/out" 2>&1 &
RP=$!; register_pid "$RP"
wait_for_file "$REC/D.1.json" 10
i=0; until [ "$(json "$REC/D.1.json" 'r.messages.length' 2> /dev/null)" = 1 ] || [ $i -ge 100 ]; do sleep 0.1; i=$((i + 1)); done
kill -TERM "$RP"
wait "$RP"; rc=$?
assert_eq 143 "$rc" "the relay exits 143"
assert_eq "SIGTERM" "$(cat "$REC/D.1.signal" 2> /dev/null)" "the stub records SIGTERM"
assert_eq 143 "$(cat "$TMP/d/exit" 2> /dev/null)" "the exit file holds 143"

echo "E. shell text arrives unchanged and runs nothing"
NASTY='p $(touch x) #(touch y) "dq" '"'sq'"
CWD_E="$TMP/e-cwd/$NASTY
nl"
mkdir -p "$CWD_E"
setup "$TMP/e" E.1 "hold:1000" "$NASTY
second prompt line"
mkfifo "$TMP/e/in"
exec 3<> "$TMP/e/in"
relay_bg "$TMP/e" "$CWD_E" < "$TMP/e/in" > "$TMP/e/out" 2>&1 3>&- &
RP=$!; register_pid "$RP"
wait_for_file "$REC/E.1.json" 10
i=0; until [ "$(json "$REC/E.1.json" 'r.messages.length' 2> /dev/null)" = 1 ] || [ $i -ge 100 ]; do sleep 0.1; i=$((i + 1)); done
printf 'typed %s\n' "$NASTY" >&3
wait "$RP"; rc=$?
exec 3>&-
assert_eq 0 "$rc" "the relay exits 0"
assert_eq "$NASTY
second prompt line" "$(json "$REC/E.1.json" 'r.messages[0].message.content[0].text')" "the prompt arrives unchanged"
assert_eq "typed $NASTY" "$(json "$REC/E.1.json" 'r.messages[1] && r.messages[1].message.content[0].text')" "the typed line arrives unchanged"
assert_eq "$CWD_E" "$(json "$REC/E.1.json" 'r.cwd')" "the stub's cwd is the --cwd, unchanged"
assert_empty "$(find "$TMP" "$HERE" -name x -o -name y 2> /dev/null)" "neither x nor y is created"

echo "F. bad argv"
setup "$TMP/f" F.1 "" "never sent"
for args in \
  "--exit $TMP/f/exit --prompt-file $TMP/f/prompt --env-file $TMP/f/env.json --cwd $TMP -- $NODE $STUB" \
  "--log $TMP/f/log --exit $TMP/f/exit --prompt-file $TMP/f/prompt --env-file $TMP/f/env.json --cwd $TMP $NODE $STUB" \
  "--log $TMP/f/log --exit $TMP/f/exit --prompt-file $TMP/f/prompt --env-file $TMP/f/env.json --cwd $TMP --" \
  "--log $TMP/f/log --exit $TMP/f/exit --prompt-file $TMP/f/prompt --env-file $TMP/f/env.json --cwd $TMP --bogus 1 -- $NODE $STUB" \
  "--log --exit $TMP/f/exit --prompt-file $TMP/f/prompt --env-file $TMP/f/env.json --cwd $TMP -- $NODE $STUB"; do
  # shellcheck disable=SC2086
  err=$("$NODE" "$RELAY" $args < /dev/null 2>&1 > /dev/null); rc=$?
  assert_eq 64 "$rc" "exit 64: ${args:0:40}…"
  assert_contains "$err" "usage: fleet-worker-tty" "a usage line"
done
[ -e "$REC/F.1.json" ] && _fail "bad argv starts nothing" || _pass "bad argv starts nothing"
[ -e "$TMP/f/env.json" ] && _pass "bad argv leaves the env file" || _fail "bad argv leaves the env file"
[ -e "$TMP/f/exit" ] || [ -e "$TMP/f/log" ] && _fail "bad argv writes no exit file or log" || _pass "bad argv writes no exit file or log"

echo "G. blocker:<kind>"
CWD_G="$TMP/cwd-g"; mkdir -p "$CWD_G"
setup "$TMP/g" G.1 "blocker:human-decision" "block"
relay "$TMP/g" "$CWD_G" < /dev/null > /dev/null 2>&1; rc=$?
assert_eq 0 "$rc" "the relay exits 0"
assert_contains "$(cat "$CWD_G/BLOCKER.md" 2> /dev/null)" '**Kind:** human-decision' "BLOCKER.md in the cwd carries the Kind"

echo "H. a line that does not parse"
FAKE="$TMP/fake-claude.js"
cat > "$FAKE" <<'EOF'
process.stdin.once('data', () => {
  process.stdout.write('not json at all\n');
  process.stdout.write('{"type":"result","subtype":"success","is_error":false,"result":"x","total_cost_usd":0}\n');
});
process.stdin.on('end', () => process.exit(0));
EOF
setup "$TMP/h" H.1 "" "x"
out=$("$NODE" "$RELAY" --log "$TMP/h/log" --exit "$TMP/h/exit" --prompt-file "$TMP/h/prompt" --env-file "$TMP/h/env.json" --cwd "$TMP" -- "$NODE" "$FAKE" < /dev/null 2>&1); rc=$?
assert_eq 0 "$rc" "the relay exits 0"
assert_contains "$out" "not json at all" "the unparsed line is printed raw"

echo "X. the stub's added exits (T0.2)"
MSG='{"type":"user","message":{"role":"user","content":[{"type":"text","text":"x"}]}}'
# gone_within <pid> <seconds> — poll until the pid has ended.
gone_within() { local i=0; while kill -0 "$1" 2> /dev/null; do [ $i -ge $(($2 * 10)) ] && return 1; sleep 0.1; i=$((i + 1)); done; }
started=$SECONDS
out=$(cd "$TMP" && CLAUDE_STUB_RECORD_DIR="$REC" FLEET_PACKAGE=X.1 CLAUDE_STUB_MODES='{"X.1":"hold:600000"}' "$NODE" "$STUB" -p < <(printf '%s\n' "$MSG")); rc=$?
assert_eq 0 "$rc" "hold: stdin closing exits 0"
assert_eq 1 "$(printf '%s\n' "$out" | grep -c '"type":"result"')" "hold: the held turn's result is still written"
[ $((SECONDS - started)) -lt 60 ] && _pass "hold: stdin closing ends the hold" || _fail "hold: stdin closing ends the hold" "took $((SECONDS - started)) s"
assert_eq 1 "$(json "$REC/X.1.json" 'r.messages.length')" "hold: the queued message was answered first"

mkfifo "$TMP/x2.in"
exec 4<> "$TMP/x2.in"
(cd "$TMP" && CLAUDE_STUB_RECORD_DIR="$REC" FLEET_PACKAGE=X.2 CLAUDE_STUB_MODES='{"X.2":"sigterm-record"}' exec "$NODE" "$STUB" -p < "$TMP/x2.in" > /dev/null 4>&-) &
SP=$!; register_pid "$SP"
printf '%s\n' "$MSG" >&4
i=0; until [ "$(json "$REC/X.2.json" 'r.messages.length' 2> /dev/null)" = 1 ] || [ $i -ge 100 ]; do sleep 0.1; i=$((i + 1)); done
kill -HUP "$SP"
wait "$SP"; rc=$?
exec 4>&-
assert_eq 129 "$rc" "sigterm-record: SIGHUP exits 129"
assert_eq "SIGHUP" "$(cat "$REC/X.2.signal" 2> /dev/null)" "sigterm-record: the stub records SIGHUP"

# The stub's parent is a shell that is killed; stdin stays open, so only the
# parent check can end it. sigterm-record is the mode stdin closing never ends.
mkfifo "$TMP/x3.in"
exec 5<> "$TMP/x3.in"
CLAUDE_STUB_RECORD_DIR="$REC" FLEET_PACKAGE=X.3 CLAUDE_STUB_MODES='{"X.3":"sigterm-record"}' \
  bash -c '"$0" "$1" -p < "$2" > /dev/null 2>&1 & echo $! > "$3"; wait' "$NODE" "$STUB" "$TMP/x3.in" "$TMP/x3.pid" 5>&- &
PARENT=$!; register_pid "$PARENT"
wait_for_file "$TMP/x3.pid" 10
XP=$(cat "$TMP/x3.pid" 2> /dev/null); register_pid "$XP"
wait_for_file "$REC/X.3.json" 10
kill -0 "${XP:-0}" 2> /dev/null && _pass "the stub runs under its parent" || _fail "the stub runs under its parent" "pid [$XP]"
kill -KILL "$PARENT"; wait "$PARENT" 2> /dev/null
gone_within "${XP:-0}" 5 && _pass "the stub exits when its parent pid changes" || _fail "the stub exits when its parent pid changes" "pid $XP is alive"
exec 5>&-

echo "T. under a TTY, Ctrl-C and Ctrl-Z are keys, not signals to claude"
if command -v python3 > /dev/null 2>&1; then
  cat > "$TMP/drive_tty.py" <<'EOF'
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
buf = b''
def read_until(pred, t=10):
    global buf
    end = time.time() + t
    while not pred() and time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                d = os.read(fd, 4096)
            except OSError:
                return
            if not d:
                return
            buf += d
NOTICE = b'use fleet stop to end a worker'
read_until(lambda: b'echo: ' in buf)
os.write(fd, b'\x03')
read_until(lambda: buf.count(NOTICE) >= 1)
os.write(fd, b'\x1a')
read_until(lambda: buf.count(NOTICE) >= 2)
read_until(lambda: False, 15)
_, st = os.waitpid(pid, 0)
sys.stdout.write(buf.decode('utf8', 'replace'))
sys.stdout.write('\nnotices=%d exit=%d\n' % (buf.count(NOTICE), os.waitstatus_to_exitcode(st)))
EOF
  setup "$TMP/t" T.1 "hold:3000" "tty prompt"
  out=$(python3 -I "$TMP/drive_tty.py" "$NODE" "$RELAY" --log "$TMP/t/log" --exit "$TMP/t/exit" --prompt-file "$TMP/t/prompt" \
    --env-file "$TMP/t/env.json" --cwd "$TMP" -- "$NODE" "$STUB" 2>&1)
  assert_contains "$out" "notices=2 exit=0" "Ctrl-C and Ctrl-Z each print the notice, and the relay exits 0"
  assert_eq 0 "$(cat "$TMP/t/exit" 2> /dev/null)" "claude got no signal: the exit file holds 0"
  assert_contains "$out" "echo: tty prompt" "the relay prints the reply under a TTY"
else
  if [ -n "${CI:-}" ]; then _fail "T: python3 found" "python3 is needed for the pty test"; else echo "SKIP T: python3 not found"; fi
fi

finish
