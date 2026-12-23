#!/usr/bin/env bash
# Refused commands recorded at reap (F0.8, #494). A worker under
# --permission-prompts none that runs a command outside its allow rules is
# refused; claude lists each refusal in the result event's
# permission_denials. reap reads the last result line this run wrote to the
# session log and records session.refused = [{ tool, command, rule }].
#
# What is proved:
#   M. ruleMatches: Claude Code's prefix forms `Bash(<prefix> *)`,
#      `Bash(<prefix>:*)`, the exact form `Bash(<cmd>)`, and a bare tool name.
#   R. refusalRule: the narrowest prefix rule for a refused command.
#   D. a detached log (claude's JSON with stderr and `fleet:` lines before and
#      after it, written by the claude stub) records the denial.
#   T. a tmux log (the stub's stream-json: tool_use, tool_result error,
#      result) records the denial.
#   F. the denial shaped on the real CLI's result line
#      (fixtures/refused-commands/derived-denial.ndjson) records the denial.
#   L. a same-attempt relaunch appends to the log; only this run's bytes count.
#   N. no result line, or an unparseable one, records nothing and reaps as
#      before.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
SRC="$(cd .. && pwd -P)/src/reap.js"
STUB="$HERE/stubs/claude.sh"
FIXTURE="$HERE/fixtures/refused-commands/derived-denial.ndjson"
assert_file "$FIXTURE" "the denial fixture exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

js() { node -e "const r=require('$SRC'); $1"; }

# --- M. ruleMatches -----------------------------------------------------------
m() { js "console.log(r.ruleMatches($1))"; }
assert_eq "true" "$(m "'Bash(gh pr list *)','Bash','gh pr list --json x'")" "M: Bash(gh pr list *) matches gh pr list --json x"
assert_eq "true" "$(m "'Bash(gh pr list:*)','Bash','gh pr list --json x'")" "M: Bash(gh pr list:*) matches gh pr list --json x"
assert_eq "false" "$(m "'Bash(gh pr list *)','Bash','gh pr view 1'")" "M: Bash(gh pr list *) does not match gh pr view 1"
assert_eq "true" "$(m "'Bash(gh pr list *)','Bash','gh pr list'")" "M: Bash(gh pr list *) matches the bare prefix"
assert_eq "false" "$(m "'Bash(gh pr list *)','Bash','gh pr listx'")" "M: the prefix ends at a word: gh pr listx is not matched"
assert_eq "false" "$(m "'Bash(gh pr list:*)','Bash','gh pr listx'")" "M: the :* form also ends at a word"
assert_eq "true" "$(m "'Bash(ps)','Bash','ps'")" "M: Bash(ps) matches ps"
assert_eq "false" "$(m "'Bash(ps)','Bash','ps aux'")" "M: Bash(ps) does not match ps aux"
assert_eq "false" "$(m "'Bash(ps)','Bash','psql'")" "M: Bash(ps) does not match psql"
assert_eq "true" "$(m "'Write','Write','/tmp/x'")" "M: a bare tool name matches that tool"
assert_eq "false" "$(m "'Write','Edit','/tmp/x'")" "M: a bare tool name does not match another tool"
assert_eq "false" "$(m "'Bash(gh pr *)','Write','gh pr list'")" "M: a Bash rule does not match another tool"
assert_eq "true" "$(m "'Bash','Bash','rm -rf x'")" "M: bare Bash matches any command"

# --- R. refusalRule -----------------------------------------------------------
assert_eq "Bash(gh pr *)" "$(js "console.log(r.refusalRule('Bash','gh pr list --json x'))")" "R: first two words, then *"
assert_eq "Bash(git status *)" "$(js "console.log(r.refusalRule('Bash','git status'))")" "R: a two-word command keeps both words"
assert_eq "Bash(ps)" "$(js "console.log(r.refusalRule('Bash','  ps  '))")" "R: a one-word command is exact"
assert_eq "WebFetch" "$(js "console.log(r.refusalRule('WebFetch','https://x.invalid'))")" "R: any other tool is its bare name"
assert_eq "true" "$(js "const c='gh pr list --json x'; console.log(r.ruleMatches(r.refusalRule('Bash',c),'Bash',c))")" "R: the recorded rule matches the refused command"

# --- reaping a dead session over a given log ---------------------------------
# reap_log <log> [vanished logSize] -> "<outcome> <reason> <JSON of session.refused>"
reap_log() {
  node - "$SRC" "$TMP" "$1" "${2:-}" <<'JS'
const r = require(process.argv[2]); const T = process.argv[3]; const log = process.argv[4]; const prior = process.argv[5];
const fs = require('fs');
const exitPath = log + '.exit';
const session = { issue: 12, id: 'T1.2', branch: 'feat/t1-2-x', status: 'running', attempt: 1, tier: 'default', worktree: T + '/wt', pid: 999999, procStart: null, logPath: log, exitPath, startedAt: new Date(Date.now() - 60000).toISOString() };
const state = { sessions: { 12: session } };
if (prior !== '') state.vanished = { 'T1.2': [{ at: new Date().toISOString(), attempt: 1, logPath: log, logSize: Number(prior) }] };
const out = r.reap({ sessionTimeoutMinutes: 120, killGraceSeconds: 60 }, state, [], Date.now());
const c = out.reaped[0];
console.log(c.outcome, c.reason || '-', session.refused === undefined ? 'none' : JSON.stringify(session.refused));
JS
}
mkdir -p "$TMP/wt" "$TMP/stub"
WANT='[{"tool":"Bash","command":"gh pr list --json x","rule":"Bash(gh pr *)"}]'

