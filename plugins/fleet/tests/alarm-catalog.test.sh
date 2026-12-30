#!/usr/bin/env bash
# The alarm catalog (J0.2, #547): src/alarm-catalog.js, the server's table of
# what each alarm code means, what to do, and how the queue treats it.
#
# What is proved:
#   A. coverage: every code in an alarm('<code>' call under src/*.js has a known
#      entry, and so does launch-<x> for every stage: '<x>' in src/launch.js and
#      src/install.js. The test scans the source itself.
#   B. in step with the UI table: ui/src/alarm-codes.js is read as text; for
#      every code in both, kind, meaning and action are equal; no code is in
#      the UI table only; the catalog-only codes are launch-tmux and
#      launch-contract-unreadable.
#   C. queue: false for exactly locked, wip-cap, no-movement, notice-failed.
#   D. recommended: ack, hold or null; null for exactly the decision codes; the
#      hold set is the one the package names.
#   E. scope: package, fleet or either, and it agrees with the alarm() calls
#      (an issue argument or none); every launch-<stage> code is package.
#   F. negative: an unknown code answers a generic entry with known: false and
#      does not throw, whatever the value.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

FLEET_DIR="$(cd .. && pwd -P)"
export FLEET_DIR

# chk <expression over the helpers below> — prints the value, a string as is and
# anything else as JSON; an error prints as "js error: ...", which no assertion
# expects.
chk() {
  node -e '
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const dir = process.env.FLEET_DIR;
const srcDir = path.join(dir, "src");
const read = f => fs.readFileSync(path.join(srcDir, f), "utf8");
const sources = () => fs.readdirSync(srcDir).filter(n => n.endsWith(".js"));
const catalog = () => require(path.join(srcDir, "alarm-catalog.js"));
const sorted = xs => [...new Set(xs)].sort();

// Every code in an alarm(<quote>code<quote> call under src/*.js.
const raised = () => sorted(sources().flatMap(f => [...read(f).matchAll(/\balarm\(\x27([^\x27]+)\x27/g)].map(m => m[1])));
// launch-<x> for every stage: <quote>x<quote> in launch.js and install.js.
const stages = () => sorted(["launch.js", "install.js"].flatMap(f => [...read(f).matchAll(/\bstage: \x27([^\x27]+)\x27/g)].map(m => "launch-" + m[1])));

// The UI table, read as text: the module is ESM with no imports, so its
// exports are dropped and the text is evaluated for ALARM_CODES.
const uiTable = () => {
  const text = fs.readFileSync(path.join(dir, "ui", "src", "alarm-codes.js"), "utf8").replace(/^export /gm, "");
  if (/^\s*import\s/m.test(text)) throw new Error("ui/src/alarm-codes.js has an import; this test reads it as text");
  return vm.runInNewContext(text + "\n;ALARM_CODES", {});
};

// The number of arguments of the call whose "(" is at text[open].
const argCount = (text, open) => {
  const stack = [")"];
  let args = 0, any = false;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i], top = stack[stack.length - 1];
    if (top === "\x27" || top === "\"") { if (c === "\\") i++; else if (c === top) stack.pop(); continue; }
    if (top === "`") { if (c === "\\") i++; else if (c === "`") stack.pop(); else if (c === "$" && text[i + 1] === "{") { stack.push("}"); i++; } continue; }
    if (c === top) { stack.pop(); if (!stack.length) return any ? args + 1 : 0; continue; }
    if (c === "\x27" || c === "\"" || c === "`") { stack.push(c); any = true; continue; }
    if (c === "(") stack.push(")"); else if (c === "[") stack.push("]"); else if (c === "{") stack.push("}");
    else if (c === "," && stack.length === 1) { args++; continue; }
    if (!/\s/.test(c)) any = true;
  }
  throw new Error("unclosed alarm( call");
};
// code -> package | fleet | either, from every alarm(<quote>code<quote>, ...) call: an
// issue argument (a third one) is package, none is fleet.
const scannedScopes = () => {
  const seen = {};
  for (const f of sources()) {
    const text = read(f);
    for (const m of text.matchAll(/\balarm\(\x27([^\x27]+)\x27/g)) {
      const n = argCount(text, m.index + "alarm".length);
      (seen[m[1]] = seen[m[1]] || new Set()).add(n >= 3 ? "package" : "fleet");
    }
  }
  return Object.fromEntries(Object.entries(seen).map(([c, s]) => [c, s.size === 2 ? "either" : [...s][0]]));
};

let v;
try { v = eval(process.argv[1]); } catch (e) { v = "js error: " + e.message; }
console.log(typeof v === "string" ? v : JSON.stringify(v));
' "$1"
}

