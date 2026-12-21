#!/usr/bin/env bash
# Fixture test for sync-cells.sh (N-3), and for the VERIFIED stamp parser the
# evidence rule depends on (N-2).
#
# Every precedence rule gets a row, and the stale-sha row is the one that
# matters: a stamp naming a sha the PR has since moved past is evidence about a
# tree nobody is reviewing, and must not promote the package to awaiting-review.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SCRIPT="$(cd ../scripts && pwd -P)/sync-cells.sh"
assert_file "$SCRIPT" "sync-cells.sh exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

SHA_HEAD=1111111111111111111111111111111111111111
SHA_OLD=2222222222222222222222222222222222222222

cat > "$TMP/state.json" <<JSON
{
  "repo": "example/host",
  "target": "example/code",
  "issues": [
    {
      "number": 101, "title": "M0.1 frozen protocol", "label": "cell:awaiting-review",
      "branch": "feat/m0-1", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 201, "state": "MERGED", "headSha": "$SHA_HEAD", "comments": [] }
    },
    {
      "number": 102, "title": "M1.1 session store", "label": "cell:active",
      "branch": "feat/m1-1", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 202, "state": "OPEN", "headSha": "$SHA_HEAD",
              "comments": ["looks good", "VERIFIED: unit+e2e @ $SHA_HEAD\n\nnpm test\n40 passed, 0 skipped"] }
    },
    {
      "number": 103, "title": "M1.2 relay", "label": "cell:active",
      "branch": "feat/m1-2", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 203, "state": "OPEN", "headSha": "$SHA_HEAD",
              "comments": ["VERIFIED: unit @ $SHA_OLD\n\nnpm test\n40 passed"] }
    },
    {
      "number": 104, "title": "M1.3 validation", "label": "cell:active",
      "branch": "feat/m1-3", "branchExists": true, "blockerOnBranch": true,
      "pr": null
    },
    {
      "number": 105, "title": "M1.4 clock", "label": "cell:queued",
      "branch": "feat/m1-4", "branchExists": true, "blockerOnBranch": false,
      "pr": null
    },
    {
      "number": 106, "title": "M2.1 lobby", "label": "cell:queued",
      "branch": null, "branchExists": false, "blockerOnBranch": false,
      "pr": null
    },
    {
      "number": 107, "title": "M2.2 sync", "label": "cell:blocked",
      "branch": "feat/m2-2", "branchExists": true, "blockerOnBranch": true,
      "pr": { "number": 207, "state": "OPEN", "headSha": "$SHA_HEAD", "comments": [] }
    },
    {
      "number": 108, "title": "M2.3 stale-close", "label": "cell:active",
      "branch": "feat/m2-3", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 208, "state": "CLOSED", "headSha": "$SHA_HEAD", "comments": [] }
    }
  ]
}
JSON

OUT=$(bash "$SCRIPT" --state "$TMP/state.json" 2>"$TMP/err")
EXIT=$?
assert_eq 0 "$EXIT" "a dry run over a fixture exits 0"
assert_empty "$(cat "$TMP/err")" "a dry run over a fixture writes nothing to stderr"

row() { printf '%s' "$OUT" | grep -E "^#$1 " || true; }

assert_contains "$(row 101)" "cell:merged"          "merged PR wins over every other rule"
assert_contains "$(row 102)" "cell:awaiting-review" "open PR with a current stamp is awaiting review"
assert_contains "$(row 102)" "unit+e2e"             "the derivation names the suite from the stamp"
assert_contains "$(row 103)" "unchanged"            "a stamp naming a superseded sha does not promote"
assert_not_contains "$(row 103)" "awaiting-review"  "a stale stamp is not evidence for this head"
assert_contains "$(row 104)" "cell:blocked"         "BLOCKER.md on the branch blocks"
assert_contains "$(row 105)" "cell:active"          "a branch with no PR is active"
assert_contains "$(row 106)" "unchanged"            "no branch and no PR leaves the label alone"
assert_contains "$(row 107)" "cell:blocked"         "an open PR without a stamp yields to a blocker"
assert_contains "$(row 108)" "cell:active"          "a closed, unmerged PR falls through to the branch rule"

assert_contains "$OUT" "Dry run" "the default run says it wrote nothing"
assert_not_contains "$OUT" "label(s) written" "the default run does not claim a write"

# The stale-sha row is N-2's acceptance: state it once more, on its own.
stale=$(row 103)
assert_contains "$stale" "cell:active" "the stale-stamp package keeps the label it had"

# --emit-state writes out exactly the state the derivation ran over, and the
# row format a driving runtime parses for its report is pinned here.
OUT_E=$(bash "$SCRIPT" --state "$TMP/state.json" --emit-state "$TMP/emitted.json" 2>&1); EXIT_E=$?
assert_eq 0 "$EXIT_E" "--emit-state over a fixture exits 0"
assert_file "$TMP/emitted.json" "--emit-state writes the file"
if cmp -s "$TMP/state.json" "$TMP/emitted.json"; then
  _pass "--emit-state over --state emits the same bytes"
else
  _fail "--emit-state over --state emits the same bytes" "files differ"
fi
assert_file "$TMP/emitted.json" "no .tmp residue is left beside the emitted file"
[ -e "$TMP/emitted.json.tmp" ] && _fail "no .tmp residue is left beside the emitted file" "emitted.json.tmp exists"
r101=$(printf '%s' "$OUT_E" | grep -E '^#101 ' || true)
case "$r101" in
  "#101  cell:awaiting-review -> cell:merged   (PR #201 merged)") _pass "a change row has the pinned shape: '#N  from -> to   (why)'" ;;
  *) _fail "a change row has the pinned shape: '#N  from -> to   (why)'" "got [$r101]" ;;
esac
r106=$(printf '%s' "$OUT_E" | grep -E '^#106 ' || true)
case "$r106" in
  "#106  cell:queued   (unchanged: no rule matched)") _pass "an unchanged row has the pinned shape: '#N  label   (unchanged: why)'" ;;
  *) _fail "an unchanged row has the pinned shape: '#N  label   (unchanged: why)'" "got [$r106]" ;;
esac

# --apply without --repo must refuse rather than half-run.
OUT2=$(bash "$SCRIPT" --state "$TMP/state.json" --apply 2>&1)
assert_contains "$OUT2" "--apply needs --repo" "--apply over a bare fixture refuses"

# An unreadable state file fails loudly rather than reporting an empty plan.
OUT3=$(bash "$SCRIPT" --state "$TMP/nope.json" 2>&1); EXIT3=$?
assert_ne 0 "$EXIT3" "a missing state file is an error"
assert_contains "$OUT3" "no such state file" "the missing state file is named"

# Neither --state nor --repo is a usage error, not a silent no-op.
OUT4=$(bash "$SCRIPT" 2>&1); EXIT4=$?
assert_ne 0 "$EXIT4" "no arguments is an error"
assert_contains "$OUT4" "required" "the usage error says what is required"


# --- the gh collector itself, against a stub -------------------------------
# Regression for a defect the state-file fixtures structurally could not catch:
# the collector queried `gh issue list --state open`, but a package whose PR
# merged with "Closes #N" has had its issue CLOSED by GitHub. That package is
# precisely the one that must become cell:merged, and it was invisible.
STUB="$TMP/stub"
mkdir -p "$STUB"
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
# Minimal gh stub. Records the issue-list arguments so the test can assert on
# them, and answers each query from a canned fixture.
case "$1 $2" in
  "issue list")
    printf '%s
