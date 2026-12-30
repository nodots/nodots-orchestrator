#!/usr/bin/env bash
# Refused commands re-dispatch or ask (F0.9, #490). F0.8 records each reaped
# session's refused commands (session.refused). A parked session whose
# refusals are all approved by an allow rule (the target's effective list, or
# the package's state.packageAllow) and no deny rule, and whose BLOCKER.md has
# Class: allow-rule or no ask, is unparked by the cycle and re-dispatched once
# per rule; otherwise `fleet unblock` asks for the exact rule.
#
# Every case runs through `fleet cycle --apply` with the gh and claude stubs on
# the fixture fleet tests/fixtures/refused-commands/setup.sh: the target allows
# Bash(gh pr list *) only.
#
# What is proved:
#   U. approval: an allow rule approves; a deny rule over it does not; a
#      package rule approves for that package only.
#   A. P1.1, refused `gh pr list --json x`: parked, then re-dispatched once in
#      the same cycle, Bash(gh pr list *) after --allowedTools, the epic carries
#      the record "refused commands approved: Bash(gh pr list *)"; refused a
#      second time it stays parked and raises refusal-repeat.
#   B. P1.2, refused `docker compose up`: stays parked; `unblock list` shows
#      refused:P1.2, class allow-rule, rule Bash(docker compose *); under
#      decisionPolicy recommended it stays for a person; `allow for this
#      package` relaunches it with the rule, and P1.3's launch does not carry it.
#   C. `allow for this target` writes the rule into the config file, backup kept.
#   R. the cycle report lists the refused commands, approved and asked.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SETUP="$FLEET_DIR/tests/fixtures/refused-commands/setup.sh"
SRC="$FLEET_DIR/src"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
unset FLEET_CONFIG FLEET_ONLY_ISSUE
export FLEET_STUB_LOGIN=coordinator
unset CLAUDECODE

fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  mkdir -p "$FX/claude-log"
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
  export CLAUDE_BIN="$FX/bin/claude" CLAUDE_STUB_LOG="$FX/claude-log" CLAUDE_STUB_TARGET="acme/api" CLAUDE_CONFIG_FILE="$FX/claude.json"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
