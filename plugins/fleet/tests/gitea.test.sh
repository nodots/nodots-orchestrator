#!/usr/bin/env bash
# Gitea as the forge (#345), against a Gitea API stub (stubs/gitea-server.js).
#   A. the forge config: validation and discovery from the clone
#   B. forge/gitea.js: the Tracker's reads and writes in gh's shapes
#   B1. editIssueBody: PATCH of an issue body (#465)
#   B2. ciStatus dates a queued run (zero started_at) by its head commit (#350)
#   B3. lastActivityMany: a label, a merge and a comment from the timeline (#510)
#   C. bin/gh-gitea.js: gh commands for a Gitea repo; any other repo goes to the real gh
#   D. a cycle --apply on a fleet whose host and target are on Gitea makes no
#      call to the real gh, writes its label on Gitea, and edits the epic body
#      there (#465)
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
PIDS=()
cleanup() { for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT
unset FLEET_FORGES FLEET_REAL_GH CLAUDECODE

# --- the stub server -------------------------------------------------------------------
export GITEA_STUB_DIR="$TMP/gitea"; mkdir -p "$GITEA_STUB_DIR"
node - "$GITEA_STUB_DIR/state.json" <<'JS'
const fs = require('fs');
const body = (epic, branch) => `**Part of** #${epic} · **Phase 1 · x** · **Repo:** \`acme/prog\`\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ branch, allowedPaths: ['src/**'], execution: { model: 'cheapest', verifiedBy: 'true' } })}\n\`\`\`\n`;
const names = ['epic', 'program:g', 'agent-ready', 'cell:queued', 'cell:active', 'cell:awaiting-review', 'cell:blocked', 'cell:merged', 'cell:contract-change', 'worker:a'];
fs.writeFileSync(process.argv[2], JSON.stringify({ token: 'tok-1', login: 'coordinator', repos: { 'acme/prog': {
  default_branch: 'main', labels: names.map((name, i) => ({ id: i + 1, name })),
  issues: [
    { number: 1, title: 'Epic: program G', body: '', state: 'open', labels: ['epic', 'program:g'] },
    { number: 2, title: 'G1.1 Hello', body: body(1, 'feat/g1-1'), state: 'open', labels: ['agent-ready', 'cell:queued', 'program:g'] },
    { number: 3, title: 'G1.2 Done', body: body(1, 'feat/g1-2'), state: 'closed', labels: ['cell:merged', 'program:g'] },
    { number: 4, title: 'Z9.9 Other', body: body(99, 'feat/z9-9'), state: 'open', labels: ['agent-ready'] },
  ],
  pulls: [
    { number: 10, title: '[READY]: G1.2', body: 'Closes #3', state: 'closed', merged: true, head: { ref: 'feat/g1-2', sha: 'b'.repeat(40) }, base: { ref: 'main' }, mergeable: true, merge_commit_sha: 'c'.repeat(40) },
    { number: 11, title: '[READY]: X', body: '', state: 'open', merged: false, head: { ref: 'feat/x', sha: 'd'.repeat(40) }, base: { ref: 'main' }, mergeable: true },
  ],
  comments: {}, timeline: { 2: [{ type: 'label', body: '1', label: { name: 'agent-ready' }, user: { login: 'coordinator' } }, { type: 'label', body: '1', label: { name: 'cell:queued' }, user: { login: 'coordinator' } }] },
  statuses: { ['d'.repeat(40)]: [{ context: 'ci / test', status: 'success' }] },
  branches: ['main', 'feat/g1-2'], files: {}, workflows: [{ state: 'active' }], runs: [{ status: 'completed', started_at: new Date().toISOString(), head_sha: 'e'.repeat(40) }],
} } }, null, 2));
JS
node "$HERE/stubs/gitea-server.js" > "$TMP/server.out" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 50); do grep -q '^listening' "$TMP/server.out" && break; sleep 0.1; done
URL="http://127.0.0.1:$(awk '/^listening/ {print $2}' "$TMP/server.out")"
export FLEET_GITEA_TOKEN=tok-1
js() { node -e "$1" 2>&1; }
# js_b <expression over b>: parse stdin as JSON into b and print the expression.
js_b() { node -e "let v; try { const b = JSON.parse(require('fs').readFileSync(0, 'utf8')); v = ($1); } catch (e) { v = 'js error: ' + e.message; } console.log(v);"; }

