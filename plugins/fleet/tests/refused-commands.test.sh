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
#
# A0.5b (#606): a refusal is about the block (Class: allow-rule, or no ask), or
# it is not. P1.2 parked on the open ask of fixtures/refused-commands/ask.md
# (Class: lane-test), refused `docker compose up`:
#   W. a rule whose program writes files (sed -i, tee, cp, mv, rm, dd, truncate,
#      install, ln, patch) is told from one that does not.
#   D. the ask is listed before refused:P1.2; `deny` is recommended; the
#      question counts the commands and names the rules, the commands stay in
#      item.refused; a dry run of each option writes nothing; under
#      decisionPolicy recommended the item is not applied. `package` records
#      and writes the rule and does not unpark: a cycle launches nothing and
#      BLOCKER.md is in place. The ask answered, a cycle relaunches P1.2 with
#      the rule and the answer.
#   E. the same for `target`.
#   F. `deny` records, is not a hold, and takes the item off the list; the
#      package stays parked until its ask is answered, and its relaunch is told
#      the decision and carries no rule. A refused `sed -i` recommends `deny`
#      though the refusal is about the block, and the question carries the
#      warning; the policy does not apply it.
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
assert_eq '{"id":"refused:P1.2","class":"allow-rule","rules":["Bash(docker compose *)"],"recommended":"package","options":["package","target","deny","keep"]}' \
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

# =====================================================================================
# A0.5b (#606): a refusal beside an open ask
# =====================================================================================
# ask_fixture <name>: a fixture fleet whose P1.2 was refused `docker compose up`
# and is parked on the open ask of ask.md (Class: lane-test). P1.1 is not queued.
ask_fixture() {
  fixture "$1" || return 1
  issue_labels 4 "[]"
  export CLAUDE_STUB_MODE_P1_2=blocker CLAUDE_STUB_DENY_P1_2='docker compose up' CLAUDE_STUB_BLOCKER_P1_2=ask.md
  fleet cycle --apply --json > /dev/null 2>&1
  wait_exit 5-1
  fleet cycle --apply --json > /dev/null 2>&1
  WT=$(state 's.sessions[5].worktree')
}
# item <id> <js over i>: one item of `fleet unblock list`.
item() { fleet unblock list --json 2>/dev/null | ITEM_ID=$1 js "(i => i ? ($2) : 'no item ' + process.env.ITEM_ID)(b.items.find(i => i.id === process.env.ITEM_ID))"; }
ids() { fleet unblock list --json 2>/dev/null | js "b.items.filter(i => i.package === '$1').map(i => i.id)"; }
# snap: everything an apply could write, as one value.
snap() {
  cat "$FX/state/state.json" "$FX/gh/comments.json" "$FX/gh/writes.log" "$FX/fleet.config.json" "$WT/BLOCKER.md" | cksum
  [ -f "$FX/state/events.jsonl" ] && cksum < "$FX/state/events.jsonl"
  git -C "$WT" rev-parse HEAD; git --git-dir "$FX/remote.git" rev-parse feat/p1-2-docker
  compgen -G "$FX/fleet.config.json.bak-*" | wc -l
}
answered() { node -e "const fs = require('fs'); const f = '$FX/state/events.jsonl'; const ev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []; console.log(ev.filter(e => e.key === process.argv[1] && ['answered', 'acknowledged', 'applied'].includes(e.type)).map(e => e.type + ' ' + (e.option || '')).join(','))" "$1"; }
# answer_ask: P1.2's ask answered (b), and the stub's next run of P1.2 is silent.
answer_ask() {
  export CLAUDE_STUB_MODE_P1_2=silent; unset CLAUDE_STUB_DENY_P1_2
  OUT=$(fleet unblock apply --item ask:P1.2-a --option b --apply 2>/dev/null); EXIT=$?
  assert_eq '0|["record:true","unpark:true"]' "$EXIT|$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "$1: the ask answered: record, unpark"
  if [ -e "$WT/BLOCKER.md" ]; then _fail "$1: the ask's answer removes BLOCKER.md" "$WT/BLOCKER.md is there"; else _pass "$1: the ask's answer removes BLOCKER.md"; fi
}
TODAY=$(date -u +%Y-%m-%d)

