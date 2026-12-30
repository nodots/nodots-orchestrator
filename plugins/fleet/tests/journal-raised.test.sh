#!/usr/bin/env bash
# Fixture test for the cycle's raised and cleared events (J0.7, #552):
# `fleet cycle --apply` and `fleet launch <n> --apply` against a real git
# remote and the gh stub, read back from <stateDir>/events.jsonl and
# state.openExceptions.
#
# What is proved:
#   A. a queued alarm is raised once, stays open without a second event, and
#      is cleared by the first full cycle without it; with an issue the key is
#      alarm:<code>#<issue>, without one alarm:<code>;
#   B. a parked session is parked:<issue>, raised and cleared the same way;
#   C. the latch has the one key `latched` (never alarm:latched): raised by the
#      early return, cleared by the full cycle after `fleet resume`;
#   D. `fleet launch <n> --apply` between two full cycles adds what it raises
#      and clears nothing;
#   E. an early return (sync-failed) raises once across two cycles;
#   F. wip-cap, no-movement, locked and notice-failed are never in the open
#      set; a dry run leaves events.jsonl and the map as they were; with
#      events.jsonl a directory the cycle exits as it would have, and its
#      record carries journalError.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET_DIR="$(cd .. && pwd -P)"
FLEET="$FLEET_DIR/bin/fleet.js"
SRC="$FLEET_DIR/src"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# --- a real remote and clone, as cycle.test.sh --------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main
fixture_standards "$TMP/clone" && git -C "$TMP/clone" push -q origin main

# --- stubs -------------------------------------------------------------------
# gh is the shared stub behind a wrapper: while $TMP/fail-pulls exists, the PR
# read (tracker.js pullsByHead, a GraphQL query) fails as a 502 would.
STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh" "$TMP/claude-log"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
cat > "$STUB/gh" <<EOF
#!/usr/bin/env bash
if [ -e "$TMP/fail-pulls" ]; then
  case "\$*" in *'pullRequests(headRefName'*) echo 'HTTP 502: Bad Gateway (fixture)' >&2; exit 1 ;; esac
fi
exec node "$STUB/gh.js" "\$@"
EOF
chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET="acme/api"
export GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
# No workspace is trusted, so no cycle here launches a worker: a launchable
# package raises launch-trust for its issue.
export CLAUDE_CONFIG_FILE="$TMP/claude.json"
printf '{"projects":{}}\n' > "$TMP/claude.json"

scope_body() { # branch
  printf '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n### SCOPE.json\n```json\n{"feature":"f","branch":"%s","allowedPaths":["src/**"],"forbiddenPaths":["contracts/**"],"dependsOn":[],"execution":{"model":"default","pattern":"solo"}}\n```\n' "$1"
}
BODY10=$(scope_body feat/t1-1-first)
BODY11=$(scope_body feat/t1-2-second)
# issues <state of #10: OPEN|CLOSED|none> [<state of #11>]: the tracker's issues.
issues() {
  node - "$TMP/gh" "$1" "${2:-none}" "$BODY10" "$BODY11" <<'JS'
const fs = require('fs'); const [dir, s10, s11, b10, b11] = process.argv.slice(2);
const list = [{ number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic'] }];
if (s10 !== 'none') list.push({ number: 10, title: 'T1.1 First thing', body: b10, state: s10, labels: ['agent-ready', 'cell:queued', 'worker:a'] });
if (s11 !== 'none') list.push({ number: 11, title: 'T1.2 Second thing', body: b11, state: s11, labels: ['agent-ready', 'cell:queued', 'worker:a'] });
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify(list, null, 2));
JS
}
printf '[]' > "$TMP/gh/prs.json"; printf '{}' > "$TMP/gh/labels.json"; printf '{}' > "$TMP/gh/comments.json"; : > "$TMP/gh/writes.log"
issues none

# config <file> <stateDir>
config() {
  cat > "$1" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$2",
  "pluginRoot": "$PLUGIN", "maxEscalations": 1, "noMovementLimit": 1000, "sessionTimeoutMinutes": 5,
  "models": { "cheapest": "haiku", "default": null, "strongest": "opus" }
}
JSON
}
CFG="$TMP/fleet.config.json"; ST="$TMP/state"
config "$CFG" "$ST"

