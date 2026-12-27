#!/usr/bin/env bash
# Fixture test for check-standards.js (S0.1).
#
# Each fixture under fixtures/standards/ is one JSON file:
#   files     the repo's tracked file list
#   manifest  the .claude/standards.json to validate
#   expect    (invalid-* and warn-*) the defect or warning stderr must carry
#   settings  (optional) the .claude/settings.json to track: a string is written
#             as-is, anything else as JSON. Absent: no settings file.
#
# Every fixture is materialized as a throwaway git repo — the listed files are
# created and `git add`ed, the manifest is written to .claude/standards.json,
# and `settings`, when present, to .claude/settings.json —
# and the CLI is run against it, so the file list comes from `git ls-files`
# exactly as it does for a real target.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SCRIPT="$(cd ../scripts && pwd -P)/check-standards.js"
FIX="$(pwd -P)/fixtures/standards"
MANIFEST=.claude/standards.json
assert_file "$SCRIPT" "check-standards.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

git_q() { git -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }

# field <fixture.json> <node expression over `d`>
field() { node -e '
  const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const v = eval(process.argv[2]);
  process.stdout.write(v === undefined ? "" : String(v));
' "$1" "$2"; }

# materialize <fixture.json> <dir> — a git repo with the fixture's files tracked
# and its manifest written (and tracked) at .claude/standards.json.
materialize() {
  local fx=$1 dir=$2
  mkdir -p "$dir"
  git_q init -q "$dir"
  node -e '
    const fs = require("fs"), path = require("path");
    const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const root = process.argv[2];
    for (const f of d.files) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), "# " + f + "\n");
    }
    fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(root, ".claude/standards.json"), JSON.stringify(d.manifest, null, 2) + "\n");
    if (d.settings !== undefined) {
      const s = typeof d.settings === "string" ? d.settings : JSON.stringify(d.settings, null, 2) + "\n";
      fs.writeFileSync(path.join(root, ".claude/settings.json"), s);
    }
  ' "$fx" "$dir"
  git_q -C "$dir" add -A
}

# every line of <text> must start with <prefix>
all_lines_start() {
  local text=$1 prefix=$2 line
  while IFS= read -r line; do
    case "$line" in "$prefix"*) ;; *) return 1 ;; esac
  done <<< "$text"
  return 0
}

# --- the valid fixture --------------------------------------------------------
materialize "$FIX/valid.json" "$TMP/valid"
node "$SCRIPT" --root "$TMP/valid" > "$TMP/valid.out" 2> "$TMP/valid.err"
assert_eq 0 "$?" "valid: exits 0"
assert_empty "$(cat "$TMP/valid.err")" "valid: nothing on stderr"
assert_empty "$(cat "$TMP/valid.out")" "valid: nothing on stdout without --json"

node "$SCRIPT" --root "$TMP/valid" --json > "$TMP/valid.json" 2> "$TMP/valid.err"
assert_eq 0 "$?" "valid --json: exits 0"
assert_eq 1 "$(field "$TMP/valid.json" 'd.version')" "valid --json: prints parseable JSON with version 1"
assert_eq "version,checks,rules,preamble,plugins,review" "$(field "$TMP/valid.json" 'Object.keys(d).join()')" \
  "valid --json: top-level keys in canonical order"
assert_eq "doc,paths,check" "$(field "$TMP/valid.json" 'Object.keys(d.rules[1]).join()')" \
  "valid --json: rule keys in canonical order"
assert_eq "null" "$(field "$TMP/valid.json" 'JSON.stringify(d.rules[1].paths)')" \
  "valid --json: a rule with no paths normalizes to paths null"
assert_eq "lint,type-check,test" "$(field "$TMP/valid.json" 'd.checks.map(c => c.name).join()')" \
  "valid --json: checks kept in manifest order"

# An explicit manifest argument, relative to --root, reads the same file.
node "$SCRIPT" --root "$TMP/valid" "$MANIFEST" > /dev/null 2>&1
assert_eq 0 "$?" "valid: an explicit manifest path is accepted"

