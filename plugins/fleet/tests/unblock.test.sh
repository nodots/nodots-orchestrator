#!/usr/bin/env bash
# `fleet unblock list --json` and `fleet unblock apply` (UW), on the unblock
# fixture fleet (tests/fixtures/ui-unblock/setup.sh) with the gh stub and a
# bare git remote.
#
# What is proved:
#   A. list: the parked ask (N3.4-a, from the real N3.4 BLOCKER.md), the
#      escalation-cap alarm and the held package, oldest first; each with its
#      options and the recommended one; a wip-cap alarm and a ready package are
#      not items.
#   B. apply without --apply prints the plan and writes nothing.
#   C. apply --apply on the ask: record (epic comment), unpark (BLOCKER.md
#      removed in a commit of its own, plain-pushed), rework (REWORK at the
#      pushed head on the open PR); the ask is then no longer listed.
#   D. config: escalation-cap "raise" sets maxEscalations one higher, keeps a
#      backup, and records the decision.
#   E. label: the held package's "ready" adds agent-ready; "hold" records only.
#   F. the latch: an item whenever state.json is latched, listed first; Resume
#      clears it with the note as reason, Stay latched records only.
#   K. an option that asks for a lane change has a manual step, linked to the issue.
#   L. a parsed option that says to hold, wait, keep, defer or leave the package
#      parked is a hold (the real VN3 BLOCKER.md, nodots-tms #738): record only,
#      no unpark, and the ask stays listed; the ask's other option unparks.
#   G. stop on first failure: a rejected push stops the plan after record; the
#      rework step is not run, and the report names what ran and what did not.
#   H. usage: no --item, an unknown option, a free-text-only decision with no
#      note: 64 and nothing written; an unknown item: 1; a held lock: 79, the
#      holder in the report and "nothing written".
#   I. the UI: GET /api/fleets/:id/unblock lists the items (unblock.list in a
#      read worker, no fleet command); POST .../unblock/preview and .../unblock/apply run it through
#      the action runner (logged in ui-actions.jsonl); a peer gets 403 and
#      nothing runs. GET .../unblock and GET .../packages carry the cycle lock:
#      held, with its holder, while a live cycle holds it.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
# This machine's boot id as store.js reads it (Linux boot_id, macOS kern.boottime).
BOOT_ID=$(node -e "console.log(require('$FLEET_DIR/src/store.js').bootId())")
SETUP="$FLEET_DIR/tests/fixtures/ui-unblock/setup.sh"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

unset FLEET_CONFIG FLEET_UI_FLEET_BIN
export FLEET_STUB_LOGIN=coordinator

# fixture <name> -- a fresh fixture fleet in $TMP/<name>; sets FX and the stub env.
fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
}
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
writes() { cat "$FX/gh/writes.log"; }
comments() { node -e "const c = require('$FX/gh/comments.json')['$1'] || []; console.log(JSON.stringify(c.map(x => x.body)))"; }
BRANCH=feat/n3-4-queues-admin-names
CELL=".agentic/cells/$BRANCH/BLOCKER.md"
TODAY=$(date -u +%Y-%m-%d)