# --- A. coverage -------------------------------------------------------------------------
assert_eq 'true' "$(chk 'raised().length > 30 && raised().includes("latched") && raised().includes("escalation-cap")')" "A: the scan finds the alarm() codes in src/*.js"
assert_eq 'true' "$(chk 'stages().length > 20 && stages().includes("launch-tmux") && stages().includes("launch-base-ref")')" "A: the scan finds the launch stages in launch.js and install.js"
assert_eq '[]' "$(chk 'raised().filter(c => catalog().entryOf(c).known !== true)')" "A: every code in an alarm() call has a known entry"
assert_eq '[]' "$(chk 'stages().filter(c => catalog().entryOf(c).known !== true)')" "A: every launch-<stage> has a known entry"
assert_eq '[]' "$(chk '[...raised(), ...stages()].filter(c => !catalog().CODES.includes(c))')" "A: CODES lists every one of them"
assert_eq 'true' "$(chk '(c => c.CODES.length === new Set(c.CODES).size && c.CODES.every(x => c.entryOf(x).known === true && c.entryOf(x).code === x))(catalog())')" "A: every code in CODES answers its own known entry, once"
assert_eq '["action","code","kind","known","meaning","queue","recommended","scope"]' "$(chk 'Object.keys(catalog().entryOf("latched")).sort()')" "A: an entry has code, kind, meaning, action, queue, scope, recommended, known"

# --- B. in step with the UI table --------------------------------------------------------
assert_eq 'true' "$(chk 'Object.keys(uiTable()).length >= 79')" "B: the UI table is read, with its entries"
assert_eq '[]' "$(chk 'Object.keys(uiTable()).filter(c => !catalog().CODES.includes(c))')" "B: no code is in the UI table and not in the catalog"
assert_eq '["launch-contract-unreadable","launch-tmux"]' "$(chk '(u => catalog().CODES.filter(c => !Object.hasOwn(u, c)).sort())(uiTable())')" "B: the catalog-only codes are launch-tmux and launch-contract-unreadable"
for field in kind meaning action; do
  assert_eq '[]' "$(chk "(u => Object.keys(u).filter(c => catalog().entryOf(c).$field !== u[c].$field))(uiTable())")" "B: $field equals the UI table's for every code in both"
done
assert_eq '[]' "$(chk 'catalog().CODES.filter(c => (e => !["halt", "decision", "fix"].includes(e.kind) || typeof e.meaning !== "string" || !e.meaning || typeof e.action !== "string" || !e.action)(catalog().entryOf(c)))')" "B: every entry has a kind of halt, decision or fix, a meaning and an action"
assert_eq 'fix fix' "$(chk '["launch-tmux", "launch-contract-unreadable"].map(c => catalog().entryOf(c).kind).join(" ")')" "B: the two catalog-only codes need a fix"

# --- C. queue ----------------------------------------------------------------------------
assert_eq '["locked","no-movement","notice-failed","wip-cap"]' "$(chk 'catalog().CODES.filter(c => catalog().entryOf(c).queue === false).sort()')" "C: queue is false for exactly locked, wip-cap, no-movement, notice-failed"
assert_eq '[]' "$(chk 'catalog().CODES.filter(c => typeof catalog().entryOf(c).queue !== "boolean")')" "C: queue is a boolean on every entry"
assert_eq 'true' "$(chk 'catalog().entryOf("latched").queue')" "C: latched is queued"