# --- W. a rule that writes files ---------------------------------------------------------
W() { node -e "const u = require('$SRC/unblock.js'); console.log(process.argv.slice(1).filter(r => u.writesFiles(r)).join(' | '))" "$@"; }
assert_eq 'Bash(sed -i *) | Bash(sed -i.bak *) | Bash(sed --in-place *) | Bash(tee out.txt *) | Bash(tee) | Bash(cp a *) | Bash(mv a *) | Bash(rm -rf *) | Bash(dd if=/dev/zero *) | Bash(truncate -s *) | Bash(install -m *) | Bash(ln -s *) | Bash(patch -p1 *) | Bash(/bin/rm -rf *)' \
  "$(W 'Bash(sed -i *)' 'Bash(sed -i.bak *)' 'Bash(sed --in-place *)' 'Bash(tee out.txt *)' 'Bash(tee)' 'Bash(cp a *)' 'Bash(mv a *)' 'Bash(rm -rf *)' 'Bash(dd if=/dev/zero *)' 'Bash(truncate -s *)' 'Bash(install -m *)' 'Bash(ln -s *)' 'Bash(patch -p1 *)' 'Bash(/bin/rm -rf *)')" \
  "W: sed -i, tee, cp, mv, rm, dd, truncate, install, ln and patch write files"
assert_eq '' "$(W 'Bash(sed -n *)' 'Bash(docker compose *)' 'Bash(gh pr *)' 'Bash(lnav x *)' 'Bash(cpio -t *)' 'Bash(npm install *)' 'Bash(sed)' 'Read' 'WebFetch')" "W: sed -n, docker compose, npm install and a tool that is not Bash do not"

# --- D. `package` beside an open ask does not unpark ---------------------------------------
ask_fixture d || exit 1
assert_eq 'parked' "$(state 's.sessions[5].status')" "D: P1.2 is parked"
assert_contains "$(cat "$WT/BLOCKER.md")" '**Class:** lane-test' "D: on a BLOCKER.md of Class lane-test"
assert_eq '["ask:P1.2-a","refused:P1.2"]' "$(ids P1.2)" "D: the package's ask is listed before its refused item"
assert_eq 'deny|["package","target","deny","keep"]|allow-rule' "$(item refused:P1.2 'i.recommended + "|" + JSON.stringify(i.options.map(o => o.key)) + "|" + i.class')" "D: deny is recommended, after package and target"
assert_eq 'Do not allow: the worker does without|false' "$(item refused:P1.2 '(o => o.label + "|" + Boolean(o.hold))(i.options.find(o => o.key === "deny"))')" "D: deny is not a hold"
assert_eq 'P1.2 was refused 1 command that no rule allows. Allow Bash(docker compose *)?' "$(item refused:P1.2 'i.question')" "D: the question counts the commands and names the rule"
assert_eq '[{"tool":"Bash","command":"docker compose up","rule":"Bash(docker compose *)"}]' "$(item refused:P1.2 'i.refused')" "D: the commands stay in item.refused"
BEFORE=$(snap)
for o in package target deny keep; do
  OUT=$(fleet unblock apply --item refused:P1.2 --option "$o" 2>/dev/null); EXIT=$?
  assert_eq "0|true" "$EXIT|$(printf '%s' "$OUT" | js 'b.dryRun')" "D: a dry run of $o exits 0"
done
assert_eq "$BEFORE" "$(snap)" "D: a dry run of each option writes nothing"
OUT=$(fleet unblock apply --item refused:P1.2 --option package 2>/dev/null)
assert_eq '["record","package-allow"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "D: package plans record and package-allow, no unpark"
OUT=$(fleet unblock apply --item refused:P1.2 --option deny 2>/dev/null)
assert_eq '["record"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "D: deny plans the record alone"
set_config '{ "decisionPolicy": "recommended", "decisionPolicyAllow": ["allow-rule"] }'
assert_eq 'stay (option deny is for a person)' "$(item refused:P1.2 'i.policy')" "D: under decisionPolicy recommended, deny stays for a person"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]|0' "$(printf '%s' "$OUT" | js 'b.decided.filter(d => d.id === "refused:P1.2")')|$(records 'P1.2 refused decided')" "D: the policy cycle applies no refused item"
set_config '{ "decisionPolicy": "manual" }'
OUT=$(fleet unblock apply --item refused:P1.2 --option package --apply 2>/dev/null); EXIT=$?
assert_eq '0|["record:true","package-allow:true"]' "$EXIT|$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "D: package records and writes the rule, and does not unpark"
assert_eq '{"P1.2":["Bash(docker compose *)"]}' "$(state 's.packageAllow')" "D: the rule is the package's"
assert_file "$WT/BLOCKER.md" "D: BLOCKER.md is in place after package"
assert_eq '["ask:P1.2-a"]' "$(ids P1.2)" "D: the refused item is gone, the ask is open"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]|parked' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')|$(state 's.sessions[5].status')" "D: a cycle launches nothing; P1.2 stays parked"
assert_file "$WT/BLOCKER.md" "D: BLOCKER.md is in place after the cycle"
assert_eq '1' "$(launches P1.2)" "D: P1.2 was launched once"
answer_ask D
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "D: the ask answered, the cycle relaunches P1.2"
wait_exit 5-2
assert_contains "$(allowed P1.2 2)" 'Bash(docker compose *)' "D: the relaunch carries the rule"
assert_contains "$(state 's.dispatches["P1.2"][1].reason')" "ask:P1.2-a: run the browser runner (coordinator coordinator, $TODAY)" "D: and the ask's answer"
assert_contains "$(cat "$FX/claude-log/P1.2.2.argv")" "ask:P1.2-a: run the browser runner" "D: the worker's prompt holds the answer"