# --- A. list ------------------------------------------------------------------------------
fixture a || exit 1
OUT=$(fleet unblock list --json 2>"$TMP/a.err"); RC=$?
assert_eq 0 "$RC" "list --json exits 0"
assert_eq '["ask:N3.4-a","alarm:escalation-cap#5","held:6"]' "$(printf '%s' "$OUT" | js 'b.items.map(i => i.id)')" "list: the parked ask, the escalation-cap and the held package, oldest first"
assert_eq '["blocker","alarm","held"]' "$(printf '%s' "$OUT" | js 'b.items.map(i => i.source)')" "list: each item's source"
ASK='b.items.find(i => i.id === "ask:N3.4-a")'
assert_eq '["a","b","c","keep"]' "$(printf '%s' "$OUT" | js "$ASK.options.map(o => o.key)")" "ask: the three parsed options and Keep parked"
assert_eq 'b' "$(printf '%s' "$OUT" | js "$ASK.recommended")" "ask: the recommended option is the one the blocker names (split)"
assert_eq '["record","unpark","rework"]' "$(printf '%s' "$OUT" | js "$ASK.options.find(o => o.key === 'b').steps.map(s => s.kind)")" "ask: deciding the only ask records, unparks, and posts REWORK on the open PR"
assert_eq '["record"]' "$(printf '%s' "$OUT" | js "$ASK.options.find(o => o.key === 'keep').steps.map(s => s.kind)")" "ask: Keep parked records only"
assert_eq '{"steps":["record"],"hold":true}' "$(printf '%s' "$OUT" | js "(o => ({ steps: o.steps.map(s => s.kind), hold: Boolean(o.hold) }))($ASK.options.find(o => o.key === 'a'))")" "ask: (a) wait for #878 and #871 is a hold: records only, no unpark, no manual step"
assert_eq 'How does N3.4 proceed?|the next N3.4 dispatch|tracked-task|blocked on a merge' "$(printf '%s' "$OUT" | js "[$ASK.question, $ASK.decideBy, $ASK.blocker.fields.kind, $ASK.blocker.fields.bucket].join('|')")" "ask: question, decide-by and header fields"
assert_eq '40' "$(printf '%s' "$OUT" | js "$ASK.pr.number")" "ask: the package's open PR"
ESC='b.items.find(i => i.id === "alarm:escalation-cap#5")'
assert_eq '["raise","recut","hold"]|recut' "$(printf '%s' "$OUT" | js "$ESC.options.map(o => o.key).join(',') && JSON.stringify($ESC.options.map(o => o.key)) + '|' + $ESC.recommended")" "escalation-cap: raise, re-cut, hold; re-cut recommended"
assert_eq '{"kind":"config","key":"maxEscalations","from":2,"to":3}' "$(printf '%s' "$OUT" | js "$ESC.options[0].steps[1]")" "escalation-cap: raise sets maxEscalations 2 -> 3"
assert_eq 'https://github.com/acme/host/issues/5' "$(printf '%s' "$OUT" | js "$ESC.options.find(o => o.key === 'recut').manual")" "escalation-cap: re-cut links the issue (by hand)"
HELD='b.items.find(i => i.id === "held:6")'
assert_eq 'hold|Depends on: N3.4 (#4) merging first.|false' "$(printf '%s' "$OUT" | js "[$HELD.recommended, $HELD.held.dependencyLine, $HELD.held.depsMerged].join('|')")" "held: its dependency line; hold recommended while the dependency is unmerged"
assert_eq '["record","label"]' "$(printf '%s' "$OUT" | js "$HELD.options[0].steps.map(s => s.kind)")" "held: ready records and labels"
assert_empty "$(writes)" "list writes nothing"

# --- B. dry run ----------------------------------------------------------------------------
OUT=$(fleet unblock apply --item ask:N3.4-a --option b --note "six of eight need neither dependency" 2>"$TMP/b.err"); RC=$?
assert_eq 0 "$RC" "apply dry run exits 0"
assert_eq '["record","unpark","rework"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "dry run: the plan's steps"
assert_eq "comment on acme/host#1: N3.4-a decided (coordinator coordinator, $TODAY): split N3.4 now into N3.4a — the six independent locations, launchable today — and N3.4b — exceptions assignment and rti.conditions scope, after #871 and N3.0 merge. six of eight need neither dependency" "$(printf '%s' "$OUT" | js 'b.plan[0].detail')" "dry run: the record line"
assert_contains "$(cat "$TMP/b.err")" "dry run" "dry run: says so on stderr"
assert_empty "$(writes)" "dry run: no tracker write"
assert_file "$FX/worktrees/api-n3-4/$CELL" "dry run: BLOCKER.md is still there"

# --- C. apply the ask -----------------------------------------------------------------------
BEFORE=$(git --git-dir "$FX/remote.git" rev-parse "$BRANCH")
OUT=$(fleet unblock apply --item ask:N3.4-a --option b --note "six of eight need neither dependency" --apply 2>"$TMP/c.err"); RC=$?
assert_eq 0 "$RC" "apply --apply exits 0"
assert_eq '["record:true","unpark:true","rework:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "apply: every step ran"
AFTER=$(git --git-dir "$FX/remote.git" rev-parse "$BRANCH")
assert_ne "$BEFORE" "$AFTER" "apply: the branch moved on the remote"
assert_eq "$BEFORE" "$(git --git-dir "$FX/remote.git" rev-parse "$AFTER^")" "apply: by one commit, a fast-forward (plain push)"
assert_eq "D	$CELL" "$(git --git-dir "$FX/remote.git" diff --name-status "$AFTER^" "$AFTER")" "apply: the commit removes BLOCKER.md and nothing else"
assert_eq "$AFTER" "$(printf '%s' "$OUT" | js 'b.ran[1].sha')" "apply: the report carries the commit sha"
assert_eq "[\"N3.4-a decided (coordinator coordinator, $TODAY): split N3.4 now into N3.4a — the six independent locations, launchable today — and N3.4b — exceptions assignment and rti.conditions scope, after #871 and N3.0 merge. six of eight need neither dependency\"]" "$(comments 'acme/host#1')" "apply: one comment on the epic, the decision"
assert_eq "[\"REWORK: coordinator @ $AFTER\"]" "$(comments 'acme/api#40')" "apply: REWORK at the pushed head on PR #40"
assert_eq 'https://example.invalid/1#c|https://example.invalid/40#c' "$(printf '%s' "$OUT" | js 'b.ran[0].url + "|" + b.ran[2].url')" "apply: the report carries the comment and REWORK URLs"
assert_eq '["alarm:escalation-cap#5","held:6"]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.map(i => i.id)')" "after apply: the ask is no longer listed"