# --- D. recommended ----------------------------------------------------------------------
assert_eq '[]' "$(chk 'catalog().CODES.filter(c => !["ack", "hold", null].includes(catalog().entryOf(c).recommended))')" "D: recommended is ack, hold or null"
assert_eq '["blocker-overdue","escalation-cap","label-foreign-actor","latched","no-progress"]' "$(chk 'catalog().CODES.filter(c => catalog().entryOf(c).recommended === null).sort()')" "D: recommended is null for exactly the decision codes"
assert_eq '[]' "$(chk '(d => catalog().CODES.filter(c => (catalog().entryOf(c).recommended === null) !== d.includes(c)))(require(path.join(srcDir, "unblock.js")).DECISION_CODES)')" "D: and they are unblock.js's DECISION_CODES"
HOLD='["launch-ci-check-failed","launch-ci-disabled","launch-ci-stale","launch-claim","launch-hooks-missing","launch-identity-missing","launch-identity-unreadable","launch-plugin-missing","launch-push","launch-standards-invalid","launch-standards-missing","launch-standards-unreadable","launch-trust","unlaunchable","worker-vanished-repeat"]'
assert_eq "$HOLD" "$(chk 'catalog().CODES.filter(c => catalog().entryOf(c).recommended === "hold").sort()')" "D: hold is the set the package names"
assert_eq '[]' "$(chk 'catalog().CODES.filter(c => (e => e.recommended === "hold" && e.scope !== "package")(catalog().entryOf(c)))')" "D: every hold code is package-scoped"
assert_eq 'ack ack ack ack ack' "$(chk '["sync-failed", "worker-vanished", "verify-unreachable", "review-timeout", "launch-fetch"].map(c => catalog().entryOf(c).recommended).join(" ")')" "D: a failed read, a vanished worker, a timeout recommend ack"

# --- E. scope ----------------------------------------------------------------------------
assert_eq '[]' "$(chk 'catalog().CODES.filter(c => !["package", "fleet", "either"].includes(catalog().entryOf(c).scope))')" "E: scope is package, fleet or either"
assert_eq 'true' "$(chk 'Object.keys(scannedScopes()).length > 30')" "E: the scan reads the alarm() calls' arguments"
assert_eq 'fleet package either either' "$(chk '(s => [s.locked, s["escalation-cap"], s["notice-failed"], s["decision-policy-failed"]].join(" "))(scannedScopes())')" "E: the scan tells a call with an issue from one without"
assert_eq '[]' "$(chk '(s => Object.keys(s).filter(c => catalog().entryOf(c).scope !== s[c]).map(c => c + ": catalog " + catalog().entryOf(c).scope + ", calls " + s[c]))(scannedScopes())')" "E: scope agrees with every alarm() call"
assert_eq '[]' "$(chk 'catalog().CODES.filter(c => c.startsWith("launch-") && catalog().entryOf(c).scope !== "package")')" "E: every launch-<stage> code is package-scoped"
assert_eq 'package' "$(chk 'catalog().entryOf("worker-vanished-repeat").scope')" "E: worker-vanished-repeat is package-scoped"

# --- F. negative: an unknown code --------------------------------------------------------
assert_eq '{"code":"no-such-code","kind":"fix","queue":true,"scope":"either","recommended":"ack","known":false}' "$(chk '(e => ({ code: e.code, kind: e.kind, queue: e.queue, scope: e.scope, recommended: e.recommended, known: e.known }))(catalog().entryOf("no-such-code"))')" "F: an unknown code answers a generic fix entry with known: false"
assert_eq 'true' "$(chk '(e => typeof e.meaning === "string" && e.meaning.length > 0 && typeof e.action === "string" && e.action.length > 0)(catalog().entryOf("no-such-code"))')" "F: the generic entry has a meaning and an action"
assert_eq 'false false false false false false' "$(chk '[undefined, null, 7, "", "toString", "__proto__"].map(c => catalog().entryOf(c).known).join(" ")')" "F: no value throws, and an Object.prototype name is not a code"
assert_eq 'false' "$(chk 'catalog().CODES.includes("no-such-code")')" "F: an unknown code is not in CODES"

finish