# --- A. config ---------------------------------------------------------------------------
git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# prog\n' > "$TMP/clone/README.md"; git -C "$TMP/clone" add -A; git -C "$TMP/clone" commit -qm init
fixture_standards "$TMP/clone"
node -e "
const fs = require('fs'), path = require('path');
const [install, plugin, clone] = process.argv.slice(1);
for (const [dest, src] of require(install).COPIES) { fs.mkdirSync(path.dirname(path.join(clone, dest)), { recursive: true }); fs.copyFileSync(path.join(plugin, src), path.join(clone, dest)); }" "$FLEET/src/install.js" "$PLUGIN" "$TMP/clone"
cp "$PLUGIN/skills/agentic-work-packages/assets/settings-snippet.json" "$TMP/clone/.claude/settings.json"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm "fixture: worker files" && git -C "$TMP/clone" push -q -u origin main

# cfg <forge-json-or-empty> <target-forge-json-or-empty> [localPath]: write a config.
cfg() {
  local f="" tf=""
  [ -n "$1" ] && f="\"forge\": $1,"
  [ -n "$2" ] && tf=", \"forge\": $2"
  cat > "$TMP/fleet.config.json" <<JSON
{ "repo": "acme/prog", "epic": 1, "programLabel": "program:g", "coordinators": ["coordinator"], $f
  "targets": [{ "repo": "acme/prog", "localPath": "${3:-$TMP/clone}", "defaultBranch": "main"$tf }],
  "workers": { "a": { "mode": "local" } }, "wipCap": 2,
  "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state", "pluginRoot": "$PLUGIN", "noMovementLimit": 99 }
JSON
}
load() { js "try { const c = require('$FLEET/src/config').loadConfig('$TMP/fleet.config.json'); console.log(JSON.stringify(c.forges)); } catch (e) { console.log(e.message); }"; }

cfg '' "{\"type\": \"gitea\", \"url\": \"$URL/\"}"
assert_eq "{\"acme/prog\":{\"type\":\"gitea\",\"url\":\"$URL\",\"source\":\"config\",\"bases\":[\"main\"]}}" "$(load)" "A: a target's forge from config; the host repo of the same name takes it"
cfg '' '{"type": "gitea"}'
assert_contains "$(load)" "targets[0].forge.url [undefined] is not a URL" "A: type gitea without url is refused"
cfg '' '{"type": "gitlab"}'
assert_contains "$(load)" "targets[0].forge.type [gitlab] must be one of github, gitea" "A: an unknown type is refused"
cfg '' '{"type": "gitea", "url": "http://u:p@h"}'
assert_contains "$(load)" "must not carry credentials" "A: a url with credentials is refused"
cfg '' ''
assert_contains "$(load)" '"type":"github","source":"default"' "A: no forge and no .gitea/: github by default"
mkdir -p "$TMP/http-clone/.gitea"; git -C "$TMP/http-clone" init -q; git -C "$TMP/http-clone" remote add origin "https://git.example.invalid/acme/prog.git"
cfg '' '' "$TMP/http-clone"
assert_contains "$(load)" '"type":"gitea","url":"https://git.example.invalid","source":".gitea/"' "A: a .gitea/ directory and an https origin: gitea at the origin's host"
git -C "$TMP/http-clone" remote set-url origin "git@git.example.invalid:acme/prog.git"
assert_contains "$(load)" "has a .gitea/ directory, but its origin remote" "A: a .gitea/ directory with an ssh origin asks for forge.url"
cfg '' '{"type": "github"}' "$TMP/http-clone"
assert_contains "$(js "const c = require('$FLEET/src/config').loadConfig('$TMP/fleet.config.json'); console.log(c.targets[0].forge.mismatch)")" "has a .gitea/ directory" "A: config github on a .gitea/ clone records the mismatch"
git -C "$TMP/http-clone" remote set-url origin "git@github.com:acme/prog.git"; rm -rf "$TMP/http-clone/.gitea"; cfg "" "" "$TMP/http-clone"
assert_contains "$(load)" '"source":"origin github.com"' "A: an origin on github.com: github, from the origin"