# --- D. config ---------------------------------------------------------------------------------
OUT=$(fleet unblock apply --item alarm:escalation-cap#5 --option raise --note "flaky runner, not the package" --apply 2>"$TMP/d.err"); RC=$?
assert_eq 0 "$RC" "raise exits 0"
assert_eq 3 "$(node -e "console.log(require('$FX/fleet.config.json').maxEscalations)")" "raise: maxEscalations is 3"
BAK=$(ls "$FX"/fleet.config.json.bak-* 2>/dev/null | head -n 1)
assert_nonempty "$BAK" "raise: a backup of the config is kept"
[ -n "$BAK" ] && assert_eq 2 "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$BAK', 'utf8')).maxEscalations)")" "raise: the backup holds the old value"
assert_contains "$(comments 'acme/host#1')" "P2.2 escalation-cap decided (coordinator coordinator, $TODAY): Raise maxEscalations from 2 to 3. flaky runner, not the package" "raise: the decision is recorded"

# --- E. label -----------------------------------------------------------------------------------
: > "$FX/gh/writes.log"
OUT=$(fleet unblock apply --item held:6 --option hold --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "hold exits 0"
assert_eq "comment acme/host 1" "$(writes)" "hold: records the decision and changes nothing else"
assert_eq '["held:6"]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.map(i => i.id)')" "hold: the package is still listed (a hold does not decide it)"
: > "$FX/gh/writes.log"
OUT=$(fleet unblock apply --item held:6 --option ready --note "N3.4 is re-cut; P2.3 can start" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "ready exits 0"
assert_eq "$(printf 'comment acme/host 1\nedit 6 +agent-ready')" "$(writes)" "ready: records, then adds agent-ready"
assert_eq '[]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.map(i => i.id)')" "ready: nothing is blocked any more"

