#!/usr/bin/env bash
# The cycle keeps the epic body current (#465, epic #460 T-D1 to T-D7), through
# `fleet cycle --apply` against the gh stub:
#   A. first cycle: a package merged before the feature is checked; the
#      settings region is filled; no progress line without movement
#   B. a PR merges: one cycle checks its line and appends one progress line
#   C. the next cycle without movement makes no edit-body call
#   D. race: the body changes between the cycle's two reads; epic-body-raced,
#      no edit; the next cycle edits and still adds the pending line
#   E. failure: the edit fails; epic-edit-failed, exit code unchanged, the line
#      kept; a dry run edits nothing and leaves state.epicPending; after the
#      stub recovers the line is written once
#   F. latch, `fleet resume --reason X`, a cycle: the latch line once and
#      "resumed: X" once
#   G. only the epic is edited, and no byte outside the fleet-owned places
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
EPIC_MD="$HERE/fixtures/epic-sync/epic.md"
assert_file "$EPIC_MD" "the fixture epic body exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
printf '#!/usr/bin/env bash\nexec node "%s/gh.js" "$@"\n' "$STUB" > "$STUB/gh"; chmod +x "$STUB/gh"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" GH_BIN="$STUB/gh" CLAUDE_BIN=/usr/bin/false
unset CLAUDECODE

