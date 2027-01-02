#!/usr/bin/env bash
# Last activity on each package row (G0.1, #510): GET /api/fleets/:id/packages
# on the ui fixture fleet, with the gh stub answering the activity query from
# fixtures/ui/gh-root/*/activity.json.
#   A. a label, a PR merge and a PR comment as the newest event; no events is null
#   B. one activity call per repo; 120 packages in one repo cost 3 calls
#   C. a failing activity call: the answer is 200, lastActivity null
#   D. the event texts (tracker.js activityOf)
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET="$(cd .. && pwd -P)"
FIX="$FLEET/tests/fixtures/ui"
BIN="$FLEET/bin/fleet-ui.js"

TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

js() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(typeof v === 'string' ? v : JSON.stringify(v));"; }

FX="$TMP/fx"
SETUP_OUT=$(bash "$FIX/setup.sh" "$FX" "$$" 2>&1); RC=$?
assert_eq "0" "$RC" "fixtures/ui/setup.sh sets the fixture up ($SETUP_OUT)"
CFG="$FX/fleet/fleet.config.json"
export GH_BIN="$FX/bin/gh" GH_STUB_ROOT="$FX/gh-root"
CALLS="$GH_STUB_ROOT/calls.log"
: > "$CALLS"

FLEET_UI_DIST="$TMP/no-dist" node "$BIN" --config "$CFG" --port 0 > "$TMP/ui.out" 2> "$TMP/ui.err" &
PIDS+=("$!")
for _ in $(seq 1 100); do grep -q '^http://' "$TMP/ui.out" 2>/dev/null && break; sleep 0.1; done
URL=$(grep '^http://' "$TMP/ui.out" | head -n 1)
if [ -z "$URL" ]; then _fail "fleet-ui starts on the fixture config" "$(cat "$TMP/ui.err")"; finish; fi
PORT=$(printf '%s' "$URL" | sed -E 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#')
TOKEN=${URL##*#token=}
BASE="http://127.0.0.1:$PORT"
get() { curl -s -H "Authorization: Bearer $TOKEN" "$BASE$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE$1"; }

# --- A. the row field ------------------------------------------------------------------------
PK=$(get "/api/fleets/fleet/packages")
row() { printf '%s' "$PK" | js "(p => $2)(b.packages.find(p => p.id === '$1'))"; }
assert_eq '{"kind":"label","text":"labeled cell:active","at":"2026-11-28T08:00:00Z"}' "$(row P1.2 'p.lastActivity')" "A: P1.2's newest event is a label"
assert_eq '{"kind":"pr","text":"PR #101 merged","at":"2026-11-21T12:00:00Z"}' "$(row P1.1 'p.lastActivity')" "A: P1.1's newest event is its PR's merge, newer than the issue's label, not displaced by the close at the same second"
assert_eq '{"kind":"comment","text":"comment by ci-bot","at":"2026-11-20T13:00:00Z"}' "$(row P1.3 'p.lastActivity')" "A: P1.3's newest event is a comment on its PR"
assert_eq '{"kind":"pr","text":"PR #202 converted to draft","at":"2026-11-27T11:00:00Z"}' "$(row P1.8 'p.lastActivity')" "A: P1.8's newest event is its PR going to draft"
assert_eq "null" "$(row P1.11 'p.lastActivity')" "A: P1.11 has no events: lastActivity null"
assert_eq "true" "$(printf '%s' "$PK" | js 'b.packages.every(p => p.state !== "OPEN" || (p.lastActivity && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(p.lastActivity.at)))')" "A: every open package of the fixture has a lastActivity, at in ISO 8601 UTC"

# --- B. batching -----------------------------------------------------------------------------
assert_eq "3" "$(grep -c 'timelineItems' "$CALLS")" "B: one activity call per repo (acme/host, acme/api, acme/web)"
assert_eq "3" "$(grep 'timelineItems' "$CALLS" | grep -c '"-F","n0=')" "B: the numbers are GraphQL variables (-F n<i>=), not query text"

# A repo asked for its issues alone, or its PRs alone (a target that is not the
# host repo): the query defines no fragment it does not use, which GitHub refuses.
ONE=$(GH_STUB_ROOT="$GH_STUB_ROOT" node -e "
const { Tracker } = require('$FLEET/src/tracker');
const t = new Tracker({ gh: process.env.GH_BIN });
for (const q of [{ pulls: [101] }, { issues: [1] }, { pulls: [101], issues: [1] }]) { const r = t.lastActivityMany('acme/api', q); console.log(r.ok ? 'ok' : r.error); }" 2>&1)
assert_eq "ok ok ok" "$(echo $ONE)" "B: PRs alone, issues alone and both are answered"

# 120 packages in acme/host, read through readLocal with the same wrapper.
BIG="$TMP/big"; bash "$FIX/setup.sh" "$BIG" "$$" > /dev/null 2>&1
node - "$BIG/gh-root/acme__host/issues.json" <<'JS'
const fs = require('fs');
const fence = '`'.repeat(3);
const issues = [{ number: 1, title: 'epic', state: 'OPEN', labels: ['epic'], body: 'the epic' }];
for (let n = 100; n < 220; n++) issues.push({ number: n, title: `B${n} pkg`, state: 'OPEN', labels: ['cell:queued'],
  body: `**Part of** #1 · **Phase 1 · x** · **Repo:** \`acme/api\`\n\n### SCOPE.json\n${fence}json\n{"branch": "feat/b${n}", "allowedPaths": ["x/**"]}\n${fence}\n` });
fs.writeFileSync(process.argv[2], JSON.stringify(issues));
JS
: > "$BIG/gh-root/calls.log"
N=$(GH_STUB_ROOT="$BIG/gh-root" GH_BIN="$BIG/bin/gh" node -e "
const { loadConfig } = require('$FLEET/src/config');
const d = require('$FLEET/src/ui/model').readLocal(loadConfig('$BIG/fleet/fleet.config.json'));
console.log(Object.keys(d.lastActivity).length);" 2>&1)
assert_eq "120" "$N" "B: readLocal reads 120 packages' activity"
assert_eq "3" "$(grep 'timelineItems' "$BIG/gh-root/calls.log" | grep -c '"owner=acme"' )" "B: 120 packages in one repo cost 3 activity calls"
assert_eq "50,50,20" "$(awk '/^activity/ {print $3}' "$BIG/gh-root/acme__host/reads.log" | awk -F, '{print NF}' | paste -sd, -)" "B: batches of 50"

# --- C. a failing activity call ---------------------------------------------------------------
printf '"fail"\n' > "$GH_STUB_ROOT/acme__web/activity.json"
assert_eq "200" "$(code "/api/fleets/fleet/packages?refresh=1")" "C: acme/web's activity call fails: the answer is 200"
PK=$(get "/api/fleets/fleet/packages")
assert_eq "null null" "$(row P1.3 'JSON.stringify(p.lastActivity)') $(row P1.8 'JSON.stringify(p.lastActivity)')" "C: the rows whose PR is in acme/web have lastActivity null, never their issue's older event"
assert_eq "PR #101 merged" "$(row P1.1 'p.lastActivity.text')" "C: a row of another repo keeps its lastActivity"
assert_eq "false" "$(printf '%s' "$PK" | js '"error" in b || "errors" in b')" "C: the failure adds no error to the answer"
for r in acme__host acme__api; do printf '"fail"\n' > "$GH_STUB_ROOT/$r/activity.json"; done
assert_eq "200" "$(code "/api/fleets/fleet/packages?refresh=1")" "C: every activity call fails: the answer is 200"
assert_eq "true" "$(get "/api/fleets/fleet/packages" | js 'b.packages.length === 12 && b.packages.every(p => p.lastActivity === null)')" "C: every activity call fails: every lastActivity is null"

# --- D. the texts --------------------------------------------------------------------------------
D=$(node -e "
const { activityOf } = require('$FLEET/src/tracker');
const f = (nodes, createdAt) => ({ createdAt, timelineItems: { nodes } });
const t = (n, pr = 12) => { const e = activityOf(f([n]), pr); return e && e.text; };
console.log([
  t({ __typename: 'PullRequestReview', createdAt: '2026-01-02T00:00:00Z', state: 'APPROVED' }),
  t({ __typename: 'PullRequestReview', createdAt: '2026-01-02T00:00:00Z', state: 'CHANGES_REQUESTED' }),
  t({ __typename: 'PullRequestCommit', commit: { committedDate: '2026-01-02T00:00:00Z' } }),
  t({ __typename: 'ReadyForReviewEvent', createdAt: '2026-01-02T00:00:00Z' }),
  t({ __typename: 'ReopenedEvent', createdAt: '2026-01-02T00:00:00Z' }),
  t({ __typename: 'ClosedEvent', createdAt: '2026-01-02T00:00:00Z' }),
  t({ __typename: 'UnlabeledEvent', createdAt: '2026-01-02T00:00:00Z', label: { name: 'cell:queued' } }, null),
  t({ __typename: 'AssignedEvent', createdAt: '2026-01-02T00:00:00Z' }),
  activityOf(f([], '2026-01-01T00:00:00Z'), 12).text,
  activityOf(f([{ __typename: 'IssueComment', createdAt: '2026-01-02T01:00:00+01:00', author: null }]), null).at,
].join('|'));
try { activityOf(f([{ __typename: 'MergedEvent' }]), 3); console.log('no throw'); } catch (e) { console.log('throws: ' + e.message.slice(0, 26)); }
" 2>&1)
assert_eq "PR #12 review: approved|PR #12 review: changes requested|PR #12 commit pushed|PR #12 ready for review|PR #12 reopened|PR #12 closed|unlabeled cell:queued||PR #12 opened|2026-01-02T00:00:00Z" "$(sed -n 1p <<<"$D")" "D: review, commit, ready, reopened, closed, unlabeled and opened texts; an uncounted type is no event; at is UTC"
assert_eq "throws: a MergedEvent with no time" "$(sed -n 2p <<<"$D")" "D: a counted event with no time is an error, not skipped"

finish