# --- F. the latch: an item whenever state.json is latched, listed first --------------------------
fixture f || exit 1
node -e "
const fs = require('fs');
const s = JSON.parse(fs.readFileSync('$FX/state/state.json', 'utf8'));
s.latched = { at: '2026-12-18T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' };
fs.writeFileSync('$FX/state/state.json', JSON.stringify(s));
"
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq 'latched' "$(printf '%s' "$OUT" | js 'b.items[0].id')" "latched: an item with no latched alarm in the newest cycle record, and listed first"
assert_eq '["resume","stay"]|resume' "$(printf '%s' "$OUT" | js 'JSON.stringify(b.items[0].options.map(o => o.key)) + "|" + b.items[0].recommended')" "latched: Resume (recommended) or Stay latched"
assert_eq 'Resume|Stay latched|true' "$(printf '%s' "$OUT" | js '[b.items[0].options[0].label, b.items[0].options[1].label, b.items[0].options[0].noteRequired].join("|")')" "latched: the option labels; Resume needs a note"
assert_contains "$(printf '%s' "$OUT" | js 'b.items[0].question')" "3 consecutive cycles without movement" "latched: the latch reason is shown"
# A latched alarm in the newest record is not a second item.
node -e "
const fs = require('fs');
const f = '$FX/state/cycles/20261218T080000Z-0001.json';
const r = JSON.parse(fs.readFileSync(f, 'utf8'));
r.alarms.push({ code: 'latched', detail: 'stop condition fired after 3 cycles without movement' });
fs.writeFileSync(f, JSON.stringify(r));
"
assert_eq '1' "$(fleet unblock list --json 2>/dev/null | js 'b.items.filter(i => /latch/.test(i.id)).length')" "latched: one item, whatever the cycle record holds"
OUT=$(fleet unblock apply --item latched --option stay --note "not yet" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "stay latched exits 0"
assert_eq 'latched' "$(fleet unblock list --json 2>/dev/null | js 'b.items[0].id')" "stay latched: still listed (a hold does not decide it)"
: > "$FX/gh/writes.log"
OUT=$(fleet unblock apply --item latched --option resume --apply 2>"$TMP/f.err"); RC=$?
assert_eq 64 "$RC" "resume without a note: 64"
assert_empty "$(writes)" "resume without a note: nothing written"
OUT=$(fleet unblock apply --item latched --option resume --note "N3.4 decided; work can move" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "resume exits 0"
assert_eq '["record","resume"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step)')" "resume: records, then resumes"
assert_eq 'null|N3.4 decided; work can move' "$(node -e "const s = require('$FX/state/state.json'); console.log(s.latched + '|' + s.resumes[s.resumes.length - 1].reason)")" "resume: the latch is cleared, the note its reason"
assert_eq 'false' "$(fleet unblock list --json 2>/dev/null | js 'b.items.some(i => /latch/.test(i.id))')" "resume: no latch item once the state is not latched"

# --- G. stop on the first failure -----------------------------------------------------------------
fixture g || exit 1
printf '#!/bin/sh\necho "pre-receive: pushes are refused here" >&2\nexit 1\n' > "$FX/remote.git/hooks/pre-receive"
chmod 755 "$FX/remote.git/hooks/pre-receive"
BEFORE=$(git --git-dir "$FX/remote.git" rev-parse "$BRANCH")
OUT=$(fleet unblock apply --item ask:N3.4-a --option c --apply 2>"$TMP/g.err"); RC=$?
assert_eq 1 "$RC" "a rejected push: exit 1"
assert_eq '["record:true","unpark:false"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "a rejected push: record ran, unpark failed, nothing after it ran"
assert_eq '["rework"]' "$(printf '%s' "$OUT" | js 'b.notRun')" "a rejected push: the report names the step not run"
assert_contains "$(printf '%s' "$OUT" | js 'b.failed.error')" "pushes are refused here" "a rejected push: the error carries git's message"
assert_contains "$(cat "$TMP/g.err")" "not run: rework" "a rejected push: the summary names what did not run"
assert_eq "$BEFORE" "$(git --git-dir "$FX/remote.git" rev-parse "$BRANCH")" "a rejected push: the remote branch is unchanged"
assert_eq '[]' "$(comments 'acme/api#40')" "a rejected push: no REWORK was posted"
assert_eq "comment acme/host 1" "$(writes)" "a rejected push: the only tracker write is the record"

# --- H. usage -----------------------------------------------------------------------------------------
fixture h || exit 1
fleet unblock apply --option a > /dev/null 2>&1; assert_eq 64 "$?" "apply without --item: 64"
fleet unblock apply --item ask:N3.4-a > /dev/null 2>&1; assert_eq 64 "$?" "apply without --option: 64"
fleet unblock apply --item ask:N3.4-a --option z --apply > /dev/null 2>&1; assert_eq 64 "$?" "an option the item does not have: 64"
fleet unblock apply --item ask:N3.4-a --option a --bogus > /dev/null 2>&1; assert_eq 64 "$?" "an unknown flag: 64"
fleet unblock frob > /dev/null 2>&1; assert_eq 64 "$?" "an unknown subcommand: 64"
fleet unblock apply --item held:99 --option ready --apply > /dev/null 2>&1; assert_eq 1 "$?" "an unknown item: 1"
printf '{"pid":%s,"host":"%s","bootId":"%s","startedAt":"%s"}' "$$" "$(hostname)" "$BOOT_ID" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$FX/state/cycle.lock"
OUT=$(fleet unblock apply --item held:6 --option ready --apply 2>"$TMP/h.err"); RC=$?
assert_eq 79 "$RC" "another cycle holds the lock: 79"
assert_eq "cycle $$@$(hostname) started" "$(printf '%s' "$OUT" | js 'b.locked.replace(/ started .*/, " started")')" "the lock: the report names the holder"
assert_contains "$(cat "$TMP/h.err")" "still holds the lock; nothing written" "the lock: the summary says nothing was written"
rm -f "$FX/state/cycle.lock"
assert_empty "$(writes)" "usage errors and the lock: nothing written"
# An ask whose options were not parsed takes a free-text decision, and needs a note.
WT="$FX/worktrees/api-n3-4"
printf '# BLOCKER: N3.4 — x\n\n**Kind:** human-decision\n\n## The ask\n\nN3.4-z: copy the baselines, and paste the message : copy, and paste : decide-by next cycle : cost-of-waiting red\n' > "$WT/$CELL"
git -C "$WT" commit -qam "N3.4: blocker rewritten"
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq 'false|["decide","keep"]|null' "$(printf '%s' "$OUT" | js '((i) => i.optionsParsed + "|" + JSON.stringify(i.options.map(o => o.key)) + "|" + i.recommended)(b.items.find(i => i.id === "ask:N3.4-z"))')" "options not parsed: a free-text decision and Keep parked, nothing preselected"
assert_contains "$(printf '%s' "$OUT" | js 'b.items.find(i => i.id === "ask:N3.4-z").raw')" "N3.4-z: copy the baselines" "options not parsed: the raw ask is shown"
fleet unblock apply --item ask:N3.4-z --option decide --apply > /dev/null 2>&1; assert_eq 64 "$?" "a free-text decision without a note: 64"
assert_empty "$(writes)" "a free-text decision without a note: nothing written"

# --- J. a blocker with two asks: only its last open ask unparks ---------------------------------------
fixture j || exit 1
WT="$FX/worktrees/api-n3-4"
cp "$FLEET_DIR/tests/fixtures/blockers/feat-n3-0-label-types.md" "$WT/$CELL"
git -C "$WT" commit -qam "N3.4: two asks"
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '["ask:N3.0-h","ask:N3.0-i"]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => i.source === "blocker").map(i => i.id)')" "two asks: two items"
assert_eq '["record"]' "$(printf '%s' "$OUT" | js 'b.items.find(i => i.id === "ask:N3.0-h").options.find(o => o.key === "a").steps.map(s => s.kind)')" "two asks: deciding one only records; BLOCKER.md stays"
fleet unblock apply --item ask:N3.0-h --option a --apply > /dev/null 2>&1; assert_eq 0 "$?" "two asks: the first decided"
assert_file "$WT/$CELL" "two asks: BLOCKER.md is still there"
OUT=$(fleet unblock list --json 2>/dev/null)
assert_eq '["ask:N3.0-i"]' "$(printf '%s' "$OUT" | js 'b.items.filter(i => i.source === "blocker").map(i => i.id)')" "two asks: the decided one is no longer listed"
assert_eq '["record","unpark","rework"]' "$(printf '%s' "$OUT" | js 'b.items.find(i => i.id === "ask:N3.0-i").options.find(o => o.key === "a").steps.map(s => s.kind)')" "two asks: the last open ask unparks"

