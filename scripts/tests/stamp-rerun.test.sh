#!/usr/bin/env bash
# Fixture test for scripts/stamp-rerun.js: given the Stamp check workflow's runs
# and a PR head sha, pick the newest pull_request run on that sha and say whether
# to re-run it, wait for it, or that there is none.
set -uo pipefail
cd "$(dirname "$0")"
. ../../plugins/fleet/tests/lib.sh

PICK="$(cd .. && pwd -P)/stamp-rerun.js"
assert_file "$PICK" "scripts/stamp-rerun.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

HEAD_SHA=1111111111111111111111111111111111111111
OTHER_SHA=2222222222222222222222222222222222222222

# run_pick <runs-json> — run the selector on the runs and HEAD_SHA.
run_pick() {
  printf '%s' "$1" > "$TMP/runs.json"
  OUT=$(node "$PICK" "$TMP/runs.json" "$HEAD_SHA" 2>&1); RC=$?
}

# run <id> <event> <sha> <status> <createdAt>
run() {
  printf '{"databaseId":%s,"event":"%s","headSha":"%s","status":"%s","conclusion":"%s","createdAt":"%s"}' \
    "$1" "$2" "$3" "$4" "$([ "$4" = completed ] && echo failure)" "$5"
}

run_pick "[$(run 10 pull_request $HEAD_SHA completed 2026-11-01T10:00:00Z),$(run 30 pull_request $HEAD_SHA completed 2026-11-01T12:00:00Z),$(run 20 pull_request $HEAD_SHA completed 2026-11-01T11:00:00Z)]"
assert_eq "0" "$RC" "several matching runs: exits 0"
assert_eq "rerun 30" "$OUT" "several matching runs: the newest is picked"

run_pick "[$(run 10 pull_request $HEAD_SHA completed 2026-11-01T10:00:00Z),$(run 40 pull_request $OTHER_SHA completed 2026-11-01T13:00:00Z)]"
assert_eq "rerun 10" "$OUT" "a newer run for another sha is ignored"

run_pick "[$(run 10 pull_request $HEAD_SHA completed 2026-11-01T10:00:00Z),$(run 50 issue_comment $HEAD_SHA completed 2026-11-01T14:00:00Z)]"
assert_eq "rerun 10" "$OUT" "a newer issue_comment run is ignored"

run_pick "[$(run 60 pull_request $HEAD_SHA in_progress 2026-11-01T10:00:00Z)]"
assert_eq "0" "$RC" "in progress: exits 0"
assert_eq "wait 60" "$OUT" "in progress: wait"

run_pick "[$(run 70 pull_request $HEAD_SHA queued 2026-11-01T10:00:00Z)]"
assert_eq "wait 70" "$OUT" "queued: wait"

run_pick "[$(run 40 pull_request $OTHER_SHA completed 2026-11-01T13:00:00Z),$(run 50 issue_comment $HEAD_SHA completed 2026-11-01T14:00:00Z)]"
assert_eq "0" "$RC" "no match: exits 0"
assert_eq "none" "$OUT" "no match: none"

run_pick "[]"
assert_eq "none" "$OUT" "no runs at all: none"

run_pick "[{not json"
assert_eq "1" "$RC" "malformed JSON exits 1"
assert_eq "1" "$(printf '%s\n' "$OUT" | wc -l | tr -d ' ')" "malformed JSON: one line"
assert_contains "$OUT" "stamp-rerun:" "malformed JSON: the line names the script"

run_pick '{"databaseId":1}'
assert_eq "1" "$RC" "input that is not an array exits 1"

run_pick "[$(run 10 pull_request $HEAD_SHA completed 2026-11-01T10:00:00Z)]"
OUT=$(node "$PICK" "$TMP/runs.json" 2>&1); RC=$?
assert_eq "1" "$RC" "a missing head sha exits 1"

OUT=$(node "$PICK" "$TMP/missing.json" "$HEAD_SHA" 2>&1); RC=$?
assert_eq "1" "$RC" "an unreadable runs file exits 1"

# --- the workflow: the stamp check re-runs when the other checks complete -----
# A green CI run at the head is the evidence (Q0.6), so the PR's stamp check
# must run again once the workflows it judges finish, with no comment posted.
WF="$(cd ../.. && pwd -P)/.github/workflows"
YML="$WF/stamp-check.yml"
assert_file "$YML" "the stamp-check workflow exists"
Y=$(cat "$YML")
# The names the trigger lists are the workflows' own names.
STD=$(sed -n 's/^name: *//p' "$WF/standards-checks.yml")
CI=$(sed -n 's/^name: *//p' "$WF/ci.yml")
assert_eq "Standards checks" "$STD" "the standards workflow is named Standards checks"
assert_eq "CI" "$CI" "the commit-checks workflow is named CI"
ON=$(sed -n '/^on:/,/^[a-z]/p' "$YML")
assert_contains "$ON" "workflow_run:" "the workflow triggers on workflow_run"
assert_contains "$ON" "workflows: [$STD, $CI]" "it names the standards and CI workflows"
assert_contains "$ON" "types: [completed]" "it fires when they complete"
assert_contains "$ON" "issue_comment:" "it still triggers on a comment"
RERUN=$(sed -n '/^  rerun:/,/^  [a-z]/p' "$YML")
assert_contains "$RERUN" "github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request'" "the re-run job runs for a pull_request workflow_run"
assert_contains "$RERUN" "github.event.workflow_run.conclusion == 'success'" "only when that workflow succeeded"
assert_contains "$RERUN" "github.event.workflow_run.head_sha" "it re-runs the stamp check on that run's head"
assert_contains "$RERUN" "node scripts/stamp-rerun.js" "through stamp-rerun.js"
assert_contains "$RERUN" "gh run rerun" "and re-runs the pick"
STAMP=$(sed -n '/^  stamp:/,/^  [a-z]/p' "$YML")
assert_contains "$STAMP" "statusCheckRollup" "the stamp job reads the checks at the head"
assert_contains "$STAMP" "if: github.event_name == 'pull_request'" "the stamp job still runs only on the PR itself"

finish