' "$*" >> "$STUB_CALLS"
    # The merged package's issue is CLOSED, as GitHub leaves it.
    cat <<'JSON'
[
  {"number": 1, "title": "M0.1 Freeze protocol", "state": "CLOSED",
   "labels": [{"name": "cell:queued"}]},
  {"number": 2, "title": "M1.1 Session store", "state": "OPEN",
   "labels": [{"name": "cell:queued"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[
  {"number": 7, "title": "[READY]: M0.1", "body": "Closes #1", "state": "MERGED",
   "headRefName": "feat/M0.1-freeze", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
  {"number": 8, "title": "[READY]: M1.1", "body": "Closes #2", "state": "OPEN",
   "headRefName": "feat/M1.1-store", "headRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}
]
JSON
    ;;
  "api repos"*|"api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/M0.1-freeze feat/M1.1-store ;;
      *"BLOCKER.md"*) exit 1 ;;                      # no blocker on any branch
      *"/comments"*) : ;;                             # no comments, so no lines
      *) echo '[]' ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
export STUB_CALLS="$TMP/gh-calls.txt"
: > "$STUB_CALLS"

OUT=$(GH_BIN="$STUB/gh" STUB_CALLS="$STUB_CALLS" bash "$SCRIPT" --repo example/host 2>"$TMP/err2")
EXIT=$?
assert_eq 0 "$EXIT" "the collector runs end to end against a stub gh"

calls=$(cat "$STUB_CALLS")
assert_contains "$calls" "--state all" "the issue query asks for every issue, not just open ones"
assert_not_contains "$calls" "--state open" "the issue query does not filter to open issues"

assert_contains "$OUT" "cell:merged" "a merged PR whose issue GitHub closed still becomes cell:merged"
row1=$(printf '%s' "$OUT" | grep -E '^#1 ' || true)
assert_contains "$row1" "cell:merged" "issue #1 (closed by the merge) is relabelled, not skipped"
row2=$(printf '%s' "$OUT" | grep -E '^#2 ' || true)
assert_contains "$row2" "unchanged" "issue #2 (open PR, no current stamp) is left alone"
assert_not_contains "$row2" "awaiting-review" "an open PR without evidence is never promoted to review"

# Rows are reported in issue order, so a coordinator can read the queue.
first=$(printf '%s' "$OUT" | grep -E '^#' | head -1)
assert_contains "$first" "#1" "rows are listed in issue order"

# --- branch matching must survive real-world branch names -------------------
# The numbering rules require the package id in the branch name, but they do
# not require the branch to preserve the id's case or its dot. Real branches
# are lower-case and hyphenated: feat/m1-3-validation for package M1.3.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 11, "title": "M1.3 Server-side validation", "state": "OPEN",
   "labels": [{"name": "cell:queued"}]},
  {"number": 12, "title": "M1.30 Later package", "state": "OPEN",
   "labels": [{"name": "cell:queued"}]}
]
JSON
    ;;
  "pr list") echo '[]' ;;
  "api repos"*|"api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/m1-3-validation ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) echo '[]' ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host 2>/dev/null)
r11=$(printf '%s' "$OUT" | grep -E '^#11 ' || true)
r12=$(printf '%s' "$OUT" | grep -E '^#12 ' || true)
assert_contains "$r11" "cell:active" "a lower-case hyphenated branch matches its package id (M1.3 -> feat/m1-3-...)"
assert_contains "$r12" "unchanged"   "M1.30 does not steal M1.3's branch (no unbounded substring match)"

# --- BLOCKER.md in the cell directory counts ---------------------------------
# The hooks and the worker contract let a worker write BLOCKER.md at the repo
# root or in .agentic/cells/<branch>/. A sync that looked only at the root
# reported such a package cell:active, and the coordinator never saw the stop.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 31, "title": "N1.1 Cell-dir blocker", "state": "OPEN", "labels": [{"name": "cell:active"}]},
  {"number": 32, "title": "N1.2 Root blocker", "state": "OPEN", "labels": [{"name": "cell:active"}]},
  {"number": 33, "title": "N1.3 No blocker", "state": "OPEN", "labels": [{"name": "cell:active"}]}
]
JSON
    ;;
  "pr list") echo '[]' ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/n1-1-x feat/n1-2-y feat/n1-3-z ;;
      *"contents/.agentic/cells/feat/n1-1-x/BLOCKER.md"*) exit 0 ;;
      *"contents/BLOCKER.md?ref=feat/n1-2-y"*) exit 0 ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | grep -E '^#31 ' || true)" "cell:blocked" "a BLOCKER.md in .agentic/cells/<branch>/ blocks the package"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#32 ' || true)" "cell:blocked" "a BLOCKER.md at the repo root still blocks the package"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#33 ' || true)" "unchanged" "no BLOCKER.md anywhere leaves an active package alone"