# --- E. the same for `target` ------------------------------------------------------------------
ask_fixture e || exit 1
OUT=$(fleet unblock apply --item refused:P1.2 --option target --apply 2>/dev/null); EXIT=$?
assert_eq '0|["record:true","config-allow:true"]' "$EXIT|$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "E: target records and writes the rule into the config"
assert_file "$WT/BLOCKER.md" "E: BLOCKER.md is in place after target"
assert_eq '["ask:P1.2-a"]' "$(ids P1.2)" "E: the refused item is gone, the ask is open"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]|parked' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')|$(state 's.sessions[5].status')" "E: a cycle launches nothing; P1.2 stays parked"
assert_file "$WT/BLOCKER.md" "E: BLOCKER.md is in place after the cycle"
assert_eq '0' "$(records 'refused commands approved')" "E: the cycle does not re-dispatch on the approved rule"
answer_ask E
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "E: the ask answered, the cycle relaunches P1.2"
wait_exit 5-2
assert_contains "$(allowed P1.2 2)" 'Bash(docker compose *)' "E: the relaunch carries the target's rule"
assert_contains "$(state 's.dispatches["P1.2"][1].reason')" "ask:P1.2-a: run the browser runner (coordinator coordinator, $TODAY)" "E: and the ask's answer"

# --- F. deny, and a rule that writes files ----------------------------------------------------
fixture f || exit 1
export CLAUDE_STUB_MODE_P1_1=blocker CLAUDE_STUB_DENY_P1_1='sed -i s/a/b/ src/x.txt'
export CLAUDE_STUB_MODE_P1_2=blocker CLAUDE_STUB_DENY_P1_2=$'docker compose up\ndocker compose ps' CLAUDE_STUB_BLOCKER_P1_2=ask.md
fleet cycle --apply --json > /dev/null 2>&1
wait_exit 4-1; wait_exit 5-1
fleet cycle --apply --json > /dev/null 2>&1
WT=$(state 's.sessions[5].worktree')
assert_eq 'parked parked' "$(state 's.sessions[4].status + " " + s.sessions[5].status')" "F: P1.1 and P1.2 are parked"
assert_eq 'deny|["Bash(sed -i *)"]' "$(item refused:P1.1 'i.recommended + "|" + JSON.stringify(i.rules)')" "F: sed -i refused: deny is recommended"
assert_eq 'P1.1 was refused 1 command that no rule allows. Allow Bash(sed -i *)? Bash(sed -i *) lets the worker write outside its lane.' "$(item refused:P1.1 'i.question')" "F: and the question carries the warning"
OUT=$(fleet unblock apply --item refused:P1.1 --option package 2>/dev/null)
assert_eq '["record","package-allow","unpark"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "F: with no ask, package still unparks"
assert_eq 'P1.2 was refused 2 commands that no rule allows. Allow Bash(docker compose *)?' "$(item refused:P1.2 'i.question')" "F: two commands under one rule are counted, the rule named once"
set_config '{ "decisionPolicy": "recommended", "decisionPolicyAllow": ["allow-rule"] }'
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]|0' "$(printf '%s' "$OUT" | js 'b.decided.filter(d => /^refused:/.test(d.id))')|$(records 'refused decided')" "F: under decisionPolicy recommended no refused item is applied, deny included"
set_config '{ "decisionPolicy": "manual" }'
OUT=$(fleet unblock apply --item refused:P1.2 --option deny --apply 2>/dev/null); EXIT=$?
assert_eq '0|["record:true"]' "$EXIT|$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "F: deny records the decision"
assert_eq '1' "$(records "P1.2 refused decided (coordinator coordinator, $TODAY): Do not allow: the worker does without.")" "F: the epic carries the record"
assert_eq 'answered deny,applied deny' "$(answered refused:P1.2)" "F: it is journaled as an answer, not a hold"
assert_eq '["ask:P1.2-a"]' "$(ids P1.2)" "F: deny takes the item off the list; the ask is open"
assert_eq 'false' "$(state "'packageAllow' in s")" "F: no rule is written"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '[]|parked' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id)')|$(state 's.sessions[5].status')" "F: a cycle launches nothing; P1.2 stays parked"
assert_file "$WT/BLOCKER.md" "F: BLOCKER.md is in place"
answer_ask F
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "F: the ask answered, the cycle relaunches P1.2"
wait_exit 5-2
assert_eq 'Bash(gh pr list *)' "$(allowed P1.2 2)" "F: the relaunch carries no new rule"
REASON=$(state 's.dispatches["P1.2"][1].reason')
assert_contains "$REASON" "refused:P1.2: Do not allow: the worker does without (coordinator coordinator, $TODAY)" "F: the relaunch is told the refusal was not allowed"
assert_contains "$REASON" "ask:P1.2-a: run the browser runner (coordinator coordinator, $TODAY)" "F: and the ask's answer"