state() { node -e "const s = JSON.parse(require('fs').readFileSync('$FX/state/state.json', 'utf8')); const v = ($1); console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
set_config() { node -e "const f='$FX/fleet.config.json'; const fs=require('fs'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f,'utf8')), ...$1 }, null, 2))"; }
# records <text>: the epic comments whose body contains <text>, counted.
records() { node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json', 'utf8'))['acme/host#1'] || []; console.log(c.filter(x => x.body.includes(process.argv[1])).length)" "$1"; }
# allowed <package> <n>: the rules after --allowedTools in the claude stub's nth argv for <package>, one per line.
allowed() { node -e "const fs = require('fs'); if (!fs.existsSync(process.argv[1])) { console.log('(no argv file)'); process.exit(0); } const a = fs.readFileSync(process.argv[1], 'utf8').split('\n'); const i = a.indexOf('--allowedTools'); const out = []; if (i >= 0) for (const x of a.slice(i + 1)) { if (x.startsWith('--')) break; out.push(x); } console.log(out.join('\n'))" "$FX/claude-log/$1.$2.argv"; }
# wait_exit <issue>-<attempt>: until the detached worker's exit file is written.
wait_exit() { wait_for_file "$FX/state/logs/$1.exit" 30 || _fail "worker $1 exits" "no exit file"; }
launches() { compgen -G "$FX/claude-log/$1.*.argv" | wc -l | tr -d ' '; }
issue_labels() { node -e "const f='$FX/gh/issues.json'; const fs=require('fs'); const a=JSON.parse(fs.readFileSync(f,'utf8')); const i=a.find(x=>x.number===$1); i.labels=$2; fs.writeFileSync(f, JSON.stringify(a,null,2))"; }

# --- U. approval ---------------------------------------------------------------
U() { node -e "const u = require('$SRC/unblock.js'); const t = { repo: 'acme/api', permissions: { allow: $1, deny: $2 } }; const r = u.refusalApproval(t, $3, { tool: 'Bash', command: $4, rule: 'x' }); console.log(r.approved + ' ' + (r.by || '-') + ' ' + (r.denied || '-'))"; }
assert_eq 'true Bash(gh pr list *) -' "$(U "['Bash(gh pr list *)']" "[]" "[]" "'gh pr list --json x'")" "U: an allow rule approves a refusal"
assert_eq 'false Bash(gh pr list *) Bash(gh pr list --json *)' "$(U "['Bash(gh pr list *)']" "['Bash(gh pr list --json *)']" "[]" "'gh pr list --json x'")" "U: a refusal matching an allow rule and a deny rule is not approved"
assert_eq 'false Bash(docker compose *) Bash(docker compose *)' "$(U "[]" "['Bash(docker compose *)']" "['Bash(docker compose *)']" "'docker compose up'")" "U: a deny rule wins over a package rule too"
assert_eq 'false - -' "$(U "[]" "[]" "[]" "'docker compose up'")" "U: no rule, not approved"
assert_eq 'true Bash(docker compose *) -' "$(U "[]" "[]" "['Bash(docker compose *)']" "'docker compose up'")" "U: a package rule approves"

# --- A. an approved refusal re-dispatches once -------------------------------------
fixture a || exit 1
export CLAUDE_STUB_MODE_P1_1=blocker CLAUDE_STUB_DENY_P1_1='gh pr list --json x'
export CLAUDE_STUB_MODE_P1_2=blocker CLAUDE_STUB_DENY_P1_2='docker compose up'
export CLAUDE_STUB_MODE_P1_3=silent
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq '["P1.1","P1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id).sort()')" "A: the first cycle launches P1.1 and P1.2"
wait_exit 4-1; wait_exit 5-1
OUT=$(fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "A: the reaping cycle exits 0"
assert_eq '["P1.1 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "A: P1.1 is re-dispatched in the same cycle, as attempt 2; P1.2 is not"
assert_eq '1' "$(records 'refused commands approved: Bash(gh pr list *)')" "A: the epic carries the record"
assert_eq "refused commands approved: Bash(gh pr list *). Decided since your last attempt: refused:P1.1: refused commands approved: Bash(gh pr list *) (fleet, $(date -u +%Y-%m-%d))" "$(state 's.dispatches["P1.1"][1].reason')" "A: the dispatch reason names the approved rule, and the journaled decision (J0.9)"
assert_eq '{"P1.1":["Bash(gh pr list *)"]}' "$(state 's.refusalRedispatch')" "A: the re-dispatch is counted per rule"
wait_exit 4-2
assert_contains "$(allowed P1.1 2)" 'Bash(gh pr list *)' "A: the re-dispatch carries the rule after --allowedTools"
assert_eq 'parked' "$(state 's.sessions[5].status')" "A: P1.2 stays parked"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')" "A: a second refusal of the approved rule is not re-dispatched"
assert_eq '2' "$(launches P1.1)" "A: P1.1 was launched twice in all"
assert_eq 'parked' "$(state 's.sessions[4].status')" "A: P1.1 stays parked"
assert_contains "$(printf '%s' "$OUT" | js 'b.alarms.filter(a => a.code === "refusal-repeat").map(a => a.issue + " " + a.detail).join("\n")')" '4 P1.1' "A: refusal-repeat is raised for P1.1"
assert_contains "$(grep -n "'refusal-repeat'" "$FLEET_DIR/ui/src/alarm-codes.js")" "refusal-repeat" "A: the UI knows the alarm code"
assert_eq '1' "$(records 'refused commands approved: Bash(gh pr list *)')" "A: still one record"

# --- R. the report ---------------------------------------------------------------------
REPORT=$(node -e "const c = JSON.parse(require('fs').readFileSync('$FX/gh/comments.json', 'utf8'))['acme/host#1']; console.log(c.filter(x => x.body.includes('fleet-cycle:')).map(x => x.body).join('\n'))")
assert_contains "$REPORT" "**Refused commands**" "R: the epic report has a refused-commands section"
assert_contains "$REPORT" "- P1.1 (#4): \`gh pr list --json x\` — rule Bash(gh pr list *) — approved" "R: an approved refusal, its rule and package"
assert_contains "$REPORT" "- P1.2 (#5): \`docker compose up\` — rule Bash(docker compose *) — asked" "R: an asked refusal, its rule and package"

# --- B. an unapproved refusal asks for the exact rule -----------------------------------
LIST=$(fleet unblock list --json 2>/dev/null)
assert_eq '{"id":"refused:P1.2","class":"allow-rule","rules":["Bash(docker compose *)"],"recommended":"package","options":["package","target","keep"]}' \
  "$(printf '%s' "$LIST" | js 'b.items.filter(i => i.id === "refused:P1.2").map(i => ({ id: i.id, class: i.class, rules: i.rules, recommended: i.recommended, options: i.options.map(o => o.key) }))[0]')" "B: refused:P1.2, class allow-rule, rule Bash(docker compose *)"
assert_eq '0' "$(printf '%s' "$LIST" | js 'b.items.filter(i => i.id === "refused:P1.1").length')" "B: an approved refusal is not asked"
set_config '{ "decisionPolicy": "recommended", "decisionPolicyAllow": ["allow-rule", "lane-test"] }'
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '0' "$(printf '%s' "$OUT" | js 'b.decided.filter(d => d.id === "refused:P1.2").length')" "B: under decisionPolicy recommended, refused:P1.2 is not applied"
assert_eq 'stay (step package-allow)' "$(fleet unblock list --json 2>/dev/null | js 'b.items.find(i => i.id === "refused:P1.2").policy')" "B: it stays for a person"
set_config '{ "decisionPolicy": "manual" }'
OUT=$(fleet unblock apply --item refused:P1.2 --option package --apply 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "B: allow for this package exits 0"
assert_eq '["record:true","package-allow:true","unpark:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "B: record, package-allow, unpark"
assert_eq '{"P1.2":["Bash(docker compose *)"]}' "$(state 's.packageAllow')" "B: the rule is the package's"
issue_labels 6 "['agent-ready']"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2","P1.3"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id).sort()')" "B: P1.2 is relaunched, and P1.3 launched"
wait_exit 5-2; wait_exit 6-1
assert_contains "$(allowed P1.2 2)" 'Bash(docker compose *)' "B: P1.2's relaunch carries the package rule"
assert_eq 'Bash(gh pr list *)' "$(allowed P1.2 1)" "B: its first launch did not"
assert_eq 'Bash(gh pr list *)' "$(allowed P1.3 1)" "B: another package's launch does not carry it, only the target's rule"

# --- C. allow for this target --------------------------------------------------------------
fixture c || exit 1
OUT=$(fleet cycle --apply --json 2>/dev/null)
wait_exit 4-1; wait_exit 5-1
OUT=$(fleet cycle --apply --json 2>/dev/null)
OUT=$(fleet unblock apply --item refused:P1.2 --option target --apply 2>/dev/null); EXIT=$?
assert_eq 0 "$EXIT" "C: allow for this target exits 0"
assert_eq '["record:true","config-allow:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "C: record, config-allow"
assert_eq '["Bash(gh pr list *)","Bash(docker compose *)"]' "$(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync('$FX/fleet.config.json','utf8')).targets[0].permissions.allow))")" "C: the rule is appended to the target's allow list"
assert_eq '1' "$(compgen -G "$FX/fleet.config.json.bak-*" | wc -l | tr -d ' ')" "C: the old config is kept as a backup"
assert_eq 'false' "$(state "'packageAllow' in s")" "C: no package rule is written"
assert_eq '0' "$(fleet unblock list --json 2>/dev/null | js 'b.items.filter(i => i.id === "refused:P1.2").length')" "C: the refusal is approved now, so it is not asked"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')" "C: the next cycle re-dispatches P1.2 on the target's rule"

finish