# --- a PR that merely mentions an issue is not that issue's PR -------------
# Regression from a host repo: T5.1c's PR body said "skips two routes (T5.1d,
# #363, must delete the list)", and sync relabelled #363 cell:merged on the
# strength of T5.1c's merge. A PR counts for a package only on its head branch.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 41, "title": "P1.1 Contracts", "state": "CLOSED", "labels": [{"name": "cell:active"}]},
  {"number": 42, "title": "P1.2 Wire it", "state": "OPEN", "labels": [{"name": "cell:queued"}]},
  {"number": 43, "title": "P1.3 Fixed by keyword", "state": "CLOSED", "labels": [{"name": "cell:active"}]},
  {"number": 44, "title": "P1.4 In the title", "state": "CLOSED", "labels": [{"name": "cell:active"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[
  {"number": 51, "title": "[READY]: P1.1 contracts", "body": "Closes #41\n\nNotes: skips two routes (P1.2, #42, must delete the list).", "state": "MERGED", "headRefName": "feat/p1-1", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
  {"number": 53, "title": "[READY]: fix the thing", "body": "Fixes: acme/host#43", "state": "MERGED", "headRefName": "feat/p1-3", "headRefOid": "cccccccccccccccccccccccccccccccccccccccc"},
  {"number": 54, "title": "[READY]: P1.4 (#44)", "body": "no keyword here", "state": "MERGED", "headRefName": "feat/p1-4", "headRefOid": "dddddddddddddddddddddddddddddddddddddddd"}
]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/p1-1 feat/p1-3 feat/p1-4 ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo acme/host 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | grep -E '^#41 ' || true)" "cell:merged" "P1.1's PR, on its id branch, claims it"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#42 ' || true)" "unchanged"   "a bare mention of #42 in another PR's body does not claim it"
assert_not_contains "$(printf '%s' "$OUT" | grep -E '^#42 ' || true)" "merged" "the mentioned package is not relabelled merged"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#43 ' || true)" "cell:merged" "P1.3's PR, on its id branch, claims it with no id in the title"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#44 ' || true)" "cell:merged" "P1.4's PR, on its id branch, claims it"

# --- a PR title claims a package only by the bounded package id -------------
# Regression from this repo: package S1.1 (#124) was relabelled cell:merged when
# S1.1a's PR merged, because the title rule was a plain substring test and
# "[READY]: S1.1a — ..." contains "S1.1". The matcher runs in the collector, so
# the fixture goes through the gh stub; a --state file is already matched.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 124, "title": "S1.1 — fleet standards init drafts each target's commands", "state": "OPEN",
   "labels": [{"name": "cell:queued"}]},
  {"number": 137, "title": "S1.1a — The text invariant exempts the file that drafts a target's commands", "state": "CLOSED",
   "labels": [{"name": "cell:active"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[{"number": 139, "title": "[READY]: S1.1a — The text invariant exempts the file that drafts a target's commands",
  "body": "Closes #137", "state": "MERGED",
  "headRefName": "feat/s1-1a-invariant-exempts-init", "headRefOid": "1111111111111111111111111111111111111111"}]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/s1-1a-invariant-exempts-init feat/s1-1-fleet-standards-init ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host 2>/dev/null)
r137=$(printf '%s' "$OUT" | grep -E '^#137 ' || true)
r124=$(printf '%s' "$OUT" | grep -E '^#124 ' || true)
assert_contains "$r137" "cell:merged" "S1.1a's merged PR claims S1.1a (#137)"
assert_not_contains "$r124" "cell:merged" "S1.1 (#124) is not claimed by the PR titled S1.1a"
assert_contains "$r124" "cell:active" "S1.1 (#124) derives from its own branch, with no PR"

# The digit boundary, and the title rule still working with no closing keyword.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 151, "title": "S1.1 Title only", "state": "OPEN", "labels": [{"name": "cell:active"}]},
  {"number": 152, "title": "M1.3 Validation", "state": "OPEN", "labels": [{"name": "cell:queued"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[
  {"number": 161, "title": "[READY]: S1.1 — x", "body": "no keyword here", "state": "MERGED",
   "headRefName": "feat/s1-1-x", "headRefOid": "2222222222222222222222222222222222222222"},
  {"number": 162, "title": "[READY]: M1.30 — x", "body": "no keyword here", "state": "MERGED",
   "headRefName": "feat/m1-30-x", "headRefOid": "3333333333333333333333333333333333333333"}
]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | grep -E '^#151 ' || true)" "cell:merged" "S1.1 claims a PR titled [READY]: S1.1 — x with no closing keyword"
assert_not_contains "$(printf '%s' "$OUT" | grep -E '^#152 ' || true)" "cell:merged" "M1.3 does not claim the PR titled [READY]: M1.30 — x"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#152 ' || true)" "unchanged" "M1.3 with no PR and no branch is left alone"

# --- an open [VERIFY] PR waiting on the verifier is awaiting-lab ------------
# A [VERIFY]: PR with no current stamp is queued for the lab, not active: a
# worker still writing code and a PR waiting for the verifier look identical
# under the branch rule, and the queue was invisible. A stale stamp does not
# count, and a [VERIFY] PR with a blocker still reads awaiting-lab, because the
# precedence puts the lab queue above blocked.
cat > "$TMP/state-verify.json" <<JSON
{
  "repo": "example/host",
  "targets": ["example/host"],
  "issues": [
    { "number": 201, "title": "V1.1 verify queue", "label": "cell:active",
      "branch": "feat/v1-1", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 301, "title": "[VERIFY]: V1.1", "state": "OPEN", "headSha": "$SHA_HEAD", "comments": [] } },
    { "number": 202, "title": "V1.2 verify reviewed", "label": "cell:active",
      "branch": "feat/v1-2", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 302, "title": "[VERIFY]: V1.2", "state": "OPEN", "headSha": "$SHA_HEAD",
              "comments": ["VERIFIED: unit @ $SHA_HEAD\n\nnpm test\n40 passed"] } },
    { "number": 203, "title": "V1.3 verify stale", "label": "cell:active",
      "branch": "feat/v1-3", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 303, "title": "[VERIFY]: V1.3", "state": "OPEN", "headSha": "$SHA_HEAD",
              "comments": ["VERIFIED: unit @ $SHA_OLD\n\nnpm test\n40 passed"] } },
    { "number": 204, "title": "V1.4 verify merged", "label": "cell:awaiting-lab",
      "branch": "feat/v1-4", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 304, "title": "[VERIFY]: V1.4", "state": "MERGED", "headSha": "$SHA_HEAD", "comments": [] } },
    { "number": 205, "title": "V1.5 verify blocked", "label": "cell:active",
      "branch": "feat/v1-5", "branchExists": true, "blockerOnBranch": true,
      "pr": { "number": 305, "title": "[VERIFY]: V1.5", "state": "OPEN", "headSha": "$SHA_HEAD", "comments": [] } },
    { "number": 206, "title": "V1.6 ready, not verify", "label": "cell:active",
      "branch": "feat/v1-6", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 306, "title": "[READY]: V1.6", "state": "OPEN", "headSha": "$SHA_HEAD", "comments": [] } }
  ]
}
JSON
OUT_V=$(bash "$SCRIPT" --state "$TMP/state-verify.json" 2>"$TMP/err-verify"); EXIT_V=$?
assert_eq 0 "$EXIT_V" "a [VERIFY] fixture run exits 0"
vrow() { printf '%s' "$OUT_V" | grep -E "^#$1 " || true; }
assert_contains "$(vrow 201)" "cell:awaiting-lab" "an open [VERIFY] PR with no stamp is awaiting-lab"
assert_contains "$(vrow 202)" "cell:awaiting-review" "an open [VERIFY] PR with a current stamp is awaiting-review"
assert_contains "$(vrow 203)" "cell:awaiting-lab" "an open [VERIFY] PR with a stale stamp is awaiting-lab"
assert_contains "$(vrow 204)" "cell:merged" "a merged [VERIFY] PR is cell:merged"
assert_contains "$(vrow 205)" "cell:awaiting-lab" "an open [VERIFY] PR without a stamp is awaiting-lab even with a blocker on its branch"
assert_contains "$(vrow 206)" "unchanged" "an open PR that is not [VERIFY] and has no stamp is left alone"
assert_not_contains "$(vrow 206)" "awaiting-lab" "only a [VERIFY] title earns awaiting-lab"

# The collector carries the PR title into the state, so the rule works on a
# live repo as well as on a fixture file.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 91, "title": "W1.1 verify via collector", "state": "OPEN", "labels": [{"name": "cell:active"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[{"number": 92, "title": "[VERIFY]: W1.1", "body": "Closes #91", "state": "OPEN",
  "headRefName": "feat/w1-1", "headRefOid": "3333333333333333333333333333333333333333"}]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/w1-1 ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | grep -E '^#91 ' || true)" "cell:awaiting-lab" "the collector derives awaiting-lab for an open [VERIFY] PR"

# --- a truncated collection must fail loudly, never derive from partial state
# Deriving labels from half a backlog is worse than not running: a package
# whose PR is beyond the cut looks branch-only and gets downgraded.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    # Emit exactly as many issues as the requested --limit, which is what a
    # truncated page looks like from the outside.
    lim=1000
    for a in "$@"; do [ "$prev" = "--limit" ] && lim="$a"; prev="$a"; done
    printf '['
    i=1
    while [ "$i" -le "$lim" ]; do
      [ "$i" -gt 1 ] && printf ','
      printf '{"number":%d,"title":"M%d.1 pkg","state":"OPEN","labels":[{"name":"cell:queued"}]}' "$i" "$i"
      i=$((i + 1))
    done
    printf ']'
    ;;
  "pr list") echo '[]' ;;
  *) echo '[]' ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host 2>&1); EXIT=$?
assert_ne 0 "$EXIT" "a collection that fills the page limit fails rather than deriving from partial state"
assert_contains "$OUT" "truncat" "the truncation is named in the failure"