# --- B. forge/gitea.js -------------------------------------------------------------------
B=$(js "
const { GiteaForge } = require('$FLEET/src/forge/gitea');
const g = new GiteaForge({ url: '$URL', token: 'tok-1', bases: ['main'] });
const R = 'acme/prog';
const out = [];
out.push(g.listIssues(R, { label: 'program:g' }).issues.map(i => i.number).join(','));
out.push(g.listIssues(R, { label: 'no-such' }).issues.length);
out.push(JSON.stringify(g.listPulls(R, ['feat/g1-2', 'feat/none']).pulls.map(p => [p.number, p.state, p.headRefName, p.baseRefName])));
out.push(JSON.stringify(g.prChecks(R, 11)));
out.push(g.mergePr(R, 11, 'f'.repeat(40)).error);
out.push(JSON.stringify(g.labelActors(R, 2).actors));
out.push(JSON.stringify(g.ciStatus(R, 'main').ok));
out.push(new GiteaForge({ url: '$URL', token: 'wrong' }).login().error);
console.log(out.join('\n'));
")
assert_eq "1,2,3" "$(sed -n 1p <<<"$B")" "B: listIssues with a label: the program's issues, the epic and a closed one included"
assert_eq "0" "$(sed -n 2p <<<"$B")" "B: a label Gitea does not know matches nothing (Gitea's own list would return every issue)"
assert_eq '[[10,"MERGED","feat/g1-2","main"]]' "$(sed -n 3p <<<"$B")" "B: listPulls finds a merged PR by base and head, in gh's shape"
assert_eq '{"ok":true,"checks":[{"name":"ci / test","state":"SUCCESS","bucket":"pass"}]}' "$(sed -n 4p <<<"$B")" "B: prChecks maps a commit status to gh's bucket"
assert_contains "$(sed -n 5p <<<"$B")" "HTTP 409: head out of date" "B: mergePr at a head that moved is refused"
assert_eq '{"agent-ready":"coordinator","cell:queued":"coordinator"}' "$(sed -n 6p <<<"$B")" "B: labelActors reads the label events of the timeline"
assert_eq "true" "$(sed -n 7p <<<"$B")" "B: ciStatus reads the Actions workflows and runs"
assert_contains "$(sed -n 8p <<<"$B")" "HTTP 401" "B: a wrong token is an error, not an empty answer"

# B1. editIssueBody: PATCH /repos/<r>/issues/<n> with { body }. The epic gets a
# checklist line for the merged #3 and empty regions, which part D's cycle fills.
EPIC_BODY='## Epic: program G

- [ ] #2 · G1.1 Hello
- [ ] #3 · G1.2 Done

<!-- fleet:settings -->
<!-- /fleet:settings -->

<!-- fleet:progress -->
<!-- /fleet:progress -->'
: > "$GITEA_STUB_DIR/requests.log"
B1=$(EPIC_BODY="$EPIC_BODY" js "
const { GiteaForge } = require('$FLEET/src/forge/gitea');
const g = new GiteaForge({ url: '$URL', token: 'tok-1' });
const w = g.editIssueBody('acme/prog', 1, process.env.EPIC_BODY);
console.log(JSON.stringify(w), g.viewIssue('acme/prog', 1).issue.body === process.env.EPIC_BODY, JSON.stringify(g.editIssueBody('acme/prog', 404, 'x').ok));
")
assert_eq '{"ok":true} true false' "$B1" "B1: editIssueBody writes the body, viewIssue reads it back, a missing issue is an error"
assert_contains "$(cat "$GITEA_STUB_DIR/requests.log")" "PATCH /api/v1/repos/acme/prog/issues/1" "B1: the edit is a PATCH of the issue"

# --- B2. a queued run's date (#350) --------------------------------------------------------
# Gitea 1.27 sends no created_at on a run, and a queued run has started_at 1970-01-01.
setruns() { node -e "
const fs = require('fs'), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, 'utf8'));
Object.assign(s.repos['acme/prog'], JSON.parse(process.argv[2])); fs.writeFileSync(f, JSON.stringify(s, null, 2));
" "$GITEA_STUB_DIR/state.json" "$1"; }
ci() { js "
const { GiteaForge } = require('$FLEET/src/forge/gitea');
console.log(JSON.stringify(new GiteaForge({ url: '$URL', token: 'tok-1' }).ciStatus('acme/prog', 'main')));
"; }
setruns '{"runs":[{"status":"completed","started_at":"2026-01-02T03:04:05Z","head_sha":"eeee"}],"commits":{"eeee":"2025-01-01T00:00:00Z"}}'
assert_eq '{"ok":true,"enabledWorkflows":1,"lastRunAt":"2026-01-02T03:04:05Z"}' "$(ci)" "B2: a run that started is dated by started_at"
setruns '{"runs":[{"status":"queued","started_at":"1970-01-01T00:00:00Z","completed_at":"1970-01-01T00:00:00Z","created_at":null,"head_sha":"eeee"}]}'
assert_eq '{"ok":true,"enabledWorkflows":1,"lastRunAt":"2025-01-01T00:00:00Z"}' "$(ci)" "B2: a queued run is dated by its head commit, not 1970-01-01"
setruns '{"runs":[{"status":"queued","started_at":"1970-01-01T00:00:00Z","head_sha":"ffff"}]}'
assert_contains "$(ci)" "commit query for acme/prog@ffff" "B2: a head commit that cannot be read is an error, not a 1970 date"
setruns '{"runs":[{"status":"queued","started_at":"0001-01-01T00:00:00Z"}]}'
assert_eq '{"ok":true,"enabledWorkflows":1,"lastRunAt":null}' "$(ci)" "B2: a zero time with no head commit is no date"
setruns "{\"runs\":[{\"status\":\"completed\",\"started_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"head_sha\":\"eeee\"}]}"

# --- B3. last activity (G0.1, #510) -------------------------------------------------------
# Issue #2's newest is a label, PR #10's a merge (closed at the same second),
# PR #11's a comment (dated +01:00, answered in UTC) after a review.
setruns '{"timeline":{
  "2":[{"type":"label","body":"1","label":{"name":"agent-ready"},"user":{"login":"coordinator"},"created_at":"2026-12-01T10:00:00Z"},
       {"type":"label","body":"1","label":{"name":"cell:queued"},"user":{"login":"coordinator"},"created_at":"2026-12-01T10:05:00Z"}],
  "3":[{"type":"label","body":"","label":{"name":"cell:active"},"user":{"login":"coordinator"},"created_at":"2026-12-02T09:00:00Z"}],
  "10":[{"type":"pull_push","created_at":"2026-12-02T08:00:00Z"},{"type":"review","review_id":7,"created_at":"2026-12-02T09:30:00Z"},
        {"type":"change_title","created_at":"2026-12-02T09:40:00Z"},
        {"type":"merge_pull","created_at":"2026-12-02T10:00:00Z"},{"type":"close","created_at":"2026-12-02T10:00:00Z"}],
  "11":[{"type":"review","review_id":8,"created_at":"2026-12-03T09:00:00Z"},{"type":"comment","user":{"login":"rae"},"created_at":"2026-12-03T11:00:00+01:00"}]},
  "reviews":{"7":{"state":"APPROVED"},"8":{"state":"REQUEST_CHANGES"}}}'
