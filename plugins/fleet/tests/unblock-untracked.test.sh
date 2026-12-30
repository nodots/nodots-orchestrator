#!/usr/bin/env bash
# `fleet unblock apply`: the unpark step when BLOCKER.md is not tracked (J0.3,
# #526), on the unblock fixture fleet (tests/fixtures/ui-unblock/setup.sh) with
# the gh stub and a bare git remote. The fixture's blocker is the real N3.4
# BLOCKER.md; untrack() puts it in the state the failure was seen in: written
# by the worker in the worktree, on no commit of the branch.
#
# What is proved:
#   A. untracked, no open PR: the dry run's unpark detail names the untracked
#      case; --apply exits 0, deletes the file, makes no commit and no push,
#      and the package is no longer an item.
#   B. untracked, an open PR: the rework step posts REWORK at the branch's
#      pushed head (origin's, not a local commit that was never pushed).
#   C. negative: the worktree on another branch fails the step, deletes nothing.
#   D. the pushed head cannot be read: the rework step fails with the reason.
#   E. absent: the plan says nothing is to be removed; the step changes nothing.
#   F. tracked: the dry run's unpark detail is as it was.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SETUP="$FLEET_DIR/tests/fixtures/ui-unblock/setup.sh"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT

unset FLEET_CONFIG FLEET_UI_FLEET_BIN
export FLEET_STUB_LOGIN=coordinator

BRANCH=feat/n3-4-queues-admin-names
CELL=".agentic/cells/$BRANCH/BLOCKER.md"

# fixture <name> -- a fresh fixture fleet in $TMP/<name>; sets FX, WT and the stub env.
fixture() {
  FX="$TMP/$1"
  bash "$SETUP" "$FX" > /dev/null || { _fail "setup.sh $1" "exited $?"; return 1; }
  WT="$FX/worktrees/api-n3-4"
  export GH_STUB_DIR="$FX/gh" GH_STUB_REMOTE="$FX/remote.git" GH_BIN="$FX/bin/gh"
}
# untrack -- BLOCKER.md stays in the worktree and leaves the branch, here and on origin.
untrack() {
  git -C "$WT" rm -q --cached -- "$CELL" \
    && git -C "$WT" commit -q -m "N3.4: work, blocker never committed" \
    && git -C "$WT" push -q origin "$BRANCH" \
    || { _fail "untrack" "git failed"; return 1; }
  git -C "$WT" ls-files --error-unmatch -- "$CELL" > /dev/null 2>&1 && { _fail "untrack" "$CELL is still tracked"; return 1; }
  [ -f "$WT/$CELL" ] || { _fail "untrack" "$CELL is gone"; return 1; }
}
no_pr() { printf '[]' > "$FX/gh/prs.json"; }
fleet() { node "$FLEET" "$@" --config "$FX/fleet.config.json"; }
# js <expression over b> -- parse stdin as JSON into b and print the expression.
js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }
writes() { cat "$FX/gh/writes.log"; }
comments() { node -e "const c = require('$FX/gh/comments.json')['$1'] || []; console.log(JSON.stringify(c.map(x => x.body)))"; }
local_head() { git -C "$WT" rev-parse HEAD; }
remote_head() { git --git-dir "$FX/remote.git" rev-parse "$BRANCH"; }
gone() { [ -e "$1" ] && _fail "$2" "$1 is still there" || _pass "$2"; }

# --- A. untracked, no open PR ---------------------------------------------------------------
fixture a || exit 1
untrack || exit 1
no_pr
OUT=$(fleet unblock apply --item ask:N3.4-a --option b 2>/dev/null); RC=$?
assert_eq 0 "$RC" "A: the dry run exits 0"
assert_eq '["record","unpark"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "A: the plan records and unparks (no PR, no rework)"
assert_eq "delete $WT/$CELL (untracked): no commit, no push" "$(printf '%s' "$OUT" | js 'b.plan[1].detail')" "A: the dry run's unpark detail names the untracked case"
assert_file "$WT/$CELL" "A: the dry run deletes nothing"
LOCAL=$(local_head); REMOTE=$(remote_head)
OUT=$(fleet unblock apply --item ask:N3.4-a --option b --apply 2>"$TMP/a.err"); RC=$?
assert_eq 0 "$RC" "A: apply --apply exits 0"
assert_eq '["record:true","unpark:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "A: every step ran"
assert_eq 'true|undefined' "$(printf '%s' "$OUT" | js 'b.ran[1].untracked + "|" + b.ran[1].sha')" "A: the unpark step answers untracked, with no commit sha"
gone "$WT/$CELL" "A: BLOCKER.md is deleted"
assert_eq "$LOCAL" "$(local_head)" "A: git log has no new commit"
assert_eq "$REMOTE" "$(remote_head)" "A: nothing was pushed"
assert_empty "$(git -C "$WT" status --porcelain)" "A: the worktree is clean (nothing staged, nothing left over)"
assert_eq "comment acme/host 1" "$(writes)" "A: one tracker write, the decision on the epic"
assert_eq '[]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.filter(i => i.issue === 4 || i.package === "N3.4").map(i => i.id)')" "A: list has no item for the package"