node - "$TMP/gh" "$EPIC_MD" <<'JS'
const fs = require('fs'); const [dir, epicMd] = process.argv.slice(2);
const pkg = branch => `**Part of** #1 · **Phase 1 · x** · **Repo:** \`acme/api\`\n\n- [ ] #9 · a package body line fleet never edits\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ feature: 'f', branch, allowedPaths: ['src/**'], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: fs.readFileSync(epicMd, 'utf8'), state: 'OPEN', labels: ['epic'] },
  { number: 9, title: 'T1.0 Merged before', body: pkg('feat/t1-0'), state: 'CLOSED', labels: ['cell:merged'] },
  { number: 10, title: 'T1.1 Merges between cycles', body: pkg('feat/t1-1'), state: 'OPEN', labels: ['cell:active'] },
  { number: 11, title: 'T1.2 Merges under a race', body: pkg('feat/t1-2'), state: 'OPEN', labels: ['cell:active'] },
  { number: 12, title: 'T1.3 Merges while the edit fails', body: pkg('feat/t1-3'), state: 'OPEN', labels: ['cell:active'] },
  { number: 13, title: 'T1.4 Never merges', body: pkg('feat/t1-4'), state: 'OPEN', labels: [] },
], null, 2));
const pr = (number, issue, branch, state) => ({ number, title: `[READY]: T1.${issue - 9} x`, body: `Closes #${issue}`, state, headRefName: branch, headRefOid: 'a'.repeat(40), isDraft: false, url: 'u', repo: 'acme/api' });
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([pr(100, 9, 'feat/t1-0', 'MERGED'), pr(101, 10, 'feat/t1-1', 'OPEN'), pr(102, 11, 'feat/t1-2', 'OPEN'), pr(103, 12, 'feat/t1-3', 'OPEN')], null, 2));
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1,
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 3, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "maxEscalations": 1, "noMovementLimit": 50, "sessionTimeoutMinutes": 5
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
cycle() { fleet cycle --apply --json > "$TMP/out.json" 2> "$TMP/err"; echo $? > "$TMP/exit"; }
body() { node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[1]; process.stdout.write(b===undefined?"":b)' "$TMP/gh/bodies.json" 2>/dev/null; }
edits() { grep -c '^edit-body ' "$TMP/gh/writes.log" || true; }
views() { node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[1]||0))' "$TMP/gh/views.json" 2>/dev/null || echo 0; }
out() { node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(String(eval(process.argv[2])))' "$TMP/out.json" "$1"; }
state() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(JSON.stringify(eval(process.argv[2])))' "$TMP/state/state.json" "$1"; }
progress() { body | awk '/^<!-- fleet:progress -->$/{on=1;next} /^<!-- \/fleet:progress -->$/{on=0} on'; }
merge_pr() { node -e 'const f=process.argv[1],fs=require("fs"),p=JSON.parse(fs.readFileSync(f,"utf8")); p.find(x=>x.number===Number(process.argv[2])).state="MERGED"; fs.writeFileSync(f,JSON.stringify(p))' "$TMP/gh/prs.json" "$1"; }
# The body with the fleet-owned places neutralized: every checklist box empty,
# each region's lines dropped. Equal before and after = no other byte changed.
outside() { node -e '
const lines = require("fs").readFileSync(0, "utf8").split("\n").map(l => l.replace(/^- \[x\] #/, "- [ ] #"));
const out = []; let skip = false;
for (const l of lines) { if (/^<!-- \/fleet:(progress|settings) -->$/.test(l)) skip = false; if (!skip) out.push(l); if (/^<!-- fleet:(progress|settings) -->$/.test(l)) skip = true; }
process.stdout.write(out.join("\n"));'; }
ORIG_OUTSIDE=$(outside < "$EPIC_MD")

# --- A. the first cycle with the feature ------------------------------------------
cycle
assert_eq 0 "$(cat "$TMP/exit")" "A: the cycle exits 0 $(tail -2 "$TMP/err")"
assert_eq 1 "$(edits)" "A: one edit-body"
assert_contains "$(body)" "- [x] #9 · T1.0 Merged before the feature" "A: a package merged before the first cycle with the feature is checked"
assert_contains "$(body)" "- [ ] #10 · T1.1" "A: an open package stays unchecked"
assert_contains "$(body)" "<!-- fleet:settings -->
- wipCap: 3
- noMovementLimit: 50
- workers: a (local)
- target acme/api: integrationBranch none, autoMerge false
- notify: none
<!-- /fleet:settings -->" "A: the settings region holds the config"
assert_empty "$(progress)" "A: no progress line without movement"
assert_eq "[]" "$(state 's.epicPending')" "A: nothing pending"
assert_eq '[{"type":"check","issue":9},{"type":"settings"}]' "$(out 'JSON.stringify(r.epic.changes)')" "A: r.epic.changes reaches the JSON report"
assert_contains "$(cat "$TMP"/state/cycles/*.json)" '"epic"' "A: r.epic reaches the cycle file"
assert_contains "$(cat "$TMP/gh/comments.json")" "epic: check #9" "A: the report comment lists the check"
assert_contains "$(cat "$TMP/gh/comments.json")" "epic: settings changed" "A: and the settings change"

# --- B. a PR merges: its line is checked and one progress line appended --------------
merge_pr 101
cycle
CB=$(out 'r.cycleId')
assert_eq movement "$(out 'r.outcome')" "B: the merge is movement"
assert_eq 2 "$(edits)" "B: one more edit-body"
assert_contains "$(body)" "- [x] #10 · T1.1" "B: the merged package's line is checked"
assert_eq 1 "$(progress | wc -l | tr -d ' ')" "B: one progress line"
assert_contains "$(progress)" " · $CB · fleet cycle $CB: MOVEMENT T1.1 merged:" "B: keyed by the cycle id, the text from report.summarize"
assert_contains "$(cat "$TMP/gh/comments.json")" "epic: progress +1" "B: the report comment lists the progress line"

# --- C. no movement: no edit -----------------------------------------------------------
cycle
assert_eq exhaustion "$(out 'r.outcome')" "C: no movement"
assert_eq 2 "$(edits)" "C: no edit-body call"
assert_eq "[]" "$(out 'JSON.stringify(r.epic.changes)')" "C: no change"

# --- D. race ---------------------------------------------------------------------------
merge_pr 102
HUMAN="$(body)
A person's line, written between the cycle's reads."
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({1:{after:Number(process.argv[2])+1, body:process.argv[3]}}))' "$TMP/gh/race.json" "$(views)" "$HUMAN"
V0=$(views)
cycle
CD=$(out 'r.cycleId')
assert_eq 2 "$(( $(views) - V0 ))" "D: the epic is read twice in the cycle"
assert_contains "$(out 'r.epic.notes.join(",")')" "epic-body-raced" "D: the cycle notes epic-body-raced"
assert_eq 2 "$(edits)" "D: and makes no edit"
assert_eq "$HUMAN" "$(body)" "D: the person's edit stands"
assert_contains "$(state 's.epicPending.map(p => p.key)')" "\"$CD\"" "D: the cycle's line is pending"
cycle
assert_eq 3 "$(edits)" "D: the next cycle edits"
assert_contains "$(body)" "A person's line, written between the cycle's reads." "D: the person's line is kept"
assert_contains "$(body)" "- [x] #11 · T1.2" "D: the raced package is checked"
assert_eq 1 "$(progress | grep -c " · $CD · ")" "D: the pending line is added once"
assert_eq "[]" "$(state 's.epicPending')" "D: and leaves state.epicPending"

# --- E. the edit fails ------------------------------------------------------------------
merge_pr 103
printf '{"edit-body": true}' > "$TMP/gh/fail.json"
cycle
CE=$(out 'r.cycleId')
assert_eq 0 "$(cat "$TMP/exit")" "E: the exit code is unchanged"
assert_contains "$(out 'r.alarms.map(a => a.code + ": " + a.detail).join("|")')" "epic-edit-failed: " "E: the alarm epic-edit-failed"
assert_contains "$(out 'r.alarms.find(a => a.code === "epic-edit-failed").detail')" "edit" "E: its detail names the edit"
assert_eq 3 "$(edits)" "E: nothing was written"
assert_contains "$(state 's.epicPending.map(p => p.key)')" "\"$CE\"" "E: the line is kept"
PENDING=$(state 's.epicPending')

# Dry run, while the line is pending: no edit, state.epicPending unchanged, the
# text report lists the would-be changes.
fleet cycle > "$TMP/dry.txt" 2>/dev/null
assert_eq 3 "$(edits)" "E: the dry run makes no edit-body call"
assert_eq "$PENDING" "$(state 's.epicPending')" "E: the dry run leaves state.epicPending unchanged"
assert_contains "$(cat "$TMP/dry.txt")" "epic: check #12" "E: the dry run's text report lists the would-be check"
assert_contains "$(cat "$TMP/dry.txt")" "epic: progress +1" "E: and the would-be progress line"

rm -f "$TMP/gh/fail.json"
cycle
assert_eq 4 "$(edits)" "E: after the stub recovers, the cycle edits"
assert_eq 1 "$(progress | grep -c " · $CE · ")" "E: the line is written once"
assert_contains "$(body)" "- [x] #12 · T1.3" "E: the package is checked"
cycle
assert_eq 4 "$(edits)" "E: the next cycle writes nothing more"
assert_eq 1 "$(progress | grep -c " · $CE · ")" "E: the line is still there once"

# --- F. latch, then resume, then a cycle ------------------------------------------------
sed -i.bak 's/"noMovementLimit": 50/"noMovementLimit": 2/' "$TMP/fleet.config.json"
for _ in 1 2 3; do cycle; [ "$(state 'Boolean(s.latched)')" = true ] && break; done
CF=$(out 'r.cycleId')
assert_eq true "$(state 'Boolean(s.latched)')" "F: the fleet latched"
fleet resume --reason "looked at it" > /dev/null
cycle
cycle
assert_eq 1 "$(progress | grep -c " · $CF · .*consecutive cycles without movement")" "F: the latch line, once"
assert_eq 1 "$(progress | grep -c " · resume@.* · resumed: looked at it$")" "F: resumed: X, once"

# --- G. only the epic, only the fleet-owned places -------------------------------------
assert_empty "$(grep '^edit-body ' "$TMP/gh/writes.log" | grep -v '^edit-body 1$')" "G: edit-body only for the epic's number"
assert_contains "$(body)" "- [ ] #13 · T1.4 Never merges" "G: an unmerged package stays unchecked"
assert_contains "$(body)" "- [ ] #99 · not a package" "G: a line for another issue stays unchecked"
assert_eq "$(outside <<<"$HUMAN")" "$(body | outside)" "G: no byte outside the fleet-owned lines and regions changed"
assert_eq "1" "$(grep -c '^- \[ \] #9 ·' <<<"$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).find(i=>i.number===10).body)' "$TMP/gh/issues.json")")" "G: a package body is never edited"

finish