# --- several target repos in one run ----------------------------------------
# The model puts the issue graph in one host repo while PRs open against the
# target repo each package names. A program spanning fifteen sibling repos must
# not need fifteen runs, and must never report a confident partial for the
# repos it did not look at.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
# Answers per --repo, so one stub serves a host and two target repos.
repo=""; prev=""
for a in "$@"; do [ "$prev" = "--repo" ] && repo="$a"; prev="$a"; done
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 21, "title": "A1.1 core change", "state": "CLOSED",
   "body": "**Part of** #1 · **Phase 1** · **Repo:** `example/code-a`",
   "labels": [{"name": "cell:queued"}]},
  {"number": 22, "title": "B1.1 client change", "state": "OPEN",
   "body": "**Part of** #1 · **Phase 1** · **Repo:** `example/code-b`",
   "labels": [{"name": "cell:queued"}]}
]
JSON
    ;;
  "pr list")
    case "$repo" in
      example/code-a) cat <<'JSON'
[{"number": 31, "title": "[READY]: A1.1", "body": "Closes #21", "state": "MERGED",
  "headRefName": "feat/a1-1", "headRefOid": "1111111111111111111111111111111111111111"}]
JSON
        ;;
      *) echo '[]' ;;
    esac
    ;;
  "api "*)
    case "$*" in
      *"code-a/branches"*) printf '%s\n' development feat/a1-1 ;;
      *"code-b/branches"*) printf '%s\n' development feat/b1-1-client ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) echo '[]' ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"

OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host         --target example/code-a --target example/code-b 2>"$TMP/err3")
EXIT=$?
assert_eq 0 "$EXIT" "two target repos are collected in one run"
r21=$(printf '%s' "$OUT" | grep -E '^#21 ' || true)
r22=$(printf '%s' "$OUT" | grep -E '^#22 ' || true)
assert_contains "$r21" "cell:merged" "a package in the first target repo derives from its own PR"
assert_contains "$r22" "cell:active" "a package in the second target repo derives from its own branch"

# --- a package whose repo was not covered must fail loudly ------------------
# The silent-partial failure this replaces: with only one target given, a
# package living in another repo matched no PR and no branch, and was reported
# as "unchanged" — indistinguishable from a package with genuinely nothing.
OUT2=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo example/host --target example/code-a 2>&1)
EXIT2=$?
assert_ne 0 "$EXIT2" "a package whose target repo was not supplied fails the run"
assert_contains "$OUT2" "example/code-b" "the uncovered repo is named"
assert_contains "$OUT2" "B1.1" "the package that needs it is named"
assert_not_contains "$OUT2" "0 label(s) would change" "an uncovered repo never reports a clean result"

# --- --epic limits the run to one epic's packages ---------------------------
# Regression from a host repo with ~290 historical packages that made
# the per-package BLOCKER.md and PR-comment calls run past fleet's 10-minute
# limit, so a cycle for a six-package epic never derived anything. A package
# belongs to an epic by its header line: **Part of** #<epic>.

# Over a state file: the filter applies to the recorded partOf.
cat > "$TMP/state-epic.json" <<JSON
{
  "repo": "example/host",
  "targets": ["example/host"],
  "issues": [
    { "number": 61, "title": "L1.1 in the epic", "label": "cell:queued", "partOf": 60,
      "branch": "feat/l1-1", "branchExists": true, "blockerOnBranch": false, "pr": null },
    { "number": 71, "title": "T1.1 another epic", "label": "cell:queued", "partOf": 70,
      "branch": "feat/t1-1", "branchExists": true, "blockerOnBranch": false, "pr": null },
    { "number": 72, "title": "T1.2 no parent", "label": "cell:queued",
      "branch": "feat/t1-2", "branchExists": true, "blockerOnBranch": false, "pr": null }
  ]
}
JSON
OUT=$(bash "$SCRIPT" --state "$TMP/state-epic.json" --epic 60 --emit-state "$TMP/emitted-epic.json" 2>"$TMP/err-epic"); EXIT=$?
assert_eq 0 "$EXIT" "--epic over a state file exits 0"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#61 ' || true)" "cell:active" "a package of the epic is derived"
assert_empty "$(printf '%s' "$OUT" | grep -E '^#71 ' || true)" "a package of another epic is not reported"
assert_empty "$(printf '%s' "$OUT" | grep -E '^#72 ' || true)" "a package with no Part of line is not reported"
emitted=$(node -e 'process.stdout.write(require(process.argv[1]).issues.map(i=>i.number).join(","))' "$TMP/emitted-epic.json")
assert_eq "61" "$emitted" "--emit-state under --epic holds only the epic's packages"

# Without --epic the same file still reports every package.
OUT=$(bash "$SCRIPT" --state "$TMP/state-epic.json" 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | grep -E '^#71 ' || true)" "cell:active" "without --epic every package is still derived"

# A non-numeric epic is a usage error, not an empty run.
OUT=$(bash "$SCRIPT" --state "$TMP/state-epic.json" --epic L 2>&1); EXIT=$?
assert_eq 64 "$EXIT" "a non-numeric --epic is a usage error"
assert_contains "$OUT" "--epic needs an issue number" "the usage error says what --epic takes"

