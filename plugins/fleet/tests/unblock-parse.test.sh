#!/usr/bin/env bash
# The BLOCKER.md parser of the unblock wizard (src/blocker-parse.js), on real
# BLOCKER.md files from nodots-tms (tests/fixtures/blockers/, copied verbatim).
#
# What is proved:
#   A. the header fields (Bucket, Kind, Reference, Owner, Un-blocks when) are
#      read, a value that wraps onto the next line joined to it;
#   B. every ask under "## The ask" is read in each of the forms the fixtures
#      use: "Options: (a) ... Recommendation: ... Decide-by: ... Cost-of-waiting: ...",
#      "<question> Options: (a) ... (b) ... : <rec> : decide-by ... : cost-of-waiting ...",
#      "(options: x | y | z) : <rec> : ...", and an ask that wraps across lines;
#      its id, question, options, recommendation (and the option it names),
#      decide-by and cost-of-waiting are extracted;
#   C. an ask whose options are not a list (N3.3-8) is parsed with options null:
#      no option is invented; a paragraph under the ask that is not an ask is a note;
#   D. a malformed ask is "not parsed" with its raw text, and so is an ask
#      section with no ask in it; a file with no ask section has no asks.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FIX="$(pwd -P)/fixtures/blockers"
SRC="$(cd .. && pwd -P)/src/blocker-parse.js"