# --- H. A1.0b (#613): an answer carries its rules -----------------------------------------
# refusalRule names the path of a refused file tool; ruleMatches reads it.
RM() { node -e "const r = require('$SRC/reap.js'); const rule = r.refusalRule(process.argv[1], process.argv[2]); console.log(rule + ' ' + process.argv.slice(3).map(t => r.ruleMatches(rule, ...t.split('|'))).join(' '))" "$@"; }
assert_eq 'Edit(//a/b.js) true false true' "$(RM Write /a/b.js 'Write|/a/b.js' 'Write|/a/c.js' 'Edit|/a/b.js')" "H: a refused Write of /a/b.js derives Edit(//a/b.js), which does not match /a/c.js"
assert_eq 'Read(//a/b.js) true false' "$(RM Read /a/b.js 'Read|/a/b.js' 'Read|/a/c.js')" "H: a refused Read derives Read(//a/b.js)"
assert_eq 'Write' "$(node -e "console.log(require('$SRC/reap.js').refusalRule('Write', 'rel/b.js'))")" "H: a refusal with no absolute path keeps the bare name"
assert_eq 'Bash(ls -la *)' "$(node -e "console.log(require('$SRC/reap.js').refusalRule('Bash', 'ls -la'))")" "H: a Bash rule is as it was"
# A path that is a pattern, holds a control character or a dot segment is not a rule for one file.
for T in Write Read; do
  for P in '/home/u/**' '/home/u/*.js' '/home/u/a?.js' '/home/u/[ab].js' '/home/u/{a,b}.js' '/home/u/!a.js' '/home/u/a\b.js' $'/home/u/a\nb.js' $'/home/u/a\tb.js' '/home/u/../x.js' '/home/u/./x.js' '/home/u/..'; do
    assert_eq "$T" "$(node -e "console.log(require('$SRC/reap.js').refusalRule(process.argv[1], process.argv[2]))" "$T" "$P")" "H: a refused $T of $(printf '%q' "$P") keeps the bare tool name"
  done
  WANT='Edit(//home/u/my file.js)'; [ "$T" = Read ] && WANT='Read(//home/u/my file.js)'
  assert_eq "$WANT" "$(node -e "console.log(require('$SRC/reap.js').refusalRule(process.argv[1], process.argv[2]))" "$T" '/home/u/my file.js')" "H: $T of a plain path with a space still gives its path rule"
done
assert_eq 'true true true false false' "$(node -e "const u = require('$SRC/unblock.js'); console.log(['Edit(//home/u/**)', 'Edit(//a/b?.js)', 'Edit(//a/[x].js)', 'Edit(//a/b.js)', 'Read(//a/**)'].map(r => u.writesFiles(r)).join(' '))")" "H: writesFiles is true for a recorded Edit rule holding a wildcard"
RG() { node -e "const r = require('$SRC/reap.js'); console.log(r.ruleMatches(process.argv[1], 'Write', process.argv[2]) + ' ' + r.ruleMatches(process.argv[1], 'NotebookEdit', process.argv[2]))" "$@"; }
assert_eq 'true true' "$(RG 'Edit(//a/**)' /a/x/y.js)" "H: Edit(//a/**) covers Write and NotebookEdit under /a"
assert_eq 'false false' "$(RG 'Edit(//a/**)' /ab/y.js)" "H: and not a sibling directory"
assert_eq 'true false' "$(node -e "const u = require('$SRC/unblock.js'); console.log(u.writesFiles('Write') + ' ' + u.writesFiles('Edit(//a/b.js)'))")" "H: a bare Write rule writes files; a rule naming one path does not"