# Through the collector: no per-package call is made for another epic's
# package, the epic is recorded, and an uncovered repo outside the epic does
# not fail the run.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_CALLS"
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 61, "title": "L1.1 in the epic", "state": "OPEN",
   "body": "**Part of** #60 · **Phase 1** · **Repo:** `example/host`",
   "labels": [{"name": "cell:queued"}]},
  {"number": 71, "title": "T1.1 another epic", "state": "CLOSED",
   "body": "**Part of** #70 · **Phase 1** · **Repo:** `example/host`",
   "labels": [{"name": "cell:active"}]},
  {"number": 73, "title": "U1.1 another epic, another repo", "state": "OPEN",
   "body": "**Part of** #70 · **Repo:** `example/elsewhere`",
   "labels": [{"name": "cell:queued"}]},
  {"number": 600, "title": "L1.10 epic number prefix", "state": "OPEN",
   "body": "**Part of** #600 · **Repo:** `example/host`",
   "labels": [{"name": "cell:queued"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[{"number": 81, "title": "[READY]: T1.1", "body": "Closes #71", "state": "MERGED",
  "headRefName": "feat/t1-1", "headRefOid": "1111111111111111111111111111111111111111"}]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/l1-1-x feat/t1-1 ;;
      *"BLOCKER.md"*) exit 1 ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
: > "$STUB_CALLS"
OUT=$(GH_BIN="$STUB/gh" STUB_CALLS="$STUB_CALLS" bash "$SCRIPT" --repo example/host --epic 60 \
  --emit-state "$TMP/emitted-collector.json" 2>"$TMP/err-epic2"); EXIT=$?
assert_eq 0 "$EXIT" "--epic through the collector exits 0 despite an uncovered repo in another epic"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#61 ' || true)" "cell:active" "the epic's package derives from its branch"
assert_empty "$(printf '%s' "$OUT" | grep -E '^#71 ' || true)" "another epic's merged package is not reported"
assert_empty "$(printf '%s' "$OUT" | grep -E '^#600 ' || true)" "Part of #600 does not match --epic 60"
calls=$(cat "$STUB_CALLS")
assert_not_contains "$calls" "ref=feat/t1-1" "no BLOCKER.md lookup is made for another epic's branch"
assert_not_contains "$calls" "issues/81/comments" "no PR comment fetch is made for another epic's PR"
assert_contains "$calls" "ref=feat/l1-1-x" "the epic's own branch is still checked for a blocker"
partof=$(node -e 'process.stdout.write(String(require(process.argv[1]).issues[0].partOf))' "$TMP/emitted-collector.json")
assert_eq "60" "$partof" "the collector records each package's epic as partOf"

# --- the REVIEWED stamp and the review policy (R0.1) ------------------------
# A repo's manifest may require N independent reviews. A verified PR is held at
# cell:awaiting-reviewer until the REVIEWED stamps at its head meet that policy.
# A repo without the key behaves exactly as before.
STAMP_JS="$(cd ../scripts && pwd -P)/stamp.js"
out=$(node -e '
  const { REVIEW_STAMP, currentReviews, reviewMet } = require(process.argv[1]);
  const H = "1".repeat(40), O = "2".repeat(40);
  const bad = [];
  const eq = (label, want, got) => { if (JSON.stringify(want) !== JSON.stringify(got)) bad.push(`${label}: want ${JSON.stringify(want)} got ${JSON.stringify(got)}`); };
  eq("pattern", true, REVIEW_STAMP.test(`REVIEWED: reviewer one @ ${H}`));
  eq("pattern needs a reviewer", false, REVIEW_STAMP.test(`REVIEWED: @ ${H}`));
  eq("pattern needs a full sha", false, REVIEW_STAMP.test(`REVIEWED: alice @ ${H.slice(0, 7)}`));
  eq("pattern takes the whole name", "reviewer one", (`REVIEWED: reviewer one @ ${H}`).match(REVIEW_STAMP)[1]);
  const pr = { headSha: H, comments: [
    `VERIFIED: unit @ ${H}`,
    `findings first\n\nREVIEWED: alice @ ${H}`,
    `REVIEWED: bob @ ${O}`,
    `REVIEWED: alice @ ${H}`,
    `REVIEWED: carol @ ${H}`,
  ] };
  eq("currentReviews: head only, one per reviewer name", [
    { reviewer: "alice", sha: H },
    { reviewer: "carol", sha: H },
  ], currentReviews(pr));
  eq("currentReviews: no head sha", [], currentReviews({ comments: pr.comments }));
  eq("currentReviews: no pr", [], currentReviews(null));
  const r = currentReviews(pr);
  eq("reviewMet: null policy", true, reviewMet(null, []));
  eq("reviewMet: passes met", true, reviewMet({ passes: 2 }, r));
  eq("reviewMet: passes short", false, reviewMet({ passes: 3 }, r));
  eq("reviewMet: none at all", false, reviewMet({ passes: 1 }, []));
  process.stdout.write(bad.length ? bad.join("; ") : "ok");
' "$STAMP_JS" 2>&1)
assert_eq "ok" "$out" "stamp.js: REVIEW_STAMP, currentReviews and reviewMet behave as specified"

SHA_R=4444444444444444444444444444444444444444
cat > "$TMP/state-review.json" <<JSON
{
  "repo": "example/host",
  "targets": ["example/code", "example/other"],
  "reviewPolicies": { "example/code": { "passes": 2 }, "example/other": null },
  "issues": [
    { "number": 401, "title": "R1.1 none yet", "label": "cell:active", "repo": "example/code",
      "branch": "feat/r1-1", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 501, "title": "[READY]: R1.1", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["VERIFIED: unit @ $SHA_R"] } },
    { "number": 402, "title": "R1.2 met", "label": "cell:active", "repo": "example/code",
      "branch": "feat/r1-2", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 502, "title": "[READY]: R1.2", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["VERIFIED: unit @ $SHA_R", "REVIEWED: alice @ $SHA_R", "REVIEWED: bob @ $SHA_R"] } },
    { "number": 403, "title": "R1.3 one short", "label": "cell:active", "repo": "example/code",
      "branch": "feat/r1-3", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 503, "title": "[READY]: R1.3", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["VERIFIED: unit @ $SHA_R", "REVIEWED: alice @ $SHA_R"] } },
    { "number": 404, "title": "R1.4 pushed after review", "label": "cell:awaiting-review", "repo": "example/code",
      "branch": "feat/r1-4", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 504, "title": "[READY]: R1.4", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["VERIFIED: unit @ $SHA_R", "REVIEWED: alice @ $SHA_R", "REVIEWED: bob @ $SHA_OLD"] } },
    { "number": 405, "title": "R1.5 same reviewer twice", "label": "cell:active", "repo": "example/code",
      "branch": "feat/r1-5", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 505, "title": "[READY]: R1.5", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["VERIFIED: unit @ $SHA_R", "REVIEWED: alice @ $SHA_R", "REVIEWED: alice @ $SHA_R"] } },
    { "number": 406, "title": "R1.6 no policy", "label": "cell:active", "repo": "example/other",
      "branch": "feat/r1-6", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 506, "title": "[READY]: R1.6", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["VERIFIED: unit @ $SHA_R"] } },
    { "number": 407, "title": "R1.7 reviewed, not verified", "label": "cell:active", "repo": "example/code",
      "branch": "feat/r1-7", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 507, "title": "[READY]: R1.7", "state": "OPEN", "headSha": "$SHA_R",
              "comments": ["REVIEWED: alice @ $SHA_R", "REVIEWED: bob @ $SHA_R"] } }
  ]
}
JSON
OUT_R=$(bash "$SCRIPT" --state "$TMP/state-review.json" 2>"$TMP/err-review"); EXIT_R=$?
assert_eq 0 "$EXIT_R" "a review-policy fixture run exits 0"
assert_empty "$(cat "$TMP/err-review")" "a review-policy fixture run writes nothing to stderr"
rrow() { printf '%s' "$OUT_R" | grep -E "^#$1 " || true; }
assert_contains "$(rrow 401)" "cell:awaiting-reviewer" "verified, policy 2, no reviews: awaiting-reviewer"
assert_contains "$(rrow 401)" "REVIEWED none; needs 2 reviews, missing 2 reviews" "the reason names what is missing"
assert_contains "$(rrow 402)" "cell:awaiting-review " "verified, two distinct reviewers: awaiting-review"
assert_contains "$(rrow 402)" "REVIEWED alice, bob" "the reason names the reviews found"
assert_contains "$(rrow 403)" "cell:awaiting-reviewer" "one review does not meet passes 2"
assert_contains "$(rrow 403)" "missing 1 review" "the reason names the missing review"
assert_contains "$(rrow 404)" "cell:awaiting-reviewer" "a push after a REVIEWED stamp makes it not current"
assert_not_contains "$(rrow 404)" "bob" "the stale review is not listed as found"
assert_contains "$(rrow 405)" "cell:awaiting-reviewer" "one reviewer that stamps twice counts once"
assert_contains "$(rrow 406)" "cell:awaiting-review " "a repo with no policy is awaiting-review as before"
assert_not_contains "$(rrow 407)" "awaiting-review" "REVIEWED stamps without a VERIFIED stamp promote nothing"

# Through the collector: the policy is read from the target's default branch,
# only when a verified PR needs it, and a defect in it fails the run.
cat > "$STUB/gh" <<GH
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "\$STUB_CALLS"
case "\$1 \$2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 95, "title": "R9.1 policy via collector", "state": "OPEN",
   "body": "**Part of** #94 · **Repo:** \`example/host\`", "labels": [{"name": "cell:active"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[{"number": 96, "title": "[READY]: R9.1", "body": "Closes #95", "state": "OPEN",
  "headRefName": "feat/r9-1", "headRefOid": "$SHA_R"}]
JSON
    ;;
  "api "*)
    case "\$*" in
      *"/branches"*) printf '%s\n' development feat/r9-1 ;;
      *"BLOCKER.md"*) exit 1 ;;
      *"/comments"*) printf '%s\n' '"VERIFIED: unit @ $SHA_R\n\nok"' '"REVIEWED: alice @ $SHA_R"' ;;
      *"contents/.claude/standards.json"*)
        case "\$STUB_MANIFEST" in
          404) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
          500) echo 'gh: Server Error (HTTP 500)' >&2; exit 1 ;;
          *) printf '%s\n' "\$STUB_MANIFEST" ;;
        esac
        ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