B3=$(js "
const { GiteaForge } = require('$FLEET/src/forge/gitea');
const { Tracker } = require('$FLEET/src/tracker');
const R = 'acme/prog';
const g = new GiteaForge({ url: '$URL', token: 'tok-1', bases: ['main'] });
const a = g.lastActivityMany(R, { issues: [2, 3], pulls: [10, 11] });
console.log(JSON.stringify(a));
const t = new Tracker({ gh: '/nonexistent/gh' }, { [R]: { type: 'gitea', url: '$URL', bases: ['main'] } }).lastActivityMany(R, { issues: [2], pulls: [10, 11] });
console.log(JSON.stringify([t.ok, t.issues[2] && t.issues[2].text, t.pulls[10] && t.pulls[10].text, t.pulls[11] && t.pulls[11].kind]));
console.log(JSON.stringify(g.activityField(R, 11, true).field.timelineItems.nodes.map(n => n.state || n.__typename)));
console.log(JSON.stringify(g.lastActivityMany(R, { pulls: [404] }).ok));
")
assert_eq '{"kind":"label","text":"labeled cell:queued","at":"2026-12-01T10:05:00Z"}' "$(sed -n 1p <<<"$B3" | js_b 'JSON.stringify(b.issues[2])')" "B3: forge/gitea.js: an issue whose newest event is a label"
assert_eq '{"kind":"label","text":"unlabeled cell:active","at":"2026-12-02T09:00:00Z"}' "$(sed -n 1p <<<"$B3" | js_b 'JSON.stringify(b.issues[3])')" "B3: a removed label is an unlabeled event"
assert_eq '{"kind":"pr","text":"PR #10 merged","at":"2026-12-02T10:00:00Z"}' "$(sed -n 1p <<<"$B3" | js_b 'JSON.stringify(b.pulls[10])')" "B3: a PR whose newest event is its merge, not the close at the same second"
assert_eq '{"kind":"comment","text":"comment by rae","at":"2026-12-03T10:00:00Z"}' "$(sed -n 1p <<<"$B3" | js_b 'JSON.stringify(b.pulls[11])')" "B3: a PR whose newest event is a comment, its time in UTC"
assert_eq '[true,"labeled cell:queued","PR #10 merged","comment"]' "$(sed -n 2p <<<"$B3")" "B3: Tracker.lastActivityMany on a Gitea repo goes to forge/gitea.js"
assert_eq '["CHANGES_REQUESTED","IssueComment"]' "$(sed -n 3p <<<"$B3")" "B3: a Gitea review's state, REQUEST_CHANGES, in GitHub's name"
assert_eq 'false' "$(sed -n 4p <<<"$B3")" "B3: a PR whose timeline cannot be read fails the read"

# --- C. the gh shim ------------------------------------------------------------------------
printf '#!/bin/sh\necho "$*" >> %s\necho real-gh\n' "$TMP/realgh.log" > "$TMP/realgh"; chmod +x "$TMP/realgh"; : > "$TMP/realgh.log"
SHIM="$FLEET/bin/gitea-shim/gh"
export FLEET_FORGES="{\"acme/prog\":{\"type\":\"gitea\",\"url\":\"$URL\",\"bases\":[\"main\"]}}" FLEET_REAL_GH="$TMP/realgh"
assert_eq '[{"number":2,"labels":[{"name":"agent-ready"},{"name":"cell:queued"},{"name":"program:g"}]}]' "$("$SHIM" issue list --repo acme/prog --state open --label cell:queued --json number,labels)" "C: issue list --label --json, in gh's shape"
OUT=$("$SHIM" issue edit 2 --repo acme/prog --add-label no-such-label --remove-label cell:queued 2>&1); RC=$?
assert_ne "0" "$RC" "C: issue edit with a label that cannot be added fails"
assert_contains "$("$SHIM" issue view 2 --repo acme/prog --json labels)" "cell:queued" "C: and the label it would remove is still there"
assert_eq "real-gh" "$("$SHIM" issue list --repo acme/elsewhere)" "C: a repo not on Gitea goes to the real gh"
assert_contains "$(cat "$TMP/realgh.log")" "issue list --repo acme/elsewhere" "C: with its arguments unchanged"
OUT=$("$SHIM" repo view --repo acme/prog 2>&1); RC=$?
assert_ne "0" "$RC" "C: a command not emulated for a Gitea repo fails"
assert_contains "$OUT" "repo view is not emulated for acme/prog" "C: and says so"
assert_eq "main
feat/g1-2" "$("$SHIM" api 'repos/acme/prog/branches?per_page=100' --paginate --jq '.[].name')" "C: api branches --jq '.[].name'"
# The last-activity query, as tracker.js sends it, answered by the shim.
C1=$(js "
const { Tracker } = require('$FLEET/src/tracker');
const a = new Tracker({ gh: '$SHIM' }).lastActivityMany('acme/prog', { issues: [2], pulls: [10, 11] });
console.log(JSON.stringify(a));
")
assert_eq '{"ok":true,"issues":{"2":{"kind":"label","text":"labeled cell:queued","at":"2026-12-01T10:05:00Z"}},"pulls":{"10":{"kind":"pr","text":"PR #10 merged","at":"2026-12-02T10:00:00Z"},"11":{"kind":"comment","text":"comment by rae","at":"2026-12-03T10:00:00Z"}}}' "$C1" "C: gh-gitea answers the last-activity query: a label, a merge, a comment"
assert_eq "" "$(grep 'graphql' "$TMP/realgh.log")" "C: the activity query does not reach the real gh"
unset FLEET_FORGES FLEET_REAL_GH

# --- D. a cycle on Gitea --------------------------------------------------------------------
cfg "{\"type\": \"gitea\", \"url\": \"$URL\"}" "{\"type\": \"gitea\", \"url\": \"$URL\"}"
node -e "require('fs').writeFileSync('$TMP/claude.json', JSON.stringify({projects:{['$TMP/clone']:{hasTrustDialogAccepted:true}}}))"
mkdir -p "$TMP/claude-log"; : > "$TMP/realgh.log"; : > "$GITEA_STUB_DIR/requests.log"
GH_BIN="$TMP/realgh" CLAUDE_BIN="$HERE/stubs/claude.sh" CLAUDE_STUB_LOG="$TMP/claude-log" CLAUDE_STUB_TARGET=acme/prog CLAUDE_CONFIG_FILE="$TMP/claude.json" \
  node "$FLEET/bin/fleet.js" cycle --apply --json --config "$TMP/fleet.config.json" > "$TMP/cycle.json" 2> "$TMP/cycle.err"
assert_eq "" "$(cat "$TMP/realgh.log")" "D: the cycle made no call to the real gh"
assert_contains "$(js "const r = JSON.parse(require('fs').readFileSync('$TMP/cycle.json','utf8')); console.log(JSON.stringify(r.launched.map(l => l.issue)), JSON.stringify(r.alarms.map(a => a.code)))")" "[2] []" "D: package #2 launched, no alarm $(tail -3 "$TMP/cycle.err")"
assert_contains "$(js "console.log(JSON.parse(require('fs').readFileSync('$GITEA_STUB_DIR/state.json','utf8')).repos['acme/prog'].issues.find(i => i.number === 2).labels.join(','))")" "worker:a" "D: worker:a is written on Gitea"
assert_contains "$(cat "$GITEA_STUB_DIR/requests.log")" "GET /api/v1/repos/acme/prog/issues?state=all&type=issues&labels=program%3Ag" "D: the issue list asks Gitea for the program label"
assert_empty "$(grep -E 'GET /api/v1/repos/acme/prog/pulls\?state=all' "$GITEA_STUB_DIR/requests.log")" "D: no PR list of the whole repo"
assert_empty "$(grep 'issues/4' "$GITEA_STUB_DIR/requests.log")" "D: another program's issue is not read"
EPIC_NOW=$(js "process.stdout.write(JSON.parse(require('fs').readFileSync('$GITEA_STUB_DIR/state.json','utf8')).repos['acme/prog'].issues.find(i => i.number === 1).body)")
assert_eq "1" "$(grep -c '^PATCH /api/v1/repos/acme/prog/issues/1$' "$GITEA_STUB_DIR/requests.log")" "D: the cycle edits the epic body with one PATCH"
assert_contains "$EPIC_NOW" "- [x] #3 · G1.2 Done" "D: the merged package's line is checked on Gitea"
assert_contains "$EPIC_NOW" "- [ ] #2 · G1.1 Hello" "D: an open package's line is not"
assert_contains "$EPIC_NOW" "- wipCap: 2" "D: the settings region is filled"
assert_empty "$(grep -E '^PATCH /api/v1/repos/acme/prog/issues/[^1]' "$GITEA_STUB_DIR/requests.log")" "D: no other issue body is edited"

finish