ask_fixture h || exit 1
assert_eq '["Bash(docker compose *)"]' "$(item ask:P1.2-a 'i.allowable')" "H: the ask lists the rules of the package's unapproved refusals"
BEFORE=$(snap)
export CLAUDE_STUB_MODE_P1_2=silent; unset CLAUDE_STUB_DENY_P1_2
OUT=$(fleet unblock apply --item ask:P1.2-a --option b --allow 'Bash(rm -rf *)' --apply 2>/dev/null); EXIT=$?
assert_eq 64 "$EXIT" "H: --allow of a rule the refusals do not derive exits 64"
OUT=$(fleet unblock apply --item refused:P1.2 --option package --allow 'Bash(docker compose *)' --apply 2>/dev/null); EXIT=$?
assert_eq 64 "$EXIT" "H: --allow on an item that is not an ask exits 64"
OUT=$(fleet unblock apply --item ask:P1.2-a --option b --allow 'Bash(docker compose *)' --allow 'Bash(rm -rf *)' --apply 2>/dev/null); EXIT=$?
assert_eq 64 "$EXIT" "H: one rule not derived refuses the whole answer"
assert_eq "$BEFORE" "$(snap)" "H: a refused --allow writes nothing"
OUT=$(fleet unblock apply --item ask:P1.2-a --option b --allow 'Bash(docker compose *)' 2>/dev/null)
assert_eq '["record","package-allow","unpark"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "H: the plan has package-allow between record and unpark"
OUT=$(fleet unblock apply --item ask:P1.2-a --option b --allow 'Bash(docker compose *)' --apply 2>/dev/null); EXIT=$?
assert_eq '0|["record:true","package-allow:true","unpark:true"]' "$EXIT|$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "H: applied"
assert_eq '1' "$(records 'Allowed for this package: Bash(docker compose *)')" "H: the record names the rules"
assert_eq '{"P1.2":["Bash(docker compose *)"]}' "$(state 's.packageAllow')" "H: the rule is the package's"
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "H: the cycle relaunches P1.2"
wait_exit 5-2
assert_contains "$(allowed P1.2 2)" 'Bash(docker compose *)' "H: the launch carries the rule"

ask_fixture i || exit 1
answer_ask I
OUT=$(fleet cycle --apply --json 2>/dev/null)
assert_eq '["P1.2 2"]' "$(printf '%s' "$OUT" | js 'b.launched.map(l => l.id + " " + l.attempt)')" "I: the cycle relaunches P1.2"
wait_exit 5-2
assert_eq 'Bash(gh pr list *)' "$(allowed P1.2 2)" "I: without --allow the launch carries no new rule"

# --- G. the wizard's fixture is what the list gives -------------------------------------------
# ui/test/fixtures/unblock-items-refused.json: P1.2's items when it is parked on
# the open ask and was refused the ten commands of ten-commands.txt, one of them
# `sed -i`. The fixture directory and the time parked are made constant.
fixture g || exit 1
issue_labels 4 "[]"
export CLAUDE_STUB_MODE_P1_2=blocker CLAUDE_STUB_BLOCKER_P1_2=ask.md
CLAUDE_STUB_DENY_P1_2=$(cat "$FLEET_DIR/tests/fixtures/refused-commands/ten-commands.txt"); export CLAUDE_STUB_DENY_P1_2
fleet cycle --apply --json > /dev/null 2>&1
wait_exit 5-1
fleet cycle --apply --json > /dev/null 2>&1
UI_FIXTURE="$FLEET_DIR/ui/test/fixtures/unblock-items-refused.json"
LISTED=$(fleet unblock list --json 2>/dev/null | FX="$FX" node -e "
  const b = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const items = b.items.filter(i => i.package === 'P1.2').map(i => ({ ...i, since: '2026-12-31T09:00:00.000Z' }));
  console.log(JSON.stringify({ items }, null, 2).split(process.env.FX).join('/fixture'));")
assert_eq '10|deny' "$(item refused:P1.2 'i.refused.length + "|" + i.recommended')" "G: ten refused commands, deny recommended"
assert_contains "$(item refused:P1.2 'i.question')" 'P1.2 was refused 10 commands that no rule allows. Allow Bash(sed -i *), ' "G: the question counts them and names the rules"
assert_contains "$(item refused:P1.2 'i.question')" '? Bash(sed -i *) lets the worker write outside its lane.' "G: and ends with the warning"
assert_eq 'true' "$(item refused:P1.2 'i.question.length < 400 && !i.question.includes("REFRESH_MS")')" "G: the question holds no command"
assert_eq "$(cat "$UI_FIXTURE" 2>&1)" "$LISTED" "G: ui/test/fixtures/unblock-items-refused.json is what the list gives"

finish