run_policy() { : > "$STUB_CALLS"; GH_BIN="$STUB/gh" STUB_CALLS="$STUB_CALLS" STUB_MANIFEST="$1" \
  bash "$SCRIPT" --repo example/host --emit-state "$TMP/emitted-review.json" 2>&1; }

OUT=$(run_policy '{"version":1,"checks":[{"name":"t","command":"x"}],"rules":[],"review":{"passes":2}}'); EXIT=$?
assert_eq 0 "$EXIT" "the collector reads a review policy and exits 0"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#95 ' || true)" "cell:awaiting-reviewer" "the collector holds a verified PR short of its policy"
calls=$(cat "$STUB_CALLS")
assert_contains "$calls" "repos/example/host/contents/.claude/standards.json" "the policy is read from the target repo"
assert_not_contains "$(printf '%s' "$calls" | grep standards.json || true)" "ref=" "the policy is read from the default branch, not the PR branch"
assert_eq '{"passes":2}' \
  "$(node -e 'process.stdout.write(JSON.stringify(require(process.argv[1]).reviewPolicies["example/host"]))' "$TMP/emitted-review.json")" \
  "--emit-state records the policy per target repo"

OUT=$(run_policy '{"version":1,"checks":[{"name":"t","command":"x"}],"rules":[],"review":{"passes":1}}'); EXIT=$?
assert_contains "$(printf '%s' "$OUT" | grep -E '^#95 ' || true)" "cell:awaiting-review " "the collector releases a PR whose policy is met"

OUT=$(run_policy '{"version":1,"checks":[{"name":"t","command":"x"}],"rules":[]}'); EXIT=$?
assert_contains "$(printf '%s' "$OUT" | grep -E '^#95 ' || true)" "cell:awaiting-review " "a manifest without the key is awaiting-review as before"

OUT=$(run_policy 404); EXIT=$?
assert_eq 0 "$EXIT" "a target with no manifest exits 0"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#95 ' || true)" "cell:awaiting-review " "a target with no manifest is awaiting-review as before"

OUT=$(run_policy '{"version":1,"checks":[],"rules":[],"review":{"passes":1,"families":2}}'); EXIT=$?
assert_ne 0 "$EXIT" "a review policy with a defect fails the run"
assert_contains "$OUT" "example/host" "the failure names the repo"
assert_contains "$OUT" "review.families: unknown key" "the failure names the defect"
assert_not_contains "$OUT" "label(s) would change" "a bad policy never reports a result"

OUT=$(run_policy '{"version": 1,'); EXIT=$?
assert_ne 0 "$EXIT" "an unparsable manifest fails the run"
assert_contains "$OUT" "not valid JSON" "the failure says the manifest did not parse"

OUT=$(run_policy 500); EXIT=$?
assert_ne 0 "$EXIT" "a manifest read that fails other than 404 fails the run"
assert_contains "$OUT" "HTTP 500" "the failure carries what gh said"

# --- a merge into an integration branch is a merge (C0.3) -------------------
# Fleet merges a package PR into the epic's integration branch, and a person
# merges that branch into the default branch later. The package is merged at
# the first level: it reads cell:merged, its dependents promote, and the reason
# says where it landed. A merge into the default branch keeps the plain reason.
cat > "$TMP/state-integration.json" <<JSON
{
  "repo": "example/host",
  "targets": ["example/code"],
  "defaultBranches": { "example/code": "development" },
  "issues": [
    { "number": 701, "title": "C1.1 into the integration branch", "label": "cell:awaiting-review", "repo": "example/code",
      "branch": "feat/c1-1", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 801, "title": "[READY]: C1.1", "state": "MERGED", "base": "collection/epic-9",
              "headSha": "$SHA_HEAD", "comments": [] } },
    { "number": 702, "title": "C1.2 into the default branch", "label": "cell:awaiting-review", "repo": "example/code",
      "branch": "feat/c1-2", "branchExists": true, "blockerOnBranch": false,
      "pr": { "number": 802, "title": "[READY]: C1.2", "state": "MERGED", "base": "development",
              "headSha": "$SHA_HEAD", "comments": [] } }
  ]
}
JSON
OUT_I=$(bash "$SCRIPT" --state "$TMP/state-integration.json" 2>"$TMP/err-integration"); EXIT_I=$?
assert_eq 0 "$EXIT_I" "an integration-branch fixture run exits 0"
irow() { printf '%s' "$OUT_I" | grep -E "^#$1 " || true; }
case "$(irow 701)" in
  "#701  cell:awaiting-review -> cell:merged   (PR #801 merged (into collection/epic-9))") _pass "a PR merged into a non-default base is cell:merged, the reason naming the base" ;;
  *) _fail "a PR merged into a non-default base is cell:merged, the reason naming the base" "got [$(irow 701)]" ;;
esac
case "$(irow 702)" in
  "#702  cell:awaiting-review -> cell:merged   (PR #802 merged)") _pass "a PR merged into the default branch keeps the plain reason" ;;
  *) _fail "a PR merged into the default branch keeps the plain reason" "got [$(irow 702)]" ;;
esac

# The suffix needs the repo's default branch. A state that records a base but
# not the default branch it is compared with fails, rather than guessing.
node -e '
  const s = require(process.argv[1]); delete s.defaultBranches;
  require("fs").writeFileSync(process.argv[2], JSON.stringify(s));
' "$TMP/state-integration.json" "$TMP/state-integration-nodefault.json"
OUT=$(bash "$SCRIPT" --state "$TMP/state-integration-nodefault.json" 2>&1); EXIT=$?
assert_ne 0 "$EXIT" "a merged base with no recorded default branch fails the run"
assert_contains "$OUT" "example/code" "the failure names the repo whose default branch is missing"
assert_not_contains "$OUT" "label(s) would change" "a missing default branch never reports a result"