fleet() { node "$FLEET" "$@" --config "$CFG"; }
# cycle: one applied cycle; OUT is its report, EXIT its exit code.
cycle() { OUT=$(fleet cycle --apply --json 2>"$TMP/cycle.err"); EXIT=$?; }
out() { printf '%s' "$OUT" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(eval(process.argv[1]))' "$1"; }
# events [stateDir]: the journal as "type key" lines joined by commas, oldest first.
events() {
  node -e '
    const j = require(process.argv[1] + "/journal");
    const r = j.read(process.argv[2]);
    console.log(r.events.map(e => `${e.type} ${e.key}`).join(",") + (r.skipped ? ` skipped=${r.skipped}` : ""));
  ' "$SRC" "${1:-$ST}"
}
count() { node -e 'console.log(require(process.argv[1] + "/journal").read(process.argv[2]).events.length)' "$SRC" "${1:-$ST}"; }
# ev <n> <js expr over e>: a field of the n-th event (1-based).
ev() { node -e 'const e = require(process.argv[1] + "/journal").read(process.argv[2]).events[Number(process.argv[3]) - 1]; console.log(eval(process.argv[4]))' "$SRC" "$ST" "$1" "$2"; }
# open [stateDir]: the keys of state.openExceptions, sorted, joined by commas.
open() { node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1] + "/state.json", "utf8")); console.log(Object.keys(s.openExceptions || {}).sort().join(","))' "${1:-$ST}"; }
# state <js expr over s>: a field of the state file.
state() { node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1] + "/state.json", "utf8")); console.log(eval(process.argv[2]))' "$ST" "$1"; }
# edit_state <js statements over s>: rewrite the state file.
edit_state() { node -e 'const fs = require("fs"); const f = process.argv[1] + "/state.json"; const s = JSON.parse(fs.readFileSync(f, "utf8")); eval(process.argv[2]); fs.writeFileSync(f, JSON.stringify(s, null, 2));' "$ST" "$1"; }

# --- A. a queued alarm: raised once, kept, cleared ----------------------------
cycle
assert_eq 0 "$(count)" "A: a full cycle with no exception appends nothing"
assert_eq "" "$(open)" "A: and the map is empty"

issues OPEN
cycle
assert_contains "$OUT" '"code": "launch-trust"' "A: the cycle raises launch-trust for #10"
assert_eq "raised alarm:launch-trust#10" "$(events)" "A: the cycle appends one raised, keyed alarm:<code>#<issue>"
assert_eq "alarm:launch-trust#10" "$(open)" "A: the map holds the key"
assert_eq "10 T1.1 $(out r.cycleId)" "$(ev 1 '`${e.issue} ${e.package} ${e.cycleId}`')" "A: the event carries issue, package and cycleId"
assert_eq "$(out 'r.alarms.find(a => a.code === "launch-trust").detail')" "$(ev 1 e.detail)" "A: the event carries the alarm's detail"
assert_eq "$(ev 1 e.at)" "$(state 's.openExceptions["alarm:launch-trust#10"]')" "A: the map's value is when the key was first seen"
FIRST_SEEN=$(ev 1 e.at)

cycle
assert_eq "raised alarm:launch-trust#10" "$(events)" "A: a second cycle with the same alarm appends nothing"
assert_eq "$FIRST_SEEN" "$(state 's.openExceptions["alarm:launch-trust#10"]')" "A: and the first-seen time is kept"

