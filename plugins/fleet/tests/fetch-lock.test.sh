#!/usr/bin/env bash
# A fetch that loses a ref lock to another git process is tried once more (#574).
#
# Worktrees share their clone's refs, so a worker's push moves a
# refs/remotes/origin/* ref while the launch or the review stage fetches, and
# git refuses the second update: "cannot lock ref". The git stub below fails
# `fetch` for the first FAIL_N calls with FAIL_MSG, then runs the real git.
#
#   A. fetchOrigin (src/exec.js): a lock failure is retried once; any other
#      failure is not.
#   B. launch.js prepareWorktree: succeeds after one lock failure, and reports
#      stage fetch for any other.
#   C. review.js prepare: the same.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SRC="$(cd .. && pwd -P)/src"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

git init -q --bare -b main "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/clone" 2>/dev/null
git -C "$TMP/clone" checkout -q -b main 2>/dev/null || true
git -C "$TMP/clone" config user.email f@example.invalid; git -C "$TMP/clone" config user.name fixture
printf '# api\n' > "$TMP/clone/README.md"
git -C "$TMP/clone" add -A && git -C "$TMP/clone" commit -qm init && git -C "$TMP/clone" push -q -u origin main

REAL_GIT=$(command -v git); export REAL_GIT
cat > "$TMP/git" <<'SH'
#!/usr/bin/env bash
case " $* " in
  *" fetch "*)
    n=$(($(cat "$COUNT" 2>/dev/null || echo 0) + 1)); echo "$n" > "$COUNT"
    if [ "$n" -le "$FAIL_N" ]; then echo "$FAIL_MSG" >&2; exit 1; fi ;;
esac
exec "$REAL_GIT" "$@"
SH
chmod +x "$TMP/git"
export COUNT="$TMP/count"
LOCK="error: cannot lock ref 'refs/remotes/origin/feat/x': is at ea4fc67 but expected 8670a3b"
OTHER="fatal: unable to access 'origin': Could not resolve host"

# js <fail n> <message> <script>: runs with a fresh fetch count; T is the tmp dir.
js() { rm -f "$COUNT"; FAIL_N=$1 FAIL_MSG=$2 T="$TMP" S="$SRC" node -e "const T=process.env.T,S=process.env.S; $3" 2>&1; }
fetches() { cat "$COUNT" 2>/dev/null || echo 0; }

# --- A. fetchOrigin ---------------------------------------------------------
A="const {run,fetchOrigin}=require(S+'/exec.js'); console.log(fetchOrigin(a=>run(T+'/git',['-C',T+'/clone',...a])).status)"
assert_eq "0 1" "$(js 0 "$LOCK" "$A") $(fetches)" "A: a fetch that works runs once"
assert_eq "0 2" "$(js 1 "$LOCK" "$A") $(fetches)" "A: a lock failure is tried once more"
assert_eq "1 2" "$(js 9 "$LOCK" "$A") $(fetches)" "A: a second lock failure is the answer"
assert_eq "1 1" "$(js 1 "$OTHER" "$A") $(fetches)" "A: another failure is not retried"

# --- B. launch --------------------------------------------------------------
launch() { # <id> -> script
  printf '%s' "const l=require(S+'/launch.js'); const r=l.prepareWorktree({bins:{git:T+'/git'},worktreesDir:T+'/wt'},{remoteBranchExists:()=>({ok:true,exists:false})},{target:{repo:'acme/api',localPath:T+'/clone',defaultBranch:'main'},id:'$1',sc:{feature:'f',branch:'feat/$1',allowedPaths:['src/**'],forbiddenPaths:[],dependsOn:[]}}); console.log(r.ok, r.stage||'-', r.error||'-')"
}
assert_eq "true - -" "$(js 1 "$LOCK" "$(launch t1)")" "B: a launch succeeds after one lock failure"
assert_eq "false fetch $OTHER" "$(js 1 "$OTHER" "$(launch t2)")" "B: a launch reports any other fetch failure"
assert_eq "1" "$(fetches)" "B: and does not retry it"

# --- C. review --------------------------------------------------------------
SHA=$(git -C "$TMP/clone" rev-parse HEAD)
REVIEW="const v=require(S+'/review.js'); const r=v.prepare({bins:{git:T+'/git'}},{localPath:T+'/clone'},T+'/rv','$SHA'); console.log(r.ok, r.error||'-')"
assert_eq "true -" "$(js 1 "$LOCK" "$REVIEW")" "C: a review worktree is prepared after one lock failure"
OUT=$(js 1 "$OTHER" "$REVIEW")
assert_contains "$OUT" "false git fetch origin in $TMP/clone: $OTHER" "C: a review reports any other fetch failure"
assert_eq "1" "$(fetches)" "C: and does not retry it"

finish