# promote.js is not changed: its mergedBranches already counts a merge into an
# integration branch, so the package's dependents promote. Pinned here.
PROMOTE_JS="$(cd ../../../../../fleet/src && pwd -P)/promote.js"
assert_file "$PROMOTE_JS" "promote.js exists in the fleet plugin"
out=$(node -e '
  const { mergedBranches } = require(process.argv[1]);
  const s = require(process.argv[2]);
  process.stdout.write([...mergedBranches(s)].sort().join(","));
' "$PROMOTE_JS" "$TMP/state-integration.json" 2>&1)
assert_eq "feat/c1-1,feat/c1-2" "$out" "mergedBranches counts a merge into the integration branch"

# Through the collector: the PR's base is collected, and the default branch is
# read once per repo with a merged PR, from the repo itself.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_CALLS"
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 711, "title": "C2.1 into integration", "state": "OPEN",
   "body": "**Part of** #710 · **Repo:** `example/host`", "labels": [{"name": "cell:awaiting-review"}]},
  {"number": 712, "title": "C2.2 into default", "state": "CLOSED",
   "body": "**Part of** #710 · **Repo:** `example/host`", "labels": [{"name": "cell:awaiting-review"}]}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[
  {"number": 721, "title": "[READY]: C2.1", "body": "Closes #711", "state": "MERGED", "baseRefName": "collection/epic-710",
   "headRefName": "feat/c2-1", "headRefOid": "1111111111111111111111111111111111111111"},
  {"number": 722, "title": "[READY]: C2.2", "body": "Closes #712", "state": "MERGED", "baseRefName": "development",
   "headRefName": "feat/c2-2", "headRefOid": "2222222222222222222222222222222222222222"}
]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development collection/epic-710 ;;
      *"BLOCKER.md"*) exit 1 ;;
      *".default_branch"*)
        [ "$STUB_DEFAULT" = "fail" ] && { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
        printf '%s\n' "$STUB_DEFAULT" ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
run_integration() { : > "$STUB_CALLS"; GH_BIN="$STUB/gh" STUB_CALLS="$STUB_CALLS" STUB_DEFAULT="$1" \
  bash "$SCRIPT" --repo example/host --emit-state "$TMP/emitted-integration.json" 2>&1; }

OUT=$(run_integration development); EXIT=$?
assert_eq 0 "$EXIT" "the collector derives an integration-branch merge and exits 0"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#711 ' || true)" "cell:merged   (PR #721 merged (into collection/epic-710))" "the collector reports the merge into the integration branch"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#712 ' || true)" "cell:merged   (PR #722 merged)" "the collector keeps the plain reason for the default branch"
calls=$(cat "$STUB_CALLS")
assert_contains "$(printf '%s' "$calls" | grep '^pr list' || true)" "baseRefName" "the PR query collects each PR's base"
assert_eq 1 "$(printf '%s\n' "$calls" | grep -c 'default_branch')" "the default branch is read once per repo"
assert_eq "collection/epic-710 development" \
  "$(node -e 'const s=require(process.argv[1]);process.stdout.write(s.issues[0].pr.base+" "+s.defaultBranches["example/host"])' "$TMP/emitted-integration.json")" \
  "--emit-state records the PR base and the repo's default branch"

OUT=$(run_integration fail); EXIT=$?
assert_ne 0 "$EXIT" "a default-branch read that fails fails the run"
assert_contains "$OUT" "HTTP 500" "the failure carries what gh said"
assert_not_contains "$OUT" "label(s) would change" "a failed default-branch read never reports a result"

OUT=$(run_integration ''); EXIT=$?
assert_ne 0 "$EXIT" "an empty default branch fails the run"
assert_contains "$OUT" "example/host" "the failure names the repo"

# --- --label: the program's issues, and PRs by head branch ------------------
# A host repo with thousands of issues and PRs: with --label, the issue list
# asks GitHub for the label, and the PRs are read by head branch (GraphQL),
# never by listing the repo's PRs. #1's PR is found on the branch carrying its
# package id; #2's on the branch its SCOPE.json names, which carries no id.
LSTUB="$TMP/label-stub"; mkdir -p "$LSTUB"
cat > "$LSTUB/gh.js" <<'JS'
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\n');
const out = v => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const [a, b] = argv;
const scope = '### SCOPE.json\n```json\n{"branch": "lane/store"}\n```';
if (a === 'issue' && b === 'list') {
  out([{ number: 1, title: 'M0.1 Freeze protocol', state: 'CLOSED', body: '**Part of** #9', labels: [{ name: 'cell:queued' }, { name: 'program:m' }] },
       { number: 2, title: 'M1.1 Session store', state: 'OPEN', body: `**Part of** #9\n\n${scope}`, labels: [{ name: 'cell:queued' }, { name: 'program:m' }] }]);
} else if (a === 'api' && b === 'graphql') {
  const vars = {};
  argv.forEach((x, i) => { if (argv[i - 1] === '-f') { const k = x.indexOf('='); vars[x.slice(0, k)] = x.slice(k + 1); } });
  const prs = [
    { number: 7, title: '[READY]: M0.1', body: 'Closes #1', state: 'MERGED', baseRefName: 'development', headRefName: 'feat/M0.1-freeze', headRefOid: 'a'.repeat(40) },
    { number: 8, title: '[READY]: M1.1', body: 'Closes #2', state: 'MERGED', baseRefName: 'development', headRefName: 'lane/store', headRefOid: 'b'.repeat(40) },
  ];
  const repository = {};
  for (const k of Object.keys(vars).filter(k => /^h\d+$/.test(k))) repository[`p${k.slice(1)}`] = { pageInfo: { hasNextPage: false }, nodes: prs.filter(p => p.headRefName === vars[k]) };
  out({ data: { repository } });
} else if (a === 'api' && /\/branches/.test(b)) {
  out('development\nfeat/M0.1-freeze\nlane/store\nfeat/Z9.9-other\n');
} else if (a === 'api' && /BLOCKER\.md/.test(b)) {
  process.exit(1);
} else if (a === 'api') {
  out(/default_branch/.test(argv.join(' ')) ? 'development\n' : '');
} else {
  process.stderr.write(`label stub: unhandled ${argv.join(' ')}\n`); process.exit(1);
}
JS
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$LSTUB/gh.js" > "$LSTUB/gh"; chmod +x "$LSTUB/gh"
LCALLS="$TMP/label-calls.txt"; : > "$LCALLS"
OUT=$(GH_BIN="$LSTUB/gh" STUB_CALLS="$LCALLS" bash "$SCRIPT" --repo example/host --epic 9 --label program:m 2>"$TMP/err-label"); EXIT=$?
assert_eq 0 "$EXIT" "--label: the collector runs end to end $(cat "$TMP/err-label")"
assert_contains "$(grep '"issue","list"' "$LCALLS")" '"--label","program:m"' "--label: the issue list asks GitHub for the label"
assert_empty "$(grep '"pr","list"' "$LCALLS")" "--label: no PR list is read"
GQL=$(grep '"api","graphql"' "$LCALLS")
assert_contains "$GQL" '"h0=feat/M0.1-freeze"' "--label: the branch carrying a package id is queried by head"
assert_contains "$GQL" 'lane/store' "--label: the branch a SCOPE.json names is queried by head"
assert_not_contains "$GQL" 'Z9.9' "--label: a branch of no package is not queried"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#1 ')" "cell:merged" "--label: #1's PR, on its id branch, is found"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#2 ')" "cell:merged" "--label: #2's PR, on its SCOPE.json branch, is found"
OUT=$(bash "$SCRIPT" --repo example/host --label '' 2>&1); EXIT=$?
assert_eq 64 "$EXIT" "--label with no name exits 64"

# --- a merge-up PR is not the package's PR (#342) ---------------------------
# A package's PR merged into the integration branch; a newer PR from the
# integration branch into development names the package and its issue in the
# title. pr list returns it first. The package keeps its own merged PR. A PR
# that closes a package from a branch other than the package's does not count,
# and a SCOPE.json branch is matched exactly.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 61, "title": "Q1.1 Merged package", "state": "CLOSED", "labels": [{"name": "cell:merged"}]},
  {"number": 62, "title": "Q1.2 Queued package", "state": "OPEN", "labels": [{"name": "cell:queued"}]},
  {"number": 63, "title": "Q1.3 Scoped package", "state": "OPEN", "labels": [{"name": "cell:queued"}],
   "body": "### SCOPE.json\n```json\n{\"branch\": \"lane/q-three\"}\n```"}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[
  {"number": 73, "title": "chore: merge integration/q into development (Q1.1, #61)", "body": "Closes #61", "state": "OPEN",
   "baseRefName": "development", "headRefName": "integration/q", "headRefOid": "3333333333333333333333333333333333333333"},
  {"number": 72, "title": "[READY]: Q1.2 (#62)", "body": "Closes #62", "state": "MERGED",
   "baseRefName": "integration/q", "headRefName": "fix/other-work", "headRefOid": "2222222222222222222222222222222222222222"},
  {"number": 74, "title": "[READY]: Q1.3", "body": "Closes #63", "state": "MERGED",
   "baseRefName": "integration/q", "headRefName": "feat/q1-3-elsewhere", "headRefOid": "4444444444444444444444444444444444444444"},
  {"number": 71, "title": "[READY]: Q1.1", "body": "Closes #61", "state": "MERGED",
   "baseRefName": "integration/q", "headRefName": "feat/q1-1", "headRefOid": "1111111111111111111111111111111111111111"}
]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development integration/q ;;
      *"BLOCKER.md"*) exit 1 ;;
      *".default_branch"*) echo development ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo acme/host --emit-state "$TMP/q-state.json" 2>/dev/null)