# An alarm with no issue, beside the first.
touch "$TMP/fail-pulls"
cycle
assert_eq "raised alarm:launch-trust#10,raised alarm:pulls-failed" "$(events)" "A: an alarm with no issue is keyed alarm:<code>"
assert_eq "undefined undefined" "$(ev 2 '`${e.issue} ${e.package}`')" "A: and its event has no issue and no package"
assert_eq "alarm:launch-trust#10,alarm:pulls-failed" "$(open)" "A: the map holds both keys"
rm -f "$TMP/fail-pulls"

issues CLOSED
cycle
assert_not_contains "$OUT" '"code": "launch-trust"' "A: the next cycle has neither alarm"
assert_eq "cleared alarm:launch-trust#10,cleared alarm:pulls-failed" "$(events | cut -d, -f3-)" "A: a full cycle without them appends cleared for each"
assert_eq "10 T1.1 $(out r.cycleId)" "$(ev 3 '`${e.issue} ${e.package} ${e.cycleId}`')" "A: cleared carries issue, package and cycleId"
assert_eq "" "$(open)" "A: the map is empty again"
cycle
assert_eq 4 "$(count)" "A: a cleared key is not cleared twice"
issues none

# --- B. a parked session ------------------------------------------------------
N=$(count)
mkdir -p "$TMP/wt-13"
printf '# BLOCKER: T1.4 - a decision\n\n**Bucket:** blocked on a decision\n**Kind:** human-decision\n' > "$TMP/wt-13/BLOCKER.md"
edit_state "s.sessions['13'] = { issue: 13, id: 'T1.4', status: 'parked', outcome: 'parked', worker: 'a', attempt: 1, tier: 'default', branch: 'feat/t1-4-blocker', worktree: '$TMP/wt-13' };"
cycle
assert_eq "raised parked:13" "$(events | cut -d, -f$((N + 1))-)" "B: a parked session appends raised parked:<issue>"
assert_eq "13 T1.4" "$(ev $((N + 1)) '`${e.issue} ${e.package}`')" "B: the event carries issue and package"
assert_eq "parked:13" "$(open)" "B: the map holds parked:13"
cycle
assert_eq $((N + 1)) "$(count)" "B: a second cycle with the session parked appends nothing"
rm -f "$TMP/wt-13/BLOCKER.md"
cycle
assert_eq "closed" "$(state 's.sessions["13"].status')" "B: with BLOCKER.md gone the session is no longer parked"
assert_eq "cleared parked:13" "$(events | cut -d, -f$((N + 2))-)" "B: the cycle appends cleared parked:<issue>"
assert_eq "13" "$(ev $((N + 2)) e.issue)" "B: cleared carries the issue"
assert_eq "" "$(open)" "B: the map is empty again"
edit_state "delete s.sessions['13'];"

# --- C. the latch -------------------------------------------------------------
N=$(count)
edit_state "s.latched = { at: '2026-12-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' };"
cycle
assert_eq 78 "$EXIT" "C: a latched fleet refuses the cycle (exit 78)"
assert_eq "raised latched" "$(events | cut -d, -f$((N + 1))-)" "C: the latch appends raised with the one key latched"
assert_eq "undefined 3 consecutive cycles without movement" "$(ev $((N + 1)) '`${e.issue} ${e.detail}`')" "C: the event has no issue and carries the latch's reason"
assert_eq "latched" "$(open)" "C: the map holds latched, and no alarm:latched"
cycle
assert_eq $((N + 1)) "$(count)" "C: a second latched cycle appends nothing"
fleet resume --reason "fixture" >/dev/null 2>&1
cycle
assert_eq 0 "$EXIT" "C: after resume the cycle runs"
assert_eq "cleared latched" "$(events | cut -d, -f$((N + 2))-)" "C: the full cycle after the resume appends cleared latched"
assert_eq "" "$(open)" "C: the map is empty again"