# --- K. an option that asks for a lane change has a manual step --------------------------------------
fixture k || exit 1
WT="$FX/worktrees/api-n3-4"
cp "$FLEET_DIR/tests/fixtures/blockers/feat-n3-0-label-types.md" "$WT/$CELL"
git -C "$WT" commit -qam "N3.4: two asks"
OUT=$(fleet unblock list --json 2>/dev/null)
ITEM='b.items.find(i => i.id === "ask:N3.0-i")'
assert_eq '["record","manual"]' "$(printf '%s' "$OUT" | js "$ITEM.options.find(o => o.key === 'b').steps.map(s => s.kind)")" "manual: (b) widen the lane gets a manual step"
assert_eq '["record"]' "$(printf '%s' "$OUT" | js "$ITEM.options.find(o => o.key === 'c').steps.map(s => s.kind)")" "manual: (c) asks for no lane change, no manual step"
OUT=$(fleet unblock apply --item ask:N3.0-i --option b 2>/dev/null)
assert_eq "manual|re-cut the lane in #4's \`### SCOPE.json\` before the next cycle; this wizard does not edit issue bodies|https://github.com/acme/host/issues/4" "$(printf '%s' "$OUT" | js '[b.plan[1].step, b.plan[1].detail, b.plan[1].url].join("|")')" "manual: the preview shows the step, linked to the issue"
OUT=$(fleet unblock apply --item ask:N3.0-i --option b --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "manual: apply exits 0"
assert_eq 'record:true,manual:true' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok).join(",")')" "manual: the step is reported, nothing is run for it"
assert_eq "comment acme/host 1" "$(writes)" "manual: the only write is the record"

# --- L. a hold option of a parked ask: record only, no unpark --------------------------------------
fixture l || exit 1
WT="$FX/worktrees/api-n3-4"
cp "$FLEET_DIR/tests/fixtures/blockers/test-vn3-gate.md" "$WT/$CELL"
git -C "$WT" commit -qam "N3.4: the VN3 blocker"
git -C "$WT" push -q origin "$BRANCH"
OUT=$(fleet unblock list --json 2>/dev/null)
ITEM='b.items.find(i => i.id === "ask:VN3-1")'
assert_eq '["a","b","keep"]|a' "$(printf '%s' "$OUT" | js "JSON.stringify($ITEM.options.map(o => o.key)) + '|' + $ITEM.recommended")" "hold: VN3-1's two options and Keep parked; (a) recommended"
STEPS='(o => ({ steps: o.steps.map(s => s.kind), hold: Boolean(o.hold) }))'
assert_eq '{"steps":["record"],"hold":true}' "$(printf '%s' "$OUT" | js "$STEPS($ITEM.options.find(o => o.key === 'a'))")" "hold: (a) hold VN3 until the five merges land records only"
assert_eq '{"steps":["record","unpark","rework"],"hold":false}' "$(printf '%s' "$OUT" | js "$STEPS($ITEM.options.find(o => o.key === 'b'))")" "hold: (b) land the ratchet test now unparks"
OUT=$(fleet unblock apply --item ask:VN3-1 --option a 2>/dev/null)
assert_eq '["record"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "hold: the dry-run plan of (a) is the record alone"
BEFORE=$(git --git-dir "$FX/remote.git" rev-parse "$BRANCH")
: > "$FX/gh/writes.log"
OUT=$(fleet unblock apply --item ask:VN3-1 --option a --note "wait for N3.0-N3.4" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "hold: apply (a) exits 0"
assert_eq '["record:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "hold: apply (a) records and runs nothing else"
assert_eq "comment acme/host 1" "$(writes)" "hold: the only write is the record"
assert_file "$WT/$CELL" "hold: BLOCKER.md is still there"
assert_eq "$BEFORE" "$(git --git-dir "$FX/remote.git" rev-parse "$BRANCH")" "hold: the remote branch is unchanged"
assert_eq '["ask:VN3-1"]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.filter(i => i.source === "blocker").map(i => i.id)')" "hold: the ask is still listed (a hold does not decide it)"
OUT=$(fleet unblock apply --item ask:VN3-1 --option b --note "the issue is rewritten" --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "hold: apply (b) exits 0"
assert_eq '["record","unpark","rework"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step)')" "hold: (b) records, unparks and posts REWORK"
assert_eq '[]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.filter(i => i.source === "blocker").map(i => i.id)')" "hold: (b) decides the ask"

