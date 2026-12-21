#!/usr/bin/env bash
# Fixture test for src/epic-body.js (T0.4): the fleet-owned checklist lines and
# regions of an epic body (T-D1, T-D2, T-D5, T-D6, T-D7), as a pure function.
#
# Fixtures (tests/fixtures/epic-body/):
#   epic-445.md  the #445 body at close (gh issue view 445 --json body); no markers
#   epic-460.md  the #460 body, which quotes the markers inline and has both regions
#   edge.md      checklist look-alikes, markers with trailing whitespace, inline mentions
#   config.json  a config whose ntfy server, topic, uiUrl and tokenEnv are sentinels
#
# The assertions run in node; each prints "ok<TAB>label" or
# "FAIL<TAB>label<TAB>detail", and this script tallies them through lib.sh.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SRC="$(cd .. && pwd -P)/src/epic-body.js"
FIX="$(pwd -P)/fixtures/epic-body"
assert_file "$SRC" "epic-body.js exists"

OUT=$(SENTINEL_TOKEN_ENV=sentinel-token-value SRC="$SRC" FIX="$FIX" node - <<'JS' 2>&1
const fs = require('fs');
const path = require('path');
const eb = require(process.env.SRC);
const FIX = process.env.FIX;
const read = f => fs.readFileSync(path.join(FIX, f), 'utf8');
const say = (ok, label, detail) => console.log(ok ? `ok\t${label}` : `FAIL\t${label}\t${detail || ''}`);
const eq = (want, got, label) => {
  const a = JSON.stringify(want), b = JSON.stringify(got);
  say(a === b, label, `expected ${a}, got ${b}`);
};
const crlf = s => s.replace(/\r?\n/g, '\r\n');

const B445 = read('epic-445.md');
const B460 = read('epic-460.md');
const EDGE = read('edge.md');
const CFG = JSON.parse(read('config.json'));

// mask(body): the body with every fleet-owned place blanked, written apart from
// the module so the comparison does not share its parser. A checklist box
// "- [ ] #" / "- [x] #" at a line start becomes "- [?] #"; the lines between a
// whole-line start marker and the next whole-line end marker become one token.
function mask(body) {
  const lines = body.split('\n');
  const out = [];
  let inside = null;
  for (const line of lines) {
    const m = /^<!-- (\/?)fleet:(progress|settings) -->[ \t]*\r?$/.exec(line);
    if (m && !m[1] && !inside) { inside = m[2]; out.push(line, `<<${m[2]}>>`); continue; }
    if (m && m[1] && inside === m[2]) { inside = null; out.push(line); continue; }
    if (inside) continue;
    out.push(line.replace(/^- \[[ x]\] #/, '- [?] #'));
  }
  return out.join('\n');
}
const regionOf = (body, name) => {
  const lines = body.split('\n');
  const s = lines.findIndex(l => new RegExp(`^<!-- fleet:${name} -->[ \\t]*\\r?$`).test(l));
  const e = lines.findIndex((l, i) => i > s && new RegExp(`^<!-- /fleet:${name} -->[ \\t]*\\r?$`).test(l));
  return lines.slice(s + 1, e);
};
const checked = body => body.split('\n').filter(l => /^- \[x\] #\d+ /.test(l)).map(l => +/#(\d+)/.exec(l)[1]);

const AT = '2026-12-21T09:05:59.000Z';
const FACTS = {
  merged: [461, 463],
  progress: [
    { key: 'c-20261221-0905', at: AT, text: 'fleet cycle c-20261221-0905: MOVEMENT T0.1 pr:470; streak=0' },
    { key: 'resume@2026-12-21T09:10:00Z', at: '2026-12-21T09:10:00Z', text: 'resumed: owner cleared the latch' },
  ],
  config: CFG,
};

// --- checkMerged -------------------------------------------------------------
{
  const r = eb.checkMerged(B445, [449]);
  eq([446, 447, 448, 449], checked(r.body), '#445 at close: merging #449 checks its line and leaves #446-#448 checked');
  eq([{ type: 'check', issue: 449 }], r.changes, 'one check change is reported');
  eq(mask(B445), mask(r.body), '#445: every byte outside the checklist boxes is equal');
  const diff = B445.split('\n').map((l, i) => [l, r.body.split('\n')[i]]).filter(([a, b]) => a !== b);
  eq([['- [ ] #449 · N0.4 `fleet attach <package>` and the docs for notices and tmux workers', '- [x] #449 · N0.4 `fleet attach <package>` and the docs for notices and tmux workers']], diff, '#445: the only changed line is #449, and only its box');
}
{
  const r = eb.checkMerged(B445, [446, 447, 448]);
  eq(B445, r.body, 'an already-checked line is untouched (merging #446-#448 again changes nothing)');
  eq([], r.changes, '... and reports no change');
}
{
  const r = eb.checkMerged(EDGE, new Set([446]));
  const lines = r.body.split('\n');
  eq('- [ ] #44 · forty-four, a prefix of 446', lines[2], '- [ ] #44 · is untouched when #446 merges');
  eq('- [x] #446 · four-four-six', lines[3], '#446 is checked');
  eq('- [ ] #4460 · a longer number that starts with 446', lines[5], '#4460 is untouched when #446 merges');
  eq(1, r.changes.length, 'only the #446 line changed');
}
{
  const r = eb.checkMerged(EDGE, [448]);
  const before = EDGE.split('\n'), after = r.body.split('\n');
  const changed = before.map((l, i) => i).filter(i => before[i] !== after[i]);
  eq(['- [x] #448 · eligible'], changed.map(i => after[i]), 'of six #448 look-alikes only "- [ ] #448 · " is checked');
}
{
  const r = eb.checkMerged(B460, [461, 999]);
  eq([461], checked(r.body), '#460: a Success-criteria "- [ ]" line with no "#<n> ·" is untouched; only #461 is checked');
  eq(mask(B460), mask(r.body), '#460: every byte outside the checklist boxes is equal');
  const unchecked = eb.checkMerged(r.body.replace('- [ ] #463 ·', '- [x] #463 ·'), [461]);
  eq(true, unchecked.body.includes('- [x] #463 ·'), 'fleet never unchecks: a hand-checked line not in the set stays checked');
}

// --- markers: inline mentions are text ----------------------------------------
{
  const r = eb.apply(B460, FACTS);
  eq([], r.notes, '#460: the inline marker mentions do not make a region missing or invalid');
  const r2 = eb.apply(EDGE, { progress: FACTS.progress, config: CFG });
  eq([], r2.notes, 'edge.md: inline and indented markers are text; trailing spaces and a tab after a marker are allowed');
}

// --- apply on #460 --------------------------------------------------------------
const R460 = eb.apply(B460, FACTS);
{
  eq([461, 463], checked(R460.body), 'apply checks the merged lines');
  const prog = regionOf(R460.body, 'progress');
  eq([
    '- 2026-12-21 09:05Z · c-20261221-0905 · fleet cycle c-20261221-0905: MOVEMENT T0.1 pr:470; streak=0',
    '- 2026-12-21 09:10Z · resume@2026-12-21T09:10:00Z · resumed: owner cleared the latch',
  ], prog, 'progress lines are rendered "- <YYYY-MM-DD HH:MMZ> · <key> · <text>"');
  eq(eb.renderSettings(CFG).split('\n'), regionOf(R460.body, 'settings'), 'the settings region holds renderSettings(config)');
  eq(['check', 'check', 'progress', 'progress', 'settings'], R460.changes.map(c => c.type), 'changes list each change');
  eq(mask(B460), mask(R460.body), '#460: every byte outside the touched lines and regions is equal');
}

// --- idempotent ---------------------------------------------------------------------
{
  const again = eb.apply(R460.body, FACTS);
  eq([], again.changes, 'apply(apply(b, f).body, f) reports no changes');
  say(again.body === R460.body, 'apply(apply(b, f).body, f) returns the same body', 'body differs');
  const e1 = eb.apply(EDGE, { ...FACTS, merged: [446, 448] });
  const e2 = eb.apply(e1.body, { ...FACTS, merged: [446, 448] });
  say(e2.changes.length === 0 && e2.body === e1.body, 'idempotent on edge.md', JSON.stringify(e2.changes));
}

// --- CRLF -----------------------------------------------------------------------------
{
  const C = crlf(B460);
  const r = eb.apply(C, FACTS);
  say(!/[^\r]\n/.test(r.body.replace(/^\n/, '')), 'a CRLF body stays CRLF, including the inserted lines', JSON.stringify(r.body.match(/.{0,40}[^\r]\n/)));
  eq(mask(C), mask(r.body), 'CRLF: every byte outside the touched lines and regions is equal');
  eq(crlf(R460.body), r.body, 'CRLF: the result is the LF result with CRLF line ends');
  const again = eb.apply(r.body, FACTS);
  say(again.changes.length === 0 && again.body === r.body, 'CRLF: idempotent', JSON.stringify(again.changes));
}

// --- settings leak nothing ---------------------------------------------------------------
{
  const text = eb.renderSettings(CFG);
  const secrets = ['sentinel-ntfy-server', 'sentinel_ntfy_topic', 'sentinel-ui-url', 'SENTINEL_TOKEN_ENV', 'sentinel-token-value'];
  eq([], secrets.filter(s => text.toLowerCase().includes(s.toLowerCase())), 'renderSettings never includes the ntfy server, topic, uiUrl, tokenEnv name or token value');
  for (const want of ['wipCap: 4', 'noMovementLimit: 3', 'a (local)', 'b (cloud)', 'acme/app', 'integration', 'autoMerge true', 'acme/lib', 'autoMerge false', 'desktop', 'ntfy'])
    say(text.includes(want), `renderSettings includes "${want}"`, text);
  const quiet = eb.renderSettings({ ...CFG, notify: undefined });
  say(/notify: none/.test(quiet), 'with no notify block the settings say notify: none', quiet);
}
{
  const r = eb.replaceSettings(EDGE, '- wipCap: 9');
  eq(['- wipCap: 9'], regionOf(r.body, 'settings'), 'replaceSettings replaces the whole region');
  eq([{ type: 'settings' }], r.changes, 'replaceSettings reports one settings change');
  eq(mask(EDGE), mask(r.body), 'replaceSettings: every byte outside the region is equal');
  eq([], eb.replaceSettings(r.body, '- wipCap: 9').changes, 'replaceSettings with the same text changes nothing');
}

// --- missing and invalid regions -----------------------------------------------------------
const cases = [
  ['epic-region-missing:progress', B445, 'no progress markers (#445 at close)'],
  ['epic-region-missing:progress', B460.replace('\n<!-- /fleet:progress -->\n', '\n'), 'no progress end marker'],
  ['epic-region-missing:settings', B460.replace('<!-- fleet:settings -->\n', ''), 'no settings start marker'],
  ['epic-region-invalid:progress', B460 + '\n<!-- fleet:progress -->\n', 'a duplicate whole-line progress start marker'],
  ['epic-region-invalid:settings', B460.replace('<!-- /fleet:settings -->', '<!-- /fleet:settings -->\n<!-- /fleet:settings -->'), 'a duplicate whole-line settings end marker'],
  ['epic-region-invalid:settings', B460.replace('<!-- fleet:settings -->\n<!-- /fleet:settings -->', '<!-- /fleet:settings -->\n<!-- fleet:settings -->'), 'the settings end before the start'],
];
for (const [note, body, label] of cases) {
  const r = eb.apply(body, FACTS);
  const name = note.split(':')[1];
  say(r.notes.includes(note), `${label}: note ${note}`, JSON.stringify(r.notes));
  const other = name === 'progress' ? 'settings' : 'progress';
  const masked = b => b.split('\n').map(l => l.replace(/^- \[[ x]\] #/, '- [?] #')).join('\n');
  // The broken region is unchanged: only checklist boxes and the other region may differ.
  const otherOk = !r.notes.some(n => n.endsWith(':' + other));
  const touched = r.changes.map(c => c.type);
  say(!touched.includes(name) && (name !== 'progress' || !touched.includes('progress-summary')),
    `${label}: no ${name} change is made`, JSON.stringify(touched));
  if (otherOk) say(touched.includes(other), `${label}: the other region still applies`, JSON.stringify(touched));
  else eq(masked(body), masked(r.body), `${label}: the body is unchanged outside the checklist boxes`);
  eq(checked(eb.checkMerged(body, FACTS.merged).body), checked(r.body), `${label}: the checklist still applies`);
}
{
  // Where a region is broken, its lines stay as they were.
  const body = B460.replace('<!-- /fleet:progress -->', '- 2026-12-20 10:00Z · kept · a line\n<!-- /fleet:progress -->') + '\n<!-- /fleet:progress -->\n';
  const r = eb.appendProgress(body, FACTS.progress);
  eq(body, r.body, 'a region with a duplicate end marker is left byte-for-byte unchanged');
  eq(['epic-region-invalid:progress'], r.notes, '... with its note');
}

// --- one-line text -------------------------------------------------------------------------
{
  const r = eb.appendProgress(B460, [{ key: 'c-x', at: AT, text: 'latched: first\nsecond\r\nthird --> <!-- fleet:progress -->' }]);
  const prog = regionOf(r.body, 'progress');
  eq(1, prog.length, 'a text with a newline and "-->" stays one line inside the region');
  say(!prog[0].includes('-->') && !prog[0].includes('<!--'), 'the text carries no "-->" or "<!--"', prog[0]);
  say(prog[0].startsWith('- 2026-12-21 09:05Z · c-x · latched: first second  third '), 'CR and LF became spaces', prog[0]);
  eq([], eb.apply(r.body, FACTS).notes, 'the escaped text leaves the region valid');
}

// --- keys --------------------------------------------------------------------------------------
{
  const r = eb.appendProgress(EDGE, [{ key: 'c-old', at: AT, text: 'again' }, { key: 'c-new', at: AT, text: 'new' }, { key: 'c-new', at: AT, text: 'twice' }]);
  eq(['- 2026-12-20 10:00Z · c-old · an earlier cycle', '- 2026-12-21 09:05Z · c-new · new'], regionOf(r.body, 'progress'), 'a key already in the region, or repeated in the input, is skipped');
  eq([{ type: 'progress', key: 'c-new' }], r.changes, '... and only the new key is a change');
  let threw = false;
  try { eb.appendProgress(EDGE, [{ key: 'k', at: 'not a time', text: 't' }]); } catch (e) { threw = /at/.test(e.message); }
  say(threw, 'an unreadable "at" throws instead of stamping some other time', '');
}

// --- the 200-line cap -----------------------------------------------------------------------------
{
  const lines = n => Array.from({ length: n }, (_, i) => ({ key: `c-${String(i).padStart(3, '0')}`, at: AT, text: `cycle ${i}` }));
  const full = eb.appendProgress(B460, lines(200));
  eq(200, regionOf(full.body, 'progress').length, '200 lines fit without a summary');
  eq(false, full.changes.some(c => c.type === 'progress-summary'), '... and report no summary');
  const over = eb.appendProgress(full.body, [{ key: 'c-200', at: AT, text: 'cycle 200' }]);
  const prog = regionOf(over.body, 'progress');
  eq(200, prog.length, 'a 201st line keeps the region at 200 lines');
  eq('- … 2 earlier lines: see the fleet-cycle comments', prog[0], 'the oldest lines are replaced by one summary line');
  eq('- 2026-12-21 09:05Z · c-002 · cycle 2', prog[1], 'the oldest line kept follows the summary');
  eq('- 2026-12-21 09:05Z · c-200 · cycle 200', prog[199], 'the new line is last');
  eq([{ type: 'progress', key: 'c-200' }, { type: 'progress-summary', dropped: 2 }], over.changes, 'the summary is reported as a change');
  const more = eb.appendProgress(over.body, [{ key: 'c-201', at: AT, text: 'cycle 201' }]);
  eq('- … 3 earlier lines: see the fleet-cycle comments', regionOf(more.body, 'progress')[0], 'a later overflow folds into the summary count');
  eq(mask(B460), mask(more.body), 'the cap touches nothing outside the region');
}
JS
)
STATUS=$?
while IFS=$'\t' read -r verdict label detail; do
  case "$verdict" in
    ok) _pass "$label" ;;
    FAIL) _fail "$label" "$detail" ;;
    *) [ -n "$verdict" ] && _fail "node output: $verdict $label" "$detail" ;;
  esac
done <<< "$OUT"
assert_eq "0" "$STATUS" "the node assertions ran to the end"

finish
