#!/usr/bin/env bash
# The tracker reads follow the program's size, not the host repo's (#343).
# With programLabel set, every issue list fleet makes (the cycle, its sync and
# doctor) asks GitHub for the label, and no PR is read by listing a repo's PRs
# with --state all: the PRs are read by head branch through GraphQL. A gh
# wrapper logs every call's argv.
#
# Fixture: host repo acme/host, epic #1, programLabel program:t. #10 is the
# epic's package, labeled program:t, its SCOPE.json naming feat/t1-1; its PR
# #200 is on that branch. #20 is another program's (no program:t), with a PR
# #300 on feat/x9-1.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
FLEET="$(cd .. && pwd -P)/bin/fleet.js"
SRC="$(cd .. && pwd -P)/src"
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init
fixture_standards "$TMP/clone"
git -C "$TMP/clone" push -q -u origin main

STUB="$TMP/stub"; mkdir -p "$STUB" "$TMP/gh"
cp "$HERE/stubs/gh.js" "$STUB/gh.js"
cat > "$STUB/gh" <<SH
#!/usr/bin/env bash
node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\n")' "$TMP/calls.log" "\$@"
exec node "$STUB/gh.js" "\$@"
SH
chmod +x "$STUB/gh"
cp "$HERE/stubs/claude.sh" "$STUB/claude"; chmod +x "$STUB/claude"
export GH_STUB_DIR="$TMP/gh" GH_STUB_REMOTE="$TMP/remote.git" GH_BIN="$STUB/gh" CLAUDE_BIN="$STUB/claude"
unset CLAUDECODE FLEET_STUB_LOGIN

node - "$TMP/gh" <<'JS'
const fs = require('fs'); const [dir] = process.argv.slice(2);
const body = (epic, branch) => `**Part of** #${epic} · **Phase 1 · x** · **Repo:** \`acme/api\`\n\n## Goal\nx\n\n### SCOPE.json\n\`\`\`json\n${JSON.stringify({ branch, allowedPaths: ['src/**'] })}\n\`\`\`\n`;
fs.writeFileSync(`${dir}/issues.json`, JSON.stringify([
  { number: 1, title: 'Epic: program T', body: '', state: 'OPEN', labels: ['epic', 'program:t'] },
  { number: 10, title: 'T1.1 Web', body: body(1, 'feat/t1-1'), state: 'OPEN', labels: ['agent-ready', 'cell:active', 'program:t'] },
  { number: 20, title: 'X9.1 Other', body: body(99, 'feat/x9-1'), state: 'OPEN', labels: ['agent-ready', 'cell:active'] },
], null, 2));
const pr = (n, issue, branch) => ({ number: n, title: `[READY]: ${issue}`, body: `Closes #${issue}`, state: 'OPEN', baseRefName: 'main', headRefName: branch, headRefOid: 'a'.repeat(40), isDraft: false, url: `https://example.invalid/pr/${n}`, repo: 'acme/api' });
fs.writeFileSync(`${dir}/prs.json`, JSON.stringify([pr(200, 10, 'feat/t1-1'), pr(300, 20, 'feat/x9-1')], null, 2));
fs.writeFileSync(`${dir}/labels.json`, '{}'); fs.writeFileSync(`${dir}/comments.json`, '{}'); fs.writeFileSync(`${dir}/writes.log`, '');
JS
printf '{}' > "$TMP/gh/ci.json"

cat > "$TMP/fleet.config.json" <<JSON
{
  "repo": "acme/host", "epic": 1, "programLabel": "program:t",
  "targets": [{ "repo": "acme/api", "localPath": "$TMP/clone", "defaultBranch": "main" }],
  "workers": { "a": { "mode": "local" } },
  "wipCap": 4, "worktreesDir": "$TMP/worktrees", "stateDir": "$TMP/state",
  "pluginRoot": "$PLUGIN", "noMovementLimit": 99
}
JSON
fleet() { node "$FLEET" "$@" --config "$TMP/fleet.config.json"; }
# calls <node filter on argv a>: how many logged calls match.
calls() { node -e "const a=require('fs').readFileSync('$TMP/calls.log','utf8').split('\n').filter(Boolean).map(JSON.parse);process.stdout.write(String(a.filter(a => $1).length))"; }

# --- A. the cycle ------------------------------------------------------------------
: > "$TMP/calls.log"
fleet cycle --json > "$TMP/cycle.json" 2>"$TMP/cycle.err"
assert_ne "0" "$(calls "a[0]==='issue'&&a[1]==='list'")" "A: the cycle lists issues"
assert_eq "0" "$(calls "a[0]==='issue'&&a[1]==='list'&&!(a.includes('--label')&&a[a.indexOf('--label')+1]==='program:t')")" "A: every issue list asks for --label program:t"
assert_eq "0" "$(calls "a[0]==='pr'&&a[1]==='list'&&a.includes('--state')&&a[a.indexOf('--state')+1]==='all'")" "A: no PR list --state all"
assert_ne "0" "$(calls "a[0]==='api'&&a[1]==='graphql'&&a.includes('h0=feat/t1-1')")" "A: the package's PR is read by its head branch"
assert_eq "0" "$(calls "a[0]==='api'&&a[1]==='graphql'&&a.includes('h0=feat/x9-1')")" "A: another program's branch is not queried"
assert_eq "" "$(node -e "const r=JSON.parse(require('fs').readFileSync('$TMP/cycle.json','utf8'));process.stdout.write(r.alarms.filter(a=>a.code==='pulls-failed'||a.code==='issues-failed').map(a=>a.code).join(','))")" "A: no pulls-failed or issues-failed alarm"

# --- B. doctor ---------------------------------------------------------------------
: > "$TMP/calls.log"
fleet doctor > /dev/null 2>&1
assert_eq "0" "$(calls "a[0]==='issue'&&a[1]==='list'&&!a.includes('--label')")" "B: doctor's issue list asks for the label"

# --- C. the tracker: the PRs of the given heads, one query per 50 ------------------
OUT=$(node -e "
const { Tracker } = require('$SRC/tracker.js');
const t = new Tracker({ gh: '$GH_BIN' });
const heads = ['feat/t1-1', 'feat/t1-1', ...Array.from({ length: 59 }, (_, i) => 'none/' + i)];
const r = t.listPulls('acme/api', heads);
const none = t.listPulls('acme/api', []);
process.stdout.write([r.ok, r.pulls.map(p => p.number).join('+'), none.ok, none.pulls.length].join(' '));
")
: > "$TMP/calls.log"
node -e "new (require('$SRC/tracker.js').Tracker)({ gh: '$GH_BIN' }).listPulls('acme/api', Array.from({ length: 60 }, (_, i) => 'b/' + i))"
assert_eq "true 200 true 0" "$OUT" "C: one PR per head, a head given twice read once; no heads is no PRs"
assert_eq "2" "$(calls "a[0]==='api'&&a[1]==='graphql'")" "C: 60 heads are two GraphQL queries"
assert_eq "0" "$(calls "a.some(x => /query=.*(b\\/|feat\\/)/.test(x))")" "C: no branch name is in the query text"

# --- D. config -----------------------------------------------------------------------
for bad in '""' '"a,b"' '" program:t"' '7'; do
  sed "s/\"programLabel\": \"program:t\"/\"programLabel\": $bad/" "$TMP/fleet.config.json" > "$TMP/bad.json"
  OUT=$(node -e "try { require('$SRC/config.js').loadConfig('$TMP/bad.json'); console.log('loaded'); } catch (e) { console.log(e.message); }")
  assert_contains "$OUT" "programLabel" "D: programLabel $bad is refused"
done

finish