# --- B. untracked, an open PR: REWORK at the pushed head ---------------------------------------
fixture b || exit 1
untrack || exit 1
REMOTE=$(remote_head)
# A commit that was never pushed: the pushed head is origin's, not this one.
printf 'local\n' > "$WT/local.txt"
git -C "$WT" add local.txt && git -C "$WT" commit -q -m "N3.4: local, not pushed"
LOCAL=$(local_head)
assert_ne "$REMOTE" "$LOCAL" "B: the worktree is one commit ahead of origin"
OUT=$(fleet unblock apply --item ask:N3.4-a --option b 2>/dev/null)
assert_eq '["record","unpark","rework"]' "$(printf '%s' "$OUT" | js 'b.plan.map(s => s.step)')" "B: the plan records, unparks and posts REWORK"
OUT=$(fleet unblock apply --item ask:N3.4-a --option b --apply 2>"$TMP/b.err"); RC=$?
assert_eq 0 "$RC" "B: apply --apply exits 0"
assert_eq '["record:true","unpark:true","rework:true"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "B: every step ran"
gone "$WT/$CELL" "B: BLOCKER.md is deleted"
assert_eq "$LOCAL" "$(local_head)" "B: git log has no new commit"
assert_eq "$REMOTE" "$(remote_head)" "B: nothing was pushed"
assert_eq "[\"REWORK: coordinator @ $REMOTE\"]" "$(comments 'acme/api#40')" "B: REWORK names the pushed head on PR #40"
assert_eq "REWORK: coordinator @ $REMOTE" "$(printf '%s' "$OUT" | js 'b.ran[2].body')" "B: the report carries the REWORK line"
assert_eq '[]' "$(fleet unblock list --json 2>/dev/null | js 'b.items.filter(i => i.issue === 4 || i.package === "N3.4").map(i => i.id)')" "B: list has no item for the package"

# --- C. negative: the worktree on another branch -------------------------------------------------
fixture c || exit 1
untrack || exit 1
git -C "$WT" checkout -q -b scratch/other
OUT=$(fleet unblock apply --item ask:N3.4-a --option b --apply 2>"$TMP/c.err"); RC=$?
assert_eq 1 "$RC" "C: another branch: exit 1"
assert_eq '["record:true","unpark:false"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "C: record ran, unpark failed"
assert_eq "$WT is on scratch/other, not $BRANCH; nothing changed" "$(printf '%s' "$OUT" | js 'b.failed.error')" "C: the report says which branch, and that nothing changed"
assert_eq '["rework"]' "$(printf '%s' "$OUT" | js 'b.notRun')" "C: the rework step is not run"
assert_file "$WT/$CELL" "C: BLOCKER.md is not deleted"
assert_eq '[]' "$(comments 'acme/api#40')" "C: no REWORK is posted"

# --- D. the pushed head cannot be read ------------------------------------------------------------
fixture d || exit 1
untrack || exit 1
git -C "$WT" remote remove origin
OUT=$(fleet unblock apply --item ask:N3.4-a --option b --apply 2>"$TMP/d.err"); RC=$?
assert_eq 1 "$RC" "D: no origin to read: exit 1"
assert_eq '["record:true","unpark:true","rework:false"]' "$(printf '%s' "$OUT" | js 'b.ran.map(s => s.step + ":" + s.ok)')" "D: the rework step fails"
assert_contains "$(printf '%s' "$OUT" | js 'b.failed.error')" "no pushed head to name: git fetch origin $BRANCH" "D: the failure names what could not be read"
assert_eq '[]' "$(comments 'acme/api#40')" "D: no REWORK is posted"

# --- E. absent: nothing to remove ------------------------------------------------------------------
fixture e || exit 1
untrack || exit 1
no_pr
rm "$WT/$CELL"
LOCAL=$(local_head); REMOTE=$(remote_head)
assert_eq "nothing to remove: $WT/$CELL is absent|true|true|no untracked|no sha" "$(node -e "
  const u = require('$FLEET_DIR/src/unblock.js');
  const cfg = { repo: 'acme/host', epic: 1, bins: { git: 'git' } };
  const tracker = { login: () => ({ ok: true, login: 'coordinator' }), comment: () => ({ ok: true }) };
  const item = { id: 'ask:N3.4-a', source: 'blocker', decisionId: 'N3.4-a', issue: 4, package: 'N3.4', pr: null, blocker: { path: '$WT/$CELL' },
    options: [{ key: 'b', label: 'split', steps: [{ kind: 'record' }, { kind: 'unpark' }] }] };
  const p = u.plan(cfg, item, 'b', '', { tracker });
  const out = u.applyPlan(cfg, item, p, { state: { sessions: { 4: { worktree: '$WT', branch: '$BRANCH' } } }, tracker, configFile: null });
  console.log([p.steps[1].detail, out.ok, out.ran[1].absent, 'untracked' in out.ran[1] ? 'untracked' : 'no untracked', 'sha' in out.ran[1] ? 'sha' : 'no sha'].join('|'));")" "E: the plan says nothing is to be removed; the step answers absent"
assert_eq "$LOCAL|$REMOTE" "$(local_head)|$(remote_head)" "E: no commit, no push"
assert_empty "$(git -C "$WT" status --porcelain)" "E: the worktree is unchanged"

# --- F. tracked: the dry run's detail is as it was ---------------------------------------------------
fixture f || exit 1
OUT=$(fleet unblock apply --item ask:N3.4-a --option b 2>/dev/null)
assert_eq "git rm $WT/$CELL, commit it alone, plain push" "$(printf '%s' "$OUT" | js 'b.plan[1].detail')" "F: a tracked BLOCKER.md: the unpark detail is unchanged"

finish