# --- a minimal manifest normalizes the optional fields ------------------------
mkdir -p "$TMP/minimal"
git_q init -q "$TMP/minimal"
mkdir -p "$TMP/minimal/.claude"
printf '{"version":1,"checks":[{"name":"test","command":"make test"}],"rules":[]}\n' > "$TMP/minimal/$MANIFEST"
node "$SCRIPT" --root "$TMP/minimal" --json > "$TMP/minimal.json" 2> "$TMP/minimal.err"
assert_eq 0 "$?" "minimal: an empty rules array is valid"
assert_eq "null" "$(field "$TMP/minimal.json" 'JSON.stringify(d.preamble)')" "minimal: absent preamble normalizes to null"
assert_eq "[]" "$(field "$TMP/minimal.json" 'JSON.stringify(d.plugins)')" "minimal: absent plugins normalizes to []"
assert_eq "null" "$(field "$TMP/minimal.json" 'JSON.stringify(d.review)')" "minimal: absent review normalizes to null"
assert_eq '[{"name":"test","command":"make test","when":"pr"}]' "$(field "$TMP/minimal.json" 'JSON.stringify(d.checks)')" \
  "minimal: absent checks[].when normalizes to pr"

# --- checks[].when: "pr" or "merge" (Q0.3) ------------------------------------
materialize "$FIX/valid-when.json" "$TMP/when"
node "$SCRIPT" --root "$TMP/when" --json > "$TMP/when.json" 2> "$TMP/when.err"
assert_eq 0 "$?" "when: \"merge\" and \"pr\" validate"
assert_empty "$(cat "$TMP/when.err")" "when: nothing on stderr"
assert_eq "lint:pr,unit:pr,e2e:merge" "$(field "$TMP/when.json" 'd.checks.map(c => c.name + ":" + c.when).join()')" \
  "when --json: each check carries when, absent read as pr"
assert_eq "name,command,when" "$(field "$TMP/when.json" 'Object.keys(d.checks[2]).join()')" \
  "when --json: check keys in canonical order"