assert_contains "$(printf '%s' "$OUT" | grep -E '^#61 ' || true)" "unchanged" "#342: a merge-up PR naming #61 in its title leaves Q1.1 merged"
assert_eq "71" "$(node -e 'const s=require(process.argv[1]);process.stdout.write(String(s.issues.find(i=>i.number===61).pr.number))' "$TMP/q-state.json")" "#342: Q1.1 is linked to its own PR, not the merge-up PR"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#62 ' || true)" "unchanged" "a PR closing #62 from a branch that is not Q1.2's does not claim it"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#63 ' || true)" "unchanged" "a package with a SCOPE.json branch is not claimed by a PR on another branch carrying its id"

# --- a closed, unmerged PR does not hold the package (#265) -----------------
# A coordinator closes a package's PR to relaunch it from the issue. The closed
# PR stayed the package's PR, and its head counted as an existing branch even
# after the branch was deleted, so fleet held the package forever. A closed PR
# is skipped at the pick; whether the branch exists comes from the branch list.
cat > "$STUB/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list")
    cat <<'JSON'
[
  {"number": 81, "title": "Q2.1 Relaunch, branch deleted", "state": "OPEN", "labels": [{"name": "cell:queued"}],
   "body": "### SCOPE.json\n```json\n{\"branch\": \"feat/q2-1-retry\"}\n```"},
  {"number": 82, "title": "Q2.2 Relaunch, branch kept", "state": "OPEN", "labels": [{"name": "cell:queued"}]},
  {"number": 83, "title": "Q2.3 Merged, branch deleted", "state": "CLOSED", "labels": [{"name": "cell:merged"}]},
  {"number": 84, "title": "Q2.4 Scoped, stale id branch listed first", "state": "OPEN", "labels": [{"name": "cell:queued"}],
   "body": "### SCOPE.json\n```json\n{\"branch\": \"feat/q2-4-retry\"}\n```"},
  {"number": 85, "title": "Q2.5 Scoped branch without the id", "state": "OPEN", "labels": [{"name": "cell:queued"}],
   "body": "### SCOPE.json\n```json\n{\"branch\": \"feat/retry-login\"}\n```"},
  {"number": 86, "title": "Q2.6 Scoped branch deleted, stale id branch kept", "state": "OPEN", "labels": [{"name": "cell:queued"}],
   "body": "### SCOPE.json\n```json\n{\"branch\": \"feat/q2-6-retry\"}\n```"}
]
JSON
    ;;
  "pr list")
    cat <<'JSON'
[
  {"number": 93, "title": "[READY]: Q2.1 retry", "body": "Closes #81", "state": "CLOSED",
   "baseRefName": "development", "headRefName": "feat/q2-1-retry", "headRefOid": "5555555555555555555555555555555555555555"},
  {"number": 92, "title": "[READY]: Q2.2", "body": "Closes #82", "state": "CLOSED",
   "baseRefName": "development", "headRefName": "feat/q2-2", "headRefOid": "6666666666666666666666666666666666666666"},
  {"number": 91, "title": "[READY]: Q2.3", "body": "Closes #83", "state": "MERGED",
   "baseRefName": "development", "headRefName": "feat/q2-3", "headRefOid": "7777777777777777777777777777777777777777"},
  {"number": 94, "title": "[READY]: Q2.4", "body": "Closes #84", "state": "CLOSED",
   "baseRefName": "development", "headRefName": "feat/q2-4-retry", "headRefOid": "8888888888888888888888888888888888888888"},
  {"number": 95, "title": "[READY]: Q2.5", "body": "Closes #85", "state": "CLOSED",
   "baseRefName": "development", "headRefName": "feat/retry-login", "headRefOid": "9999999999999999999999999999999999999999"},
  {"number": 96, "title": "[READY]: Q2.6", "body": "Closes #86", "state": "CLOSED",
   "baseRefName": "development", "headRefName": "feat/q2-6-retry", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
]
JSON
    ;;
  "api "*)
    case "$*" in
      *"/branches"*) printf '%s\n' development feat/q2-2 feat/q2-4-old feat/q2-4-retry feat/retry-login feat/q2-6-old ;;
      *"BLOCKER.md"*) exit 1 ;;
      *".default_branch"*) echo development ;;
      *) : ;;
    esac
    ;;
  *) exit 1 ;;
esac
GH
chmod +x "$STUB/gh"
OUT=$(GH_BIN="$STUB/gh" bash "$SCRIPT" --repo acme/host --emit-state "$TMP/c-state.json" 2>/dev/null)
cstate() { node -e 'const s=require(process.argv[1]);const i=s.issues.find(i=>i.number===Number(process.argv[2]));process.stdout.write(JSON.stringify({branch:i.branch,branchExists:i.branchExists,pr:i.pr&&i.pr.number}))' "$TMP/c-state.json" "$1"; }
assert_eq '{"branch":null,"branchExists":false,"pr":null}' "$(cstate 81)" "#265: a closed PR on a deleted head leaves the package untouched"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#81 ' || true)" "unchanged" "#265: the package of a closed PR stays queued"
assert_eq '{"branch":"feat/q2-2","branchExists":true,"pr":null}' "$(cstate 82)" "#265: a closed PR is not the package's PR; its kept branch still counts"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#82 ' || true)" "cell:active" "#265: a kept branch after a closed PR falls through to the branch rule"
assert_eq '{"branch":"feat/q2-3","branchExists":false,"pr":91}' "$(cstate 83)" "#265: a merged PR still counts with its branch deleted"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#83 ' || true)" "unchanged" "#265: the merged package stays merged"
# A scoped package with only a closed PR falls through to the branch rule,
# which must match the SCOPE.json branch by name, not by the package id.
assert_eq '{"branch":"feat/q2-4-retry","branchExists":true,"pr":null}' "$(cstate 84)" "#265: a scoped branch is matched by name, not by a stale branch carrying the id"
assert_eq '{"branch":"feat/retry-login","branchExists":true,"pr":null}' "$(cstate 85)" "#265: a scoped branch without the package id is still found"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#85 ' || true)" "cell:active" "#265: a kept scoped branch without the id makes the package active"
assert_eq '{"branch":null,"branchExists":false,"pr":null}' "$(cstate 86)" "#265: a deleted scoped branch is not replaced by a stale branch carrying the id"
assert_contains "$(printf '%s' "$OUT" | grep -E '^#86 ' || true)" "unchanged" "#265: a package whose scoped branch is gone stays queued"

finish