# check <label> <node expression printing a value> <expected>
# The expression sees P (the module) and f(name) (a parsed fixture).
check() {
  local got
  got=$(node -e "
    const P = require('$SRC');
    const fs = require('fs');
    const f = n => P.parseBlocker(fs.readFileSync('$FIX/' + n, 'utf8'));
    const v = (() => { return $2; })();
    process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
  " 2>&1)
  assert_eq "$3" "$got" "$1"
}

# --- A. header fields -------------------------------------------------------------
check "N3.0 title: package and headline" "(b => [b.package, b.headline])(f('feat-n3-0-label-types.md'))" \
  '["N3.0","`npm test` red on web-test timeouts, and visual red on customer invoices; neither in files this diff touches"]'
check "N3.0 bucket and kind" "(b => [b.fields.bucket, b.fields.kind])(f('feat-n3-0-label-types.md'))" '["on a decision","human-decision"]'
check "N3.0 owner" "f('feat-n3-0-label-types.md').fields.owner" 'coordinator (nodots)'
check "N3.1 reference wraps onto the next line and is joined" "f('feat-n3-1.md').fields.reference" \
  'PR nodots/nodots-tms#888, run 50155623880, job 154665921638 (https://github.com/nodots/nodots-tms/actions/runs/50155623880/job/154665921638), head 8891ac0e5e29ac2d7bed85975cbc6069b78a54cc'
check "N3.1 un-blocks when wraps and is joined" "f('feat-n3-1.md').fields.unblocksWhen" \
  'the failing test and its error from job 154665921638 are recorded on #888 or in this cell (the log, or the `gates-v0-v2` artifact), or the worker session is allowed `gh run view`'
check "N3.4 kind tracked-task, bucket blocked on a merge" "(b => [b.fields.kind, b.fields.bucket])(f('feat-n3-4.md'))" '["tracked-task","blocked on a merge"]'
check "VN3 owner" "f('test-vn3-gate.md').fields.owner" 'coordinator (nodots); the N3.x workers'

# --- B. the asks ------------------------------------------------------------------
check "N3.0 has two asks, h and i" "f('feat-n3-0-label-types.md').asks.map(a => a.id)" '["N3.0-h","N3.0-i"]'
check "N3.0-h question" "f('feat-n3-0-label-types.md').asks[0].question" "How should the test evidence for N3.0's stamp be produced?"
check "N3.0-h options (labeled form)" "f('feat-n3-0-label-types.md').asks[0].options" \
  '[{"key":"a","text":"the coordinator re-runs `check` on 6ba5710b when the runners and this host are idle, then relaunches with the result"},{"key":"b","text":"accept `check` from run 47690694109 (c6e5badc, the same code under test) and the targeted local re-run as the test evidence, and the worker stamps with that recorded"},{"key":"c","text":"the coordinator fixes the web-test timeout budget on main (for example `testTimeout` in the web vitest config, or fewer parallel jobs per host), then the worker merges main and re-runs"}]'
check "N3.0-h recommendation, decide-by, cost-of-waiting" "(a => [a.recommendation, a.recommended, a.decideBy, a.costOfWaiting])(f('feat-n3-0-label-types.md').asks[0])" \
  '["(a) now, then (c) as its own package, since every package'"'"'s `check` is exposed to this","a","the next coordinator cycle","N3.1 (#873), N3.3 (#875) and N3.4 (#876) stay unstarted"]'
check "N3.0-i: a semicolon inside an option does not split it" "f('feat-n3-0-label-types.md').asks[1].options.map(o => o.key + ': ' + o.text)" \
  '["a: the coordinator runs the visual gate on main; if it is red there, the baseline (or a date-dependent fixture) is fixed on main and this branch merges it","b: widen the lane to that one PNG and the coordinator supplies it from a CI run, as with N3.0-f","c: accept it as a pre-existing red for N3.0"]'
check "N3.0-i recommendation (a), cost-of-waiting" "(a => [a.recommended, a.recommendation, a.costOfWaiting])(f('feat-n3-0-label-types.md').asks[1])" \
  '["a","(a), because a date-dependent screen will turn other branches red the same way","the same packages; PR #878 cannot be stamped until N3.0-h and N3.0-i are both decided"]'

check "N3.1 has one ask, wrapped across lines" "f('feat-n3-1.md').asks.map(a => [a.id, a.parsed])" '[["N3.1-f",true]]'
check "N3.1-f question" "f('feat-n3-1.md').asks[0].question" 'how is the v0-v2 red classified?'
check "N3.1-f options keep their own parentheses" "f('feat-n3-1.md').asks[0].options.map(o => o.key + ': ' + o.text)" \
  '["a: the coordinator reads job 154665921638'"'"'s failed log and posts the failing test and error to #888, then re-dispatches. If it is a flake (an event wait timing out in `v2/web.pw.ts` booking), the next worker gives it its one infrastructure re-run. If it is deterministic, the next worker fixes it in the lane","b: Re-dispatch with `gh run view` (and `gh run rerun`) in the worker permissions, so the worker classifies and acts itself","c: The coordinator re-runs the failed shard once as an infrastructure re-run and re-dispatches to stamp if it is green"]'
check "N3.1-f recommendation names (b)" "(a => [a.recommended, a.recommendation])(f('feat-n3-1.md').asks[0])" \
  '["b","recommend (b), because every later CI red on every package hits the same wall, and (a) and (c) only move it"]'
check "N3.1-f decide-by and cost-of-waiting" "(a => [a.decideBy, a.costOfWaiting])(f('feat-n3-1.md').asks[0])" \
  '["next dispatch cycle","#873 stays unmerged while 14 of 15 checks are green, and so do the packages that depend on its screens"]'

check "N3.3 has two asks, 7 and 8" "f('feat-n3-3.md').asks.map(a => a.id)" '["N3.3-7","N3.3-8"]'
check "N3.3-7 question" "f('feat-n3-3.md').asks[0].question" 'The vk1-gate plain-date sites at `vk1-gate.pw.ts:223` and `:234` change with N3.3 (policy ids left out).'
check "N3.3-7 options" "f('feat-n3-3.md').asks[0].options.map(o => o.key + ': ' + o.text)" \
  '["a: the coordinator replaces the two entries on this branch with the en/fr `PLAIN DATE SITE` lines of the next run for `/compliance/evaluations/:supplierId` starting `[{\"kind\":\"cargo\"`","b: widen the lane to `packages/e2e/tests/program-k/vk1-gate.pw.ts` and paste those two lines on PR #886"]'
check "N3.3-7 recommendation (a), decide-by, cost" "(a => [a.recommended, a.recommendation, a.decideBy, a.costOfWaiting])(f('feat-n3-3.md').asks[0])" \
  '["a","(a)","next coordinator cycle","program-k stays red; no stamp"]'

check "N3.4-a options from (options: x | y | z)" "f('feat-n3-4.md').asks[0].options.map(o => o.key + ': ' + o.text)" \
  '["a: wait for #878 and #871 to merge, then re-cut this branch from `main` and relaunch","b: split N3.4 now into N3.4a — the six independent locations, launchable today — and N3.4b — exceptions assignment and rti.conditions scope, after #871 and N3.0 merge","c: relaunch on a branch based on both dependency branches, accepting a stacked PR"]'
check "N3.4-a question without the option list" "f('feat-n3-4.md').asks[0].question" 'How does N3.4 proceed?'
check "N3.4-a recommendation names the option it starts with (split)" "(a => [a.recommended, a.recommendation])(f('feat-n3-4.md').asks[0])" \
  '["b","split into N3.4a/N3.4b, since six of eight locations need neither dependency and N3.0 is itself blocked on a capability decision"]'
check "N3.4-a decide-by and cost-of-waiting" "(a => [a.decideBy, a.costOfWaiting])(f('feat-n3-4.md').asks[0])" \
  '["the next N3.4 dispatch","all eight walk locations stay `pending` in `uuid-inventory.json`, and VN3 (#877) cannot start"]'

check "VN3-1 question and options (Options: on its own line)" "(a => [a.question, a.options.map(o => o.key + ': ' + o.text)])(f('test-vn3-gate.md').asks[0])" \
  '["Re-dispatch VN3 once N3.0–N3.4 are merged, or re-cut it?",["a: hold VN3 until the five merges land","b: land the ratchet test now as a pending-count ceiling that only goes down (needs the issue rewritten)"]]'
check "VN3-1 recommendation, decide-by, cost" "(a => [a.recommended, a.recommendation, a.decideBy, a.costOfWaiting])(f('test-vn3-gate.md').asks[0])" \
  '["a","recommend (a) — the gate is defined as a post-merge check","N3.4 merge","nothing stalls besides closing #721 and the epic #738, which are already waiting on N3.x"]'

# --- C. options not parsed, notes -----------------------------------------------
check "N3.3-8 is parsed, with options null (none invented)" "(a => [a.parsed, a.options, a.recommended])(f('feat-n3-3.md').asks[1])" '[true,null,null]'
check "N3.3-8 keeps its recommendation, decide-by and cost" "(a => [a.recommendation, a.decideBy, a.costOfWaiting])(f('feat-n3-3.md').asks[1])" \
  '["copy, and paste","next coordinator cycle","visual and program-n stay red; no stamp"]'
check "N3.3-8 carries its raw text" "f('feat-n3-3.md').asks[1].raw.startsWith('N3.3-8: (N3.3-6 restated')" 'true'
check "VN3's operator note under the ask is a note, not an ask" "(b => [b.asks.length, b.notes.length, b.notes[0].slice(0, 22)])(f('test-vn3-gate.md'))" '[1,1,"Note for the operator:"]'
check "N3.1's later section is not read as part of the ask" "f('feat-n3-1.md').asks[0].raw.includes('Note on this commit')" 'false'

# --- D. not parsed ----------------------------------------------------------------
check "an ask with no recommendation, decide-by or cost is not parsed, raw kept" \
  "P.parseBlocker('# BLOCKER: X1 — y\n\n**Kind:** human-decision\n\n## The ask\n\nX1-a: what now? (a) this (b) that\n').asks" \
  '[{"id":"X1-a","parsed":false,"raw":"X1-a: what now? (a) this (b) that","reason":"no recommendation, decide-by and cost-of-waiting fields"}]'
check "an ask section with no ask in it is one not-parsed ask with its raw text" \
  "P.parseBlocker('# BLOCKER: X2 — y\n\n## The ask\n\nPlease decide something about the lane.\n').asks" \
  '[{"id":null,"parsed":false,"raw":"Please decide something about the lane.","reason":"no line of the form <id>: <question> : <recommendation> : decide-by <event> : cost-of-waiting <what>"}]'
check "a file with no ask section has no asks" "P.parseBlocker('# BLOCKER: X3 — y\n\n**Kind:** external\n').asks" '[]'
check "a single (a) with no (b) is not an option list" \
  "P.parseBlocker('# BLOCKER: X4 — y\n\n## The ask\n\nX4-a: do (a) only : (a) : decide-by now : cost-of-waiting none\n').asks[0].options" 'null'

finish