# --- I. the UI routes ------------------------------------------------------------------------------------
fixture i || exit 1
start_ui() {
  (cd "$FX" && exec node "$FLEET_DIR/bin/fleet-ui.js" --port 0 "$@") > "$TMP/ui.out" 2> "$TMP/ui.err" &
  PIDS+=("$!")
  for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
  URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
  PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#'); TOKEN=${URL##*#token=}; BASE="http://127.0.0.1:$PORT"
}
export FLEET_UI_DIST="$TMP/no-dist"
# A drop fleet (a peer read from a snapshot) whose newest cycle raised escalation-cap.
mkdir -p "$TMP/drop"
node -e "
const fs = require('fs');
const { alarmsOf } = require('$FLEET_DIR/src/snapshot');
const s = JSON.parse(fs.readFileSync('$FLEET_DIR/tests/fixtures/ui-drop/valid/snapshot.json', 'utf8'));
s.at = new Date().toISOString();
const newest = s.cycles.slice().sort((a, b) => String(b.cycleId).localeCompare(String(a.cycleId)))[0];
newest.alarms = [...(newest.alarms || []), { code: 'escalation-cap', detail: 'D1.2 has been re-dispatched 2 time(s); last: timeout. Holding.', issue: 12 }];
s.alarms = alarmsOf(s.cycles);
fs.writeFileSync('$TMP/drop/snapshot.json', JSON.stringify(s));
"
start_ui --config "$FX/fleet.config.json" --drop "$TMP/drop#lab"
get() { curl -s -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
post() { curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H "Origin: $BASE" --data "$2" "$BASE$1"; }
R=$(get /api/fleets/fleet/unblock)
assert_eq 200 "$(printf '%s' "$R" | tail -n 1)" "GET unblock: 200"
assert_eq '["ask:N3.4-a","alarm:escalation-cap#5","held:6"]|false' "$(printf '%s' "$R" | sed '$d' | js 'JSON.stringify(b.items.map(i => i.id)) + "|" + b.readOnly')" "GET unblock: the items, writable"
assert_eq '{"held":false}' "$(printf '%s' "$R" | sed '$d' | js 'b.lock')" "GET unblock: the cycle lock is free"
assert_eq '{"held":false}' "$(get /api/fleets/fleet/packages | sed '$d' | js 'b.lock')" "GET packages: the cycle lock is free"
LOCKED_AT=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
printf '{"pid":%s,"host":"%s","bootId":"%s","startedAt":"%s"}' "$$" "$(hostname)" "$BOOT_ID" "$LOCKED_AT" > "$FX/state/cycle.lock"
HOLDER="{\"held\":true,\"holder\":{\"pid\":$$,\"host\":\"$(hostname)\",\"startedAt\":\"$LOCKED_AT\"},\"reason\":\"cycle $$@$(hostname) started $LOCKED_AT still holds the lock\"}"
assert_eq "$HOLDER" "$(get /api/fleets/fleet/unblock | sed '$d' | js 'b.lock')" "GET unblock: a live cycle holds the lock, named"
assert_eq "$HOLDER" "$(get /api/fleets/fleet/packages | sed '$d' | js 'b.lock')" "GET packages: a live cycle holds the lock, named (read on every poll, not cached)"
assert_file "$FX/state/cycle.lock" "reading the lock does not take it or move it"
rm -f "$FX/state/cycle.lock"
assert_eq '{"held":false}' "$(get /api/fleets/fleet/packages | sed '$d' | js 'b.lock')" "GET packages: free again once the lock is gone"
R=$(post /api/fleets/fleet/unblock/preview '{"item":"held:6","option":"ready","note":"go"}')
assert_eq 200 "$(printf '%s' "$R" | tail -n 1)" "POST preview: 200"
assert_eq '["record","label"]|0' "$(printf '%s' "$R" | sed '$d' | js 'JSON.stringify(b.report.plan.map(s => s.step)) + "|" + b.exit')" "POST preview: the dry-run plan"
assert_empty "$(writes)" "POST preview: nothing written"
R=$(post /api/fleets/fleet/unblock/apply '{"item":"held:6","option":"ready","note":"go"}')
assert_eq 200 "$(printf '%s' "$R" | tail -n 1)" "POST apply: 200"
assert_eq '["record","label"]|0' "$(printf '%s' "$R" | sed '$d' | js 'JSON.stringify(b.report.ran.map(s => s.step)) + "|" + b.exit')" "POST apply: the steps ran"
assert_contains "$(writes)" "edit 6 +agent-ready" "POST apply: agent-ready added"
assert_eq '["unblock-apply"]' "$(node -e "console.log(JSON.stringify(require('fs').readFileSync('$FX/state/ui-actions.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l).action)))")" "apply is logged by the action runner; a preview, a dry run, takes no slot and is not"
assert_contains "$(node -e "console.log(JSON.stringify(require('fs').readFileSync('$FX/state/ui-actions.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l).args)[0]))")" '"--apply"' "the apply's argv carries --apply"
for bad in '"allow":"x"' '"allow":[1]' '"allow":[""]' '"allow":["--apply"]'; do
  R=$(post /api/fleets/fleet/unblock/apply "{\"item\":\"held:6\",\"option\":\"ready\",$bad}")
  assert_eq 400 "$(printf '%s' "$R" | tail -n 1)" "POST apply with $bad: 400"
done
: > "$FX/gh/writes.log"
R=$(post /api/fleets/fleet/unblock/apply '{"item":"alarm:escalation-cap#5","option":"hold","allow":["Bash(rm -rf *)"]}')
assert_eq '200|64' "$(printf '%s' "$R" | tail -n 1)|$(printf '%s' "$R" | sed '$d' | js 'b.exit')" "POST apply with an allow on an item that is not an ask: the command's exit 64"
assert_empty "$(writes)" "POST apply with a refused allow writes nothing"
R=$(post /api/fleets/fleet/unblock/apply '{"item":"held:6"}')
assert_eq 400 "$(printf '%s' "$R" | tail -n 1)" "POST apply without an option: 400"
: > "$FX/gh/writes.log"
R=$(get /api/fleets/drop-lab/unblock)
assert_eq 200 "$(printf '%s' "$R" | tail -n 1)" "GET unblock on a peer: 200"
assert_eq 'true|["raise","recut","hold"]' "$(printf '%s' "$R" | sed '$d' | js 'b.readOnly + "|" + JSON.stringify(b.items.find(i => i.id === "alarm:escalation-cap#12").options.map(o => o.key))')" "GET unblock on a peer: read-only, its decision alarms as a guide"
# J0.6: the snapshot's other open alarm (stale-pr, a code with no catalog entry) is an item too.
assert_eq '["alarm:stale-pr#12","alarm:escalation-cap#12"]' "$(printf '%s' "$R" | sed '$d' | js 'b.items.map(i => i.id)')" "GET unblock on a peer: every queued alarm of the snapshot is an item"
assert_contains "$(printf '%s' "$R" | sed '$d' | js 'b.reason')" "peer" "GET unblock on a peer: the reason names the peer"
assert_eq 'null' "$(printf '%s' "$R" | sed '$d' | js 'b.lock')" "GET unblock on a peer: no lock (it is on the peer's machine)"
for p in preview apply; do
  R=$(post "/api/fleets/drop-lab/unblock/$p" '{"item":"alarm:escalation-cap#12","option":"hold"}')
  assert_eq 403 "$(printf '%s' "$R" | tail -n 1)" "POST $p on a peer: 403"
done
assert_empty "$(writes)" "the peer's refused routes wrote nothing"

# --- M. a hold is saved without the cycle lock (#628) --------------------------------------------------
# A hold's plan is one record step and reads no state it then writes, so a cycle
# that holds the lock does not delay it. Every other option keeps the lock.
fixture m || exit 1
lock_now() { printf '{"pid":%s,"host":"%s","bootId":"%s","startedAt":"%s"}' "$$" "$(hostname)" "$BOOT_ID" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$FX/state/cycle.lock"; }
sum_state() { sha256sum "$FX/state/state.json" | cut -d' ' -f1; }
events() { cat "$FX/state/events.jsonl" 2>/dev/null; }
node -e "const fs=require('fs'),f='$FX/state/state.json';const s=JSON.parse(fs.readFileSync(f,'utf8'));s.sessions['4'].target='acme/api';s.sessions['4'].refused=[{tool:'Bash',command:'docker compose up',rule:'Bash(docker compose *)'}];s.latched={at:'2027-01-01T08:00:00.000Z',streak:3,reason:'no movement'};fs.writeFileSync(f,JSON.stringify(s));"
rm -f "$FX/state/events.jsonl"
STATE_SUM=$(sum_state)
lock_now
: > "$FX/gh/writes.log"
OUT=$(fleet unblock apply --item held:6 --option hold --apply 2>"$TMP/m.err"); RC=$?
assert_eq 0 "$RC" "hold under a held lock: exit 0"
assert_eq "comment acme/host 1" "$(writes)" "hold under a held lock: the comment is written"
assert_eq 'acknowledged,applied' "$(events | node -e "console.log(require('fs').readFileSync(0,'utf8').split('\n').filter(l => l).map(l => JSON.parse(l).type).join(','))")" "hold under a held lock: both journal lines"
assert_eq "$STATE_SUM" "$(sum_state)" "hold under a held lock: state.json is byte-identical"
assert_file "$FX/state/cycle.lock" "hold under a held lock: the holder's lock file is left alone"
: > "$FX/gh/writes.log"
OUT=$(fleet unblock apply --item latched --option stay --apply 2>/dev/null); RC=$?
assert_eq 0 "$RC" "stay latched under a held lock: exit 0"
assert_eq "comment acme/host 1" "$(writes)" "stay latched under a held lock: the comment is written"
assert_eq "$STATE_SUM" "$(sum_state)" "stay latched under a held lock: state.json is byte-identical"
# Every other option keeps the lock: 79 and nothing written.
: > "$FX/gh/writes.log"
EVENTS_BEFORE=$(events | wc -l)
for spec in "latched resume" "ask:N3.4-a b" "refused:N3.4 deny" "held:6 ready"; do
  set -- $spec
  OUT=$(fleet unblock apply --item "$1" --option "$2" --note "n" --apply 2>/dev/null); RC=$?
  assert_eq 79 "$RC" "lock held, $1 option $2: 79"
done
assert_empty "$(writes)" "lock held, no hold: nothing written"
assert_eq "$EVENTS_BEFORE" "$(events | wc -l)" "lock held, no hold: no journal line"
assert_eq "$STATE_SUM" "$(sum_state)" "lock held, no hold: state.json unchanged"
rm -f "$FX/state/cycle.lock"
# Two holds at once leave four whole lines.
rm -f "$FX/state/events.jsonl"
lock_now
fleet unblock apply --item held:6 --option hold --apply > /dev/null 2>&1 &
P1=$!
fleet unblock apply --item latched --option stay --apply > /dev/null 2>&1 &
P2=$!
wait "$P1"; R1=$?; wait "$P2"; R2=$?
assert_eq '0 0' "$R1 $R2" "two holds at once: both exit 0"
assert_eq '4|4' "$(events | wc -l | tr -d ' ')|$(events | node -e "console.log(require('fs').readFileSync(0,'utf8').split('\n').filter(l => l).filter(l => { try { JSON.parse(l); return true; } catch { return false; } }).length)")" "two holds at once: four whole lines in events.jsonl"
rm -f "$FX/state/cycle.lock"

# --- applyPlan and the policy record (F0.7) ----------------------------------------------------
# applyPlan works on the state object passed in: a resume step clears its latch
# and touches no file; a failed step stops the plan and names what did not run.
UB="require('$FLEET_DIR/src/unblock.js')"
assert_eq 'null|policy recommended|true' "$(node -e "
  const u = $UB; const fs = require('fs');
  const state = { sessions: {}, latched: { at: 'x', reason: 'r' }, streak: 3 };
  const it = u.latchItem(state.latched);
  const tracker = { login: () => ({ ok: true, login: 'me' }), comment: () => ({ ok: true, url: 'u' }) };
  const p = u.plan({ repo: 'acme/host', epic: 1 }, it, 'resume', u.POLICY_DECIDER, { tracker, by: u.POLICY_DECIDER });
  const out = u.applyPlan({}, it, p, { state, tracker });
  console.log([JSON.stringify(state.latched), state.resumes[0].reason, out.ok].join('|'));")" "applyPlan: resume clears the latch on the state passed in"
assert_eq 'false|record|resume' "$(node -e "
  const u = $UB;
  const state = { sessions: {}, latched: { at: 'x', reason: 'r' } };
  const it = u.latchItem(state.latched);
  const tracker = { login: () => ({ ok: true, login: 'me' }), comment: () => ({ ok: false, error: 'HTTP 502' }) };
  const p = u.plan({ repo: 'acme/host', epic: 1 }, it, 'resume', 'n', { tracker });
  const out = u.applyPlan({}, it, p, { state, tracker });
  console.log([out.ok, out.failed.step, out.notRun.join(',')].join('|'));")" "applyPlan: a failed record stops the plan before resume"
assert_eq "latched decided (policy recommended, 2026-12-23): Resume." "$(node -e "
  const u = $UB;
  const tracker = { login: () => ({ ok: true, login: 'me' }) };
  const p = u.plan({ repo: 'acme/host', epic: 1 }, u.latchItem({ at: 'x' }), 'resume', u.POLICY_DECIDER, { tracker, by: u.POLICY_DECIDER, now: () => Date.parse('2026-12-23T10:00:00Z') });
  console.log(p.steps[0].body);")" "plan by the policy: the record line"
assert_eq '[["P1.1-a",[{"option":"b.","at":null}]],["P1.2-a",[{"option":"a. note","at":null}]]]' "$(node -e "
  const u = $UB;
  console.log(JSON.stringify([...u.decisions([{ body: 'P1.1-a decided (policy recommended, 2026-12-23): b.' }, { body: 'P1.2-a decided (coordinator me, 2026-12-23): a. note' }])]));")" "decisions reads a policy record and a coordinator record"

finish