out=$(node -e '
  const { validateStandards } = require(process.argv[1]);
  const m = (when) => JSON.stringify({ version: 1, checks: [{ name: "t", command: "x", when }], rules: [] });
  const cases = [
    ["pr"],
    ["merge"],
    ["nightly", "checks[0].when: \"nightly\" must be \"pr\" or \"merge\""],
    ["all", "checks[0].when: \"all\" must be \"pr\" or \"merge\""],
    ["PR", "checks[0].when: \"PR\" must be \"pr\" or \"merge\""],
    ["", "checks[0].when: \"\" must be \"pr\" or \"merge\""],
    [null, "checks[0].when: null must be \"pr\" or \"merge\""],
    [1, "checks[0].when: 1 must be \"pr\" or \"merge\""],
  ];
  const bad = [];
  for (const [when, ...want] of cases) {
    const r = validateStandards({ text: m(when), files: [] });
    if (r.ok !== (want.length === 0) || JSON.stringify(r.defects) !== JSON.stringify(want)) {
      bad.push(`${JSON.stringify(when)} -> ${JSON.stringify(r.defects)}`);
    }
    if (r.ok && r.manifest.checks[0].when !== when) bad.push(`${JSON.stringify(when)} normalized to ${r.manifest.checks[0].when}`);
  }
  process.stdout.write(bad.length ? bad.join("; ") : "ok");
' "$SCRIPT" 2>&1)
assert_eq "ok" "$out" "when: pr and merge pass; every other value is named against checks[<i>].when"

# --- the review policy --------------------------------------------------------
mkdir -p "$TMP/review/.claude"
git_q init -q "$TMP/review"
printf '{"version":1,"checks":[{"name":"test","command":"make test"}],"rules":[],"review":{"passes":3}}\n' \
  > "$TMP/review/$MANIFEST"
node "$SCRIPT" --root "$TMP/review" --json > "$TMP/review.json" 2> "$TMP/review.err"
assert_eq 0 "$?" "review: a policy within bounds is valid"
assert_empty "$(cat "$TMP/review.err")" "review: nothing on stderr"
assert_eq '{"passes":3}' "$(field "$TMP/review.json" 'JSON.stringify(d.review)')" \
  "review: normalized to its one key"

printf '{"version":1,"checks":[{"name":"test","command":"make test"}],"rules":[],"review":{"passes":0}}\n' \
  > "$TMP/review/$MANIFEST"
node "$SCRIPT" --root "$TMP/review" --json > "$TMP/review.out" 2> "$TMP/review.err"
assert_eq 2 "$?" "review: passes below 1 exits 2"
assert_eq "standards: $MANIFEST: review.passes: 0 must be >= 1" "$(cat "$TMP/review.err")" \
  "review: the CLI names the defect, one line"
assert_empty "$(cat "$TMP/review.out")" "review: --json prints nothing on failure"

# Each value outside the bounds is its own named defect; null is the same as absent.
out=$(node -e '
  const { validateStandards } = require(process.argv[1]);
  const cases = [
    [{ passes: 1 }],
    [{ passes: 5 }],
    [null],
    [2, "review: must be null or an object with one integer key, passes"],
    [[], "review: must be null or an object with one integer key, passes"],
    [{ passes: 2, extra: 1 }, "review.extra: unknown key"],
    [{ passes: 2, families: 1 }, "review.families: unknown key"],
    [{}, "review.passes: must be an integer >= 1"],
    [{ passes: "2" }, "review.passes: must be an integer >= 1"],
    [{ passes: 1.5 }, "review.passes: must be an integer >= 1"],
    [{ passes: 0 }, "review.passes: 0 must be >= 1"],
    [{ passes: -1 }, "review.passes: -1 must be >= 1"],
  ];
  const bad = [];
  for (const [review, ...want] of cases) {
    const m = { version: 1, checks: [{ name: "t", command: "x" }], rules: [], review };
    const r = validateStandards({ text: JSON.stringify(m), files: [] });
    if (r.ok !== (want.length === 0) || JSON.stringify(r.defects) !== JSON.stringify(want)) {
      bad.push(`${JSON.stringify(review)} -> ${JSON.stringify(r.defects)}`);
    }
    if (r.ok && r.manifest.review !== null && JSON.stringify(r.manifest.review) !== JSON.stringify(review)) {
      bad.push(`${JSON.stringify(review)} normalized to ${JSON.stringify(r.manifest.review)}`);
    }
  }
  process.stdout.write(bad.length ? bad.join("; ") : "ok");
' "$SCRIPT" 2>&1)
assert_eq "ok" "$out" "review: every value outside the bounds is named, and null and in-bounds values pass"

# --- the check: null warning --------------------------------------------------
fx="$FIX/warn-null-check.json"
materialize "$fx" "$TMP/warn"
node "$SCRIPT" --root "$TMP/warn" > "$TMP/warn.out" 2> "$TMP/warn.err"
assert_eq 0 "$?" "warn-null-check: exit stays 0"
assert_eq "$(field "$fx" 'd.expect')" "$(cat "$TMP/warn.err")" "warn-null-check: the warning is the one stderr line"

# --- every invalid fixture ----------------------------------------------------
n_invalid=0
for fx in "$FIX"/invalid-*.json; do
  n_invalid=$((n_invalid + 1))
  name=$(basename "$fx" .json)
  materialize "$fx" "$TMP/$name"
  node "$SCRIPT" --root "$TMP/$name" --json > "$TMP/$name.out" 2> "$TMP/$name.err"
  rc=$?
  err=$(cat "$TMP/$name.err")
  assert_eq 2 "$rc" "$name: exits 2"
  assert_eq "standards: $MANIFEST: $(field "$fx" 'd.expect')" "$err" "$name: stderr is exactly its defect, one line"
  assert_empty "$(cat "$TMP/$name.out")" "$name: --json prints nothing on failure"
done
assert_eq 20 "$n_invalid" "all twenty invalid fixtures were found (unknown key at four levels, five plugin enablement, one when)"

# --- declared plugins must be enabled in tracked .claude/settings.json --------
fx="$FIX/valid-plugin-enabled.json"
materialize "$fx" "$TMP/penabled"
node "$SCRIPT" --root "$TMP/penabled" > "$TMP/penabled.out" 2> "$TMP/penabled.err"
assert_eq 0 "$?" "valid-plugin-enabled: exits 0"
assert_empty "$(cat "$TMP/penabled.err")" "valid-plugin-enabled: nothing on stderr"
node "$SCRIPT" --root "$TMP/penabled" --json > "$TMP/penabled.json" 2> /dev/null
assert_eq '[{"name":"example-plugin","marketplace":"example"}]' "$(field "$TMP/penabled.json" 'JSON.stringify(d.plugins)')" \
  "valid-plugin-enabled --json: plugins normalized to name, marketplace"

# The same settings on disk but untracked: not read, so the plugin is not enabled.
git_q -C "$TMP/penabled" rm -q --cached .claude/settings.json
assert_file "$TMP/penabled/.claude/settings.json" "untracked settings: the file is still on disk"
node "$SCRIPT" --root "$TMP/penabled" > /dev/null 2> "$TMP/puntracked.err"
assert_eq 2 "$?" "untracked settings: exits 2"
assert_eq "standards: $MANIFEST: plugins[0]: example-plugin@example is not enabled in .claude/settings.json" \
  "$(cat "$TMP/puntracked.err")" "untracked settings: names the plugin, one line"

# No plugins: the settings file is not read, so a tracked non-JSON one is no defect.
mkdir -p "$TMP/noplugins/.claude"
git_q init -q "$TMP/noplugins"
printf '{"version":1,"checks":[{"name":"test","command":"make test"}],"rules":[],"plugins":[]}\n' > "$TMP/noplugins/$MANIFEST"
printf 'not json {\n' > "$TMP/noplugins/.claude/settings.json"
git_q -C "$TMP/noplugins" add -A
node "$SCRIPT" --root "$TMP/noplugins" > /dev/null 2> "$TMP/noplugins.err"
assert_eq 0 "$?" "no plugins: a tracked non-JSON settings file is not read, exits 0"
assert_empty "$(cat "$TMP/noplugins.err")" "no plugins: nothing on stderr"

# The module: settings undefined skips the check; null, objects and non-objects are judged.
out=$(node -e '
  const { validateStandards } = require(process.argv[1]);
  const m = (plugins) => JSON.stringify({ version: 1, checks: [{ name: "t", command: "x" }], rules: [], plugins });
  const one = [{ name: "p", marketplace: "m" }];
  const two = [{ name: "p", marketplace: "m" }, { name: "q", marketplace: "m" }];
  const off = (i, k) => `plugins[${i}]: ${k} is not enabled in .claude/settings.json`;
  const cases = [
    [one, undefined],
    [one, null, off(0, "p@m")],
    [two, null, off(0, "p@m"), off(1, "q@m")],
    [two, JSON.stringify({ enabledPlugins: { "p@m": true } }), off(1, "q@m")],
    [two, JSON.stringify({ enabledPlugins: { "p@m": true, "q@m": true } })],
    [one, JSON.stringify({ enabledPlugins: { "p@m": "true" } }), off(0, "p@m")],
    [one, JSON.stringify({ enabledPlugins: { "p@m": 1 } }), off(0, "p@m")],
    [one, JSON.stringify({ enabledPlugins: ["p@m"] }), off(0, "p@m")],
    [one, JSON.stringify({}), off(0, "p@m")],
    [one, "[]", ".claude/settings.json: not a JSON object"],
    [one, "null", ".claude/settings.json: not a JSON object"],
    [one, "3", ".claude/settings.json: not a JSON object"],
    [one, "", ".claude/settings.json: not valid JSON: Unexpected end of JSON input"],
    [[], null],
    [[], "not json {"],
    [undefined, null],
  ];
  const bad = [];
  for (const [plugins, settings, ...want] of cases) {
    const r = validateStandards({ text: m(plugins), files: [], settings });
    if (r.ok !== (want.length === 0) || JSON.stringify(r.defects) !== JSON.stringify(want)) {
      bad.push(`${JSON.stringify(plugins)} + ${JSON.stringify(settings)} -> ${JSON.stringify(r.defects)}`);
    }
  }
  process.stdout.write(bad.length ? bad.join("; ") : "ok");
' "$SCRIPT" 2>&1)
assert_eq "ok" "$out" "validateStandards: settings undefined skips; null, absent, false and non-true values are named"

# Without `settings`, every fixture validates as it did before the check existed:
# the enablement fixtures pass, and every other one gives exactly its own defect.
out=$(node -e '
  const fs = require("fs"), path = require("path");
  const { validateStandards } = require(process.argv[1]);
  const dir = process.argv[2];
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const r = validateStandards({ text: JSON.stringify(d.manifest), files: d.files });
    const enablement = /^invalid-(plugin-|settings-)/.test(f);
    const want = f.startsWith("invalid-") && !enablement ? [d.expect] : [];
    if (JSON.stringify(r.defects) !== JSON.stringify(want)) bad.push(`${f} -> ${JSON.stringify(r.defects)}`);
  }
  process.stdout.write(bad.length ? bad.join("; ") : "ok");
' "$SCRIPT" "$FIX" 2>&1)
assert_eq "ok" "$out" "validateStandards without settings: every fixture gives its pre-check result"

# --- several defects: one line each, all in the standards: <path>: shape -------
mkdir -p "$TMP/multi/.claude"
git_q init -q "$TMP/multi"
printf '{"version":"1","checks":[{"name":"a","command":""},{"name":"a","command":"x","extra":1}],"rules":[{"doc":"NOPE.md","check":"zz"}],"plugins":[{"name":"p","marketplace":"bad market"}],"stray":true}\n' \
  > "$TMP/multi/$MANIFEST"
node "$SCRIPT" --root "$TMP/multi" > /dev/null 2> "$TMP/multi.err"
assert_eq 2 "$?" "multi: exits 2"
err=$(cat "$TMP/multi.err")
assert_eq 8 "$(printf '%s\n' "$err" | wc -l | tr -d ' ')" "multi: one stderr line per defect (8 defects)"
if all_lines_start "$err" "standards: $MANIFEST: "; then _pass "multi: every line is shaped standards: <path>: <defect>"
else _fail "multi: every line is shaped standards: <path>: <defect>" "$err"; fi
for d in 'version: must be the integer 1' 'checks[0].command: must be a non-empty string' \
         'checks[1].name: "a" is not unique' 'checks[1].extra: unknown key' \
         'rules[0].doc: "NOPE.md" is not a tracked file' 'rules[0].check: "zz" names no check' \
         'plugins[0].marketplace: "bad market" must match ^[A-Za-z0-9_.-]+$' 'stray: unknown key'; do
  assert_contains "$err" "standards: $MANIFEST: $d" "multi: names [$d]"
done

# --- missing and unparsable files ---------------------------------------------
mkdir -p "$TMP/missing"
git_q init -q "$TMP/missing"
node "$SCRIPT" --root "$TMP/missing" > /dev/null 2> "$TMP/missing.err"
assert_eq 2 "$?" "missing manifest: exits 2"
assert_eq "standards: $MANIFEST: file not found" "$(cat "$TMP/missing.err")" "missing manifest: names the missing file"

mkdir -p "$TMP/broken/.claude"
git_q init -q "$TMP/broken"
printf '{"version": 1,\n' > "$TMP/broken/$MANIFEST"
node "$SCRIPT" --root "$TMP/broken" > /dev/null 2> "$TMP/broken.err"
assert_eq 2 "$?" "unparsable manifest: exits 2"
err=$(cat "$TMP/broken.err")
assert_contains "$err" "standards: $MANIFEST: not valid JSON" "unparsable manifest: names the unparsable file"
assert_eq 1 "$(printf '%s\n' "$err" | wc -l | tr -d ' ')" "unparsable manifest: one stderr line"

# --- validateFile against a committed and an untracked manifest ---------------
repo="$TMP/vf"
materialize "$FIX/valid.json" "$repo"
git_q -C "$repo" commit -q -m fixture
out=$(node -e '
  const { validateFile } = require(process.argv[1]);
  const r = validateFile(process.argv[2]);
  process.stdout.write(JSON.stringify({ ok: r.ok, defects: r.defects, warnings: r.warnings, v: r.manifest && r.manifest.version }));
' "$SCRIPT" "$repo")
assert_eq '{"ok":true,"defects":[],"warnings":[],"v":1}' "$out" "validateFile: committed manifest is valid"
node "$SCRIPT" --root "$repo" > /dev/null 2>&1
assert_eq 0 "$?" "validateFile repo: CLI exits 0 with the manifest committed"

# Untrack the manifest and add a rule whose doc exists on disk but is not tracked.
git_q -C "$repo" rm -q --cached "$MANIFEST"
printf '# untracked\n' > "$repo/UNTRACKED.md"
node -e '
  const fs = require("fs"), p = process.argv[1];
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.rules.push({ doc: "UNTRACKED.md", check: "lint" });
  fs.writeFileSync(p, JSON.stringify(m, null, 2) + "\n");
' "$repo/$MANIFEST"
assert_eq "" "$(git -C "$repo" ls-files -- "$MANIFEST" UNTRACKED.md)" "validateFile repo: manifest and new doc are untracked"
out=$(node -e '
  const { validateFile } = require(process.argv[1]);
  const r = validateFile(process.argv[2]);
  process.stdout.write(JSON.stringify({ ok: r.ok, defects: r.defects, n: r.manifest ? r.manifest.rules.length : -1 }));
' "$SCRIPT" "$repo")
assert_eq '{"ok":false,"defects":["rules[3].doc: \"UNTRACKED.md\" is not a tracked file"],"n":4}' "$out" \
  "validateFile: an untracked manifest is still read, and its doc is judged against tracked files only"
node "$SCRIPT" --root "$repo" > /dev/null 2> "$TMP/vf.err"
assert_eq 2 "$?" "validateFile repo: CLI exits 2 for the untracked doc"
assert_eq "standards: $MANIFEST: rules[3].doc: \"UNTRACKED.md\" is not a tracked file" "$(cat "$TMP/vf.err")" \
  "validateFile repo: CLI names the untracked doc"

# A root that is not a git repo has no tracked file list: refused, named.
mkdir -p "$TMP/nogit/.claude"
printf '{"version":1,"checks":[{"name":"test","command":"make test"}],"rules":[]}\n' > "$TMP/nogit/$MANIFEST"
GIT_CEILING_DIRECTORIES="$TMP" node "$SCRIPT" --root "$TMP/nogit" > /dev/null 2> "$TMP/nogit.err"
assert_eq 2 "$?" "not a git repo: exits 2"
assert_contains "$(cat "$TMP/nogit.err")" "standards: $MANIFEST: cannot list tracked files" "not a git repo: says why"

# --- validateStandards is pure: text and files in, result out -----------------
out=$(node -e '
  const { validateStandards } = require(process.argv[1]);
  const files = ["a/b/c.js", "top.js", "D.md"];
  const text = JSON.stringify({ version: 1, checks: [{ name: "t", command: "x" }], rules: [
    { doc: "D.md", paths: ["a/*.js"], check: "t" },
    { doc: "D.md", paths: ["**/c.js", "*.js", "a/**"], check: null },
  ] });
  const r = validateStandards({ text, files });
  process.stdout.write(JSON.stringify({ ok: r.ok, defects: r.defects, warnings: r.warnings }));
' "$SCRIPT")
assert_eq '{"ok":false,"defects":["rules[0].paths[0]: \"a/*.js\" matches no tracked file"],"warnings":["D.md: rule has no check"]}' \
  "$out" "validateStandards: * stays within one segment, ** spans any depth, warnings returned"

out=$(node -e '
  const { validateStandards } = require(process.argv[1]);
  const r = validateStandards({ text: "[]", files: [] });
  process.stdout.write(JSON.stringify({ ok: r.ok, manifest: r.manifest, defects: r.defects }));
' "$SCRIPT")
assert_eq '{"ok":false,"manifest":null,"defects":["manifest: must be a JSON object"]}' "$out" \
  "validateStandards: a non-object manifest is a defect and yields no manifest"

out=$(node -e '
  const fs = require("fs");
  const { validateStandards } = require(process.argv[1]);
  const files = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).files;
  const r = validateStandards({ text: fs.readFileSync(process.argv[3], "utf8"), files });
  process.stdout.write(JSON.stringify({ ok: r.ok, defects: r.defects }));
' "$SCRIPT" "$FIX/valid.json" "$TMP/valid.json")
assert_eq '{"ok":true,"defects":[]}' "$out" "validateStandards: the normalized manifest is itself valid"

finish
