#!/usr/bin/env bash
# The worker contract reaches the worker in its prompt. A target repo carries no
# copy of its own, and an isolated worker cannot read the plugin cache (no
# prompts, --setting-sources project,local), so buildPrompt inlines the
# plugin's copy. A worktree with its own .claude/worker-contract.md keeps
# naming that file. preflight refuses a launch whose contract cannot be read.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

HERE=$(pwd -P)
PLUGIN="$(cd ../../agentic-work-packages && pwd -P)"
CONTRACT="$PLUGIN/skills/agentic-work-packages/assets/worker-contract.md"
assert_file "$CONTRACT" "the plugin's worker contract exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
mkdir -p "$TMP/wt-plain" "$TMP/wt-own/.claude"
printf '# own contract\n' > "$TMP/wt-own/.claude/worker-contract.md"

prompt() { # <contractPath> <worktree>
  node -e "
const { buildPrompt } = require('$HERE/../src/launch.js');
const target = { repo: 'acme/api', defaultBranch: 'main' };
process.stdout.write(buildPrompt({ repo: 'acme/host', contractPath: process.argv[1] }, {
  issue: { number: 7 }, id: 'X1.1', sc: { branch: 'feat/x', execution: { pattern: 'solo' } },
  workerId: 'a', attempt: 1, target, worktree: process.argv[2] }));
" "$1" "$2"
}

# --- A. no in-repo copy: the plugin's contract is inlined, whole ------------
P=$(prompt "$CONTRACT" "$TMP/wt-plain")
assert_contains "$P" 'Follow the worker contract at the end of this prompt, between "=== worker contract ===" and "=== end of worker contract ===", in order.' "A: the prompt points the worker at the inlined contract"
assert_not_contains "$P" "$CONTRACT" "A: and names no file under the plugin cache"
WANT=$(cat "$CONTRACT")
GOT=$(printf '%s\n' "$P" | awk '/^=== worker contract ===$/{f=1;next} /^=== end of worker contract ===$/{f=0} f')
assert_eq "$WANT" "$GOT" "A: the text between the markers is the plugin's contract, byte for byte"
assert_eq "=== end of worker contract ===" "$(printf '%s\n' "$P" | tail -1)" "A: the contract closes the prompt"

# --- B. an in-repo copy: the worktree's file is named, nothing inlined ------
P=$(prompt "$CONTRACT" "$TMP/wt-own")
assert_contains "$P" "Follow the worker contract at .claude/worker-contract.md in this worktree, in order." "B: the worktree's own contract is named"
assert_not_contains "$P" "=== worker contract ===" "B: and the plugin's is not inlined"

# --- C. preflight refuses an unreadable contract ----------------------------
git init -q -b main "$TMP/clone"
git -C "$TMP/clone" config user.name t; git -C "$TMP/clone" config user.email t@example.com
OUT=$(node -e "
const trust = require('$HERE/../src/trust.js');
trust.isTrusted = () => ({ trusted: true });
const L = require('$HERE/../src/launch.js');
const cfg = { repo: 'acme/host', contractPath: '$TMP/missing.md', bins: { git: 'git' }, ciMaxAgeDays: 14 };
const target = { repo: 'acme/api', localPath: '$TMP/clone', defaultBranch: 'main', ci: { gate: 'external', verifiedBy: 'x' } };
const r = L.preflight(cfg, target, { number: 7 }, { branch: 'feat/x' }, { tracker: {}, id: 'X1.1' });
process.stdout.write(JSON.stringify({ ok: r.ok, stage: r.stage, error: r.error }));
")
assert_contains "$OUT" '"stage":"contract-unreadable"' "C: preflight refuses with contract-unreadable"
assert_contains "$OUT" "$TMP/missing.md" "C: and names the file it could not read"

finish