# --- D. fleet launch between two full cycles clears nothing --------------------
N=$(count)
issues OPEN
cycle
assert_eq "raised alarm:launch-trust#10" "$(events | cut -d, -f$((N + 1))-)" "D: the full cycle raises launch-trust for #10"
# #10 is closed and #11 opened: the launch cycle for #11 sees no alarm for #10.
issues CLOSED OPEN
LOUT=$(fleet launch 11 --apply 2>/dev/null); LEXIT=$?
assert_eq 70 "$LEXIT" "D: the launch of #11 is refused (untrusted workspace)"
assert_contains "$LOUT" '"code": "launch-trust"' "D: the launch reports launch-trust for #11"
assert_eq "raised alarm:launch-trust#11" "$(events | cut -d, -f$((N + 2))-)" "D: the launch cycle appends raised for the alarm it raised, and no cleared"
assert_eq "alarm:launch-trust#10,alarm:launch-trust#11" "$(open)" "D: the launch cycle keeps the key it did not evaluate"
assert_eq "true" "$(ls "$ST/cycles" | wc -l | tr -d ' ' | node -e 'console.log(Number(require("fs").readFileSync(0, "utf8")) > 0)')" "D: (the full cycles wrote their records)"
cycle
assert_eq "cleared alarm:launch-trust#10" "$(events | cut -d, -f$((N + 3))-)" "D: the next full cycle clears the key that no longer holds, and only it"
assert_eq "alarm:launch-trust#11" "$(open)" "D: the map keeps the alarm that still holds"
issues none
cycle
assert_eq "" "$(open)" "D: with no package left the map is empty"