# stub <output-format> -> the stub's stdout, with one denial of gh pr list --json x
stub() {
  ( cd "$TMP/wt" && FLEET_PACKAGE=T1.2 CLAUDE_STUB_LOG="$TMP/stub" CLAUDE_STUB_MODE_T1_2=silent \
      CLAUDE_STUB_DENY_T1_2='gh pr list --json x' bash "$STUB" -p x --output-format "$1" 2> /dev/null )
}

# --- D. detached: stderr and fleet: lines around claude's JSON ---------------
L="$TMP/d.log"
{ echo 'warning: something on stderr'; stub json; echo 'fleet: a note after the run'; echo 'trailing stderr'; } > "$L"
printf '0\n' > "$L.exit"
assert_contains "$(cat "$L")" '"permission_denials":[{' "D: the stub's detached JSON carries permission_denials"
assert_eq "escalate silent $WANT" "$(reap_log "$L")" "D: a detached log with stderr around the result records the denial"

# --- T. tmux stream-json -----------------------------------------------------
L="$TMP/t.log"
stub stream-json > "$L"
printf '0\n' > "$L.exit"
assert_contains "$(cat "$L")" '"type":"tool_use"' "T: the stub's stream-json has the refused tool_use"
assert_contains "$(cat "$L")" '"is_error":true' "T: and its refused tool_result"
assert_eq "3" "$(grep -c . "$L")" "T: one event per line: tool_use, tool_result, result"
assert_eq "escalate silent $WANT" "$(reap_log "$L")" "T: a tmux stream-json log records the denial"

# --- F. the result line shaped on the real CLI -------------------------------
L="$TMP/f.log"
{ echo 'some stderr'; cat "$FIXTURE"; echo 'more stderr'; } > "$L"
printf '0\n' > "$L.exit"
assert_eq "escalate silent $WANT" "$(reap_log "$L")" "F: the real CLI's result line records the denial"

# --- the last result line wins ------------------------------------------------
L="$TMP/last.log"
{ printf '%s\n' '{"type":"result","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"gh issue list"}}]}'; stub json; } > "$L"
printf '0\n' > "$L.exit"
assert_eq "escalate silent $WANT" "$(reap_log "$L")" "the last result line in the run is the one read"

# --- other tools, and repeats --------------------------------------------------
L="$TMP/o.log"
printf '%s\n' '{"type":"result","permission_denials":[{"tool_name":"WebFetch","tool_input":{"url":"https://x.invalid","prompt":"p"}},{"tool_name":"Bash","tool_input":{"command":"ps"}},{"tool_name":"Bash","tool_input":{"command":"ps"}}]}' > "$L"
printf '0\n' > "$L.exit"
assert_eq 'escalate silent [{"tool":"WebFetch","command":"https://x.invalid","rule":"WebFetch"},{"tool":"Bash","command":"ps","rule":"Bash(ps)"}]' "$(reap_log "$L")" "another tool records its bare name; a repeated refusal is recorded once"

# --- L. a same-attempt relaunch: only this run's bytes -----------------------
L="$TMP/l.log"
printf '%s\n' '{"type":"result","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"gh issue list"}}]}' > "$L"
PRIOR=$(wc -c < "$L" | tr -d ' ')
{ echo 'relaunched'; stub json; } >> "$L"
printf '0\n' > "$L.exit"
assert_eq "escalate silent $WANT" "$(reap_log "$L" "$PRIOR")" "L: the relaunch records its own denials, not the vanished run's"
L="$TMP/l2.log"
printf '%s\n' '{"type":"result","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"gh issue list"}}]}' > "$L"
PRIOR=$(wc -c < "$L" | tr -d ' ')
echo 'relaunched, then died' >> "$L"
printf '0\n' > "$L.exit"
assert_eq "escalate silent none" "$(reap_log "$L" "$PRIOR")" "L: a relaunch with no result of its own records nothing from the earlier run"

# --- N. nothing to read ------------------------------------------------------
L="$TMP/n.log"
printf 'boom\nfleet: claude exited\n' > "$L"
printf '3\n' > "$L.exit"
assert_eq "escalate exit:3 none" "$(reap_log "$L")" "N: a log with no result line records nothing and reaps as before"
L="$TMP/u.log"
printf '%s\n' '{"type":"result","permission_denials":[{"tool_name":"Bash"' > "$L"
printf '3\n' > "$L.exit"
assert_eq "escalate exit:3 none" "$(reap_log "$L")" "N: an unparseable result line records nothing and reaps as before"
L="$TMP/missing.log"
printf '3\n' > "$L.exit"
assert_eq "escalate exit:3 none" "$(reap_log "$L")" "N: a missing log records nothing"
L="$TMP/e.log"
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"ok"}' > "$L"
printf '0\n' > "$L.exit"
assert_eq "escalate silent []" "$(reap_log "$L")" "a result with no permission_denials records an empty list"

finish