# --- E. an early return raises once -------------------------------------------
N=$(count)
issues OPEN OPEN
OUT=$(SYNC_CELLS_PAGE_LIMIT=1 fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 75 "$EXIT" "E: a sync that fills its page exits 75"
assert_contains "$OUT" '"code": "sync-failed"' "E: the cycle returns early with sync-failed"
assert_eq "raised alarm:sync-failed" "$(events | cut -d, -f$((N + 1))-)" "E: the early return appends raised"
assert_eq "$(out r.cycleId)" "$(ev $((N + 1)) e.cycleId)" "E: the event names the cycle, which wrote no record"
assert_eq "alarm:sync-failed" "$(open)" "E: the early return saves the map"
OUT=$(SYNC_CELLS_PAGE_LIMIT=1 fleet cycle --apply --json 2>/dev/null); EXIT=$?
assert_eq 75 "$EXIT" "E: the second cycle fails the same way"
assert_eq $((N + 1)) "$(count)" "E: sync-failed is raised once across two cycles"
issues none
cycle
assert_eq "cleared alarm:sync-failed" "$(events | cut -d, -f$((N + 2))-)" "E: the next full cycle clears it"

# --- F. negatives --------------------------------------------------------------
KEYS=$(node -e '
  const { exceptionsOf } = require(process.argv[1] + "/cycle");
  const report = { alarms: [
    { code: "wip-cap", detail: "x", issue: 5 }, { code: "no-movement", detail: "x" }, { code: "locked", detail: "x" },
    { code: "notice-failed", detail: "x", issue: 5 }, { code: "latched", detail: "x" },
    { code: "pulls-failed", detail: "a" }, { code: "pulls-failed", detail: "b" },
    { code: "blocker-overdue", detail: "d", issue: 13 }, { code: "blocker-overdue", detail: "e", issue: 14 },
    { code: "a-code-with-no-entry", detail: "n", issue: 0 },
  ] };
  const state = { sessions: { 13: { issue: 13, id: "T1.4", status: "parked" }, 14: { issue: 14, id: "T1.5", status: "closed" } }, latched: { at: "t", streak: 3, reason: "r" } };
  console.log([...exceptionsOf(report, state)].map(([k, v]) => `${k}|${v.issue === undefined ? "" : v.issue}|${v.package || ""}|${v.detail}`).join(","));
' "$SRC")
assert_eq "alarm:pulls-failed|||a,alarm:blocker-overdue#13|13|T1.4|d,alarm:blocker-overdue#14|14|T1.5|e,alarm:a-code-with-no-entry#0|0||n,parked:13|13|T1.4|T1.4 is parked,latched|||r" "$KEYS" \
  "F: exceptionsOf: wip-cap, no-movement, locked and notice-failed give no key; the latch is latched; one key per code and issue"
NOLATCH=$(node -e '
  const { exceptionsOf } = require(process.argv[1] + "/cycle");
  console.log([...exceptionsOf({ alarms: [{ code: "latched", detail: "x" }] }, { sessions: {}, latched: null }).keys()].join(","));
' "$SRC")
assert_eq "" "$NOLATCH" "F: a latched alarm with no latch in the state gives no key"

# A dry run that would raise an alarm writes nothing. (The PR read is made
# only with a package branch to read, so #10 is open.)
issues OPEN
touch "$TMP/fail-pulls"
cp "$ST/events.jsonl" "$TMP/events.before"; MAP_BEFORE=$(state 'JSON.stringify(s.openExceptions)')
OUT=$(fleet cycle --json 2>/dev/null)
assert_contains "$OUT" '"code": "pulls-failed"' "F: the dry run reports pulls-failed"
cmp -s "$ST/events.jsonl" "$TMP/events.before" && _pass "F: a dry run leaves events.jsonl unchanged" || _fail "F: a dry run leaves events.jsonl unchanged"
assert_eq "$MAP_BEFORE" "$(state 'JSON.stringify(s.openExceptions)')" "F: a dry run leaves the map unchanged"
assert_not_contains "$OUT" '"journalError"' "F: a dry run has no journalError"
# A dry run in a state directory with no journal makes none.
config "$TMP/dry.config.json" "$TMP/state-dry"
node "$FLEET" cycle --json --config "$TMP/dry.config.json" >/dev/null 2>&1
[ -e "$TMP/state-dry/events.jsonl" ] && _fail "F: a dry run makes no events.jsonl" || _pass "F: a dry run makes no events.jsonl"

# events.jsonl is a directory: the cycle exits as it would have, with journalError.
config "$TMP/ok.config.json" "$TMP/state-ok"
OUT_OK=$(node "$FLEET" cycle --apply --json --config "$TMP/ok.config.json" 2>/dev/null); EXIT_OK=$?
assert_eq "raised alarm:pulls-failed,raised alarm:launch-trust#10" "$(events "$TMP/state-ok")" "F: (the control cycle journals its two alarms)"
config "$TMP/bad.config.json" "$TMP/state-bad"
mkdir -p "$TMP/state-bad/events.jsonl"
OUT=$(node "$FLEET" cycle --apply --json --config "$TMP/bad.config.json" 2>/dev/null); EXIT=$?
assert_eq "$EXIT_OK" "$EXIT" "F: with events.jsonl a directory the cycle exits as it would have"
assert_eq "$(printf '%s' "$OUT_OK" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(r.outcome + " " + r.alarms.map(a => a.code).join(","))')" "$(out 'r.outcome + " " + r.alarms.map(a => a.code).join(",")')" "F: and has the same outcome and alarms"
assert_contains "$(out r.journalError)" "EISDIR" "F: the report carries journalError with the message"
RECORD=$(ls "$TMP/state-bad/cycles/"*.json | head -1)
assert_contains "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).journalError)' "$RECORD")" "EISDIR" "F: the cycle record carries journalError"
assert_eq "" "$(open "$TMP/state-bad")" "F: a key whose raised was not written is not in the map"
assert_not_contains "$OUT_OK" '"journalError"' "F: a cycle whose journal write succeeds has no journalError"
# An early return with a journal that cannot be written exits as it would have.
: > "$TMP/gh/writes.log"
issues OPEN OPEN
OUT=$(SYNC_CELLS_PAGE_LIMIT=1 node "$FLEET" cycle --apply --json --config "$TMP/bad.config.json" 2>/dev/null); EXIT=$?
assert_eq 75 "$EXIT" "F: an early return with events.jsonl a directory exits as it would have"
assert_contains "$(out r.journalError)" "EISDIR" "F: and its report carries journalError"
rm -f "$TMP/fail-pulls"

finish
