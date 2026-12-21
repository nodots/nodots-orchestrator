'use strict';

/*
 * The fleet-owned places of an epic body (epic #460, T-D1), as pure functions:
 * no I/O, no clock. The cycle (T0.5) reads the body, calls apply(), and edits
 * the issue only when the body changed.
 *
 * Fleet may change three things, and every other byte stays as it was:
 *   - a checklist line "- [ ] #<n> · …" becomes "- [x] #<n> · …" when <n> is
 *     merged. Fleet never unchecks a line (T-D2).
 *   - the lines between the whole-line markers <!-- fleet:progress --> and
 *     <!-- /fleet:progress -->: progress lines are appended, keyed, and capped
 *     at 200 lines (T-D5).
 *   - the lines between <!-- fleet:settings --> and <!-- /fleet:settings -->:
 *     replaced whole by renderSettings(config) when they differ (T-D6).
 *
 * A marker counts only when it is the whole line; trailing whitespace and a CR
 * are allowed. A marker anywhere else in a line is text. A region with no start
 * or no end marker gets the note epic-region-missing:<name>; one with a
 * duplicate marker, or its end before its start, gets epic-region-invalid:<name>.
 * Either way that region is left unchanged and the rest still applies (T-D7).
 * Fleet never inserts a marker.
 *
 * Line endings: the body is split on LF and joined on LF, so a CR stays with
 * the line it ends. Lines fleet writes into a region end in CR when the
 * region's start marker does, so a CRLF body stays CRLF.
 *
 * Every function that takes a body returns { body, changes, notes }.
 */

const PROGRESS_CAP = 200;
const SEP = ' · ';

const markerRe = (name, end) => new RegExp(`^<!-- ${end ? '/' : ''}fleet:${name} -->[ \\t]*\\r?$`);
const stripCr = l => (l.endsWith('\r') ? l.slice(0, -1) : l);

// One line, safe inside an HTML-comment-delimited region: CR and LF become
// spaces, and "<!--" and "-->" are escaped so the text can neither open nor
// close a comment, nor be read as a marker.
function oneLine(s) {
  return String(s).replace(/[\r\n]/g, ' ').replace(/<!--/g, '&lt;!--').replace(/-->/g, '--&gt;');
}

// Locates a region. Returns { start, end } (line indexes of the markers) or
// { note }.
function findRegion(lines, name) {
  const starts = [], ends = [];
  lines.forEach((l, i) => {
    if (markerRe(name, false).test(l)) starts.push(i);
    else if (markerRe(name, true).test(l)) ends.push(i);
  });
  if (!starts.length || !ends.length) return { note: `epic-region-missing:${name}` };
  if (starts.length > 1 || ends.length > 1 || ends[0] < starts[0]) return { note: `epic-region-invalid:${name}` };
  return { start: starts[0], end: ends[0] };
}

// Runs fn(content, cr) on a region's lines (CRs stripped) and splices back what
// it returns, each line ending in CR when the start marker does.
function editRegion(body, name, fn) {
  const lines = body.split('\n');
  const r = findRegion(lines, name);
  if (r.note) return { body, changes: [], notes: [r.note] };
  const cr = lines[r.start].endsWith('\r') ? '\r' : '';
  const content = lines.slice(r.start + 1, r.end).map(stripCr);
  const { lines: next, changes } = fn(content);
  if (!changes.length) return { body, changes: [], notes: [] };
  lines.splice(r.start + 1, r.end - r.start - 1, ...next.map(l => l + cr));
  return { body: lines.join('\n'), changes, notes: [] };
}

function toSet(numbers) {
  const set = new Set();
  for (const n of numbers || []) {
    if (!Number.isInteger(n) || n <= 0) throw new Error(`checkMerged: [${n}] is not an issue number`);
    set.add(n);
  }
  return set;
}

// "- [ ] #<n> · …" → "- [x] #<n> · …" for each <n> in numbers. Only lines that
// start exactly so, with <n> followed by a space, are touched; nothing is
// ever unchecked.
function checkMerged(body, numbers) {
  const set = toSet(numbers);
  const changes = [];
  const lines = body.split('\n').map(l => {
    const m = /^- \[ \] #(\d+) ·/.exec(l);
    if (!m || !set.has(Number(m[1]))) return l;
    changes.push({ type: 'check', issue: Number(m[1]) });
    return '- [x]' + l.slice(5);
  });
  return { body: changes.length ? lines.join('\n') : body, changes, notes: [] };
}

const pad = n => String(n).padStart(2, '0');
function stamp(at) {
  const d = at instanceof Date ? at : new Date(at);
  if (at === undefined || at === null || Number.isNaN(d.getTime())) throw new Error(`appendProgress: at [${at}] is not a time`);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`;
}

const PROGRESS_LINE = /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z · (.+?) · /;
const SUMMARY_LINE = /^- … (\d+) earlier lines: see the fleet-cycle comments$/;
const summary = k => `- … ${k} earlier lines: see the fleet-cycle comments`;

function cleanKey(key) {
  const k = oneLine(key === undefined || key === null ? '' : key).trim();
  if (!k || k.includes(SEP.trim())) throw new Error(`appendProgress: key [${key}] must be non-empty and hold no "·"`);
  return k;
}

// Appends { key, at, text } lines to the progress region, as
// "- <YYYY-MM-DD HH:MMZ> · <key> · <text>". A key already in the region, or
// earlier in lines, is skipped. Past 200 lines, the oldest are replaced by one
// summary line, whose count includes any summary it replaces.
function appendProgress(body, lines) {
  const rendered = (lines || []).map(l => ({ key: cleanKey(l.key), line: `- ${stamp(l.at)}${SEP}${cleanKey(l.key)}${SEP}${oneLine(l.text === undefined ? '' : l.text)}` }));
  return editRegion(body, 'progress', content => {
    const seen = new Set(content.map(l => (PROGRESS_LINE.exec(l) || [])[1]).filter(Boolean));
    const changes = [];
    const next = content.slice();
    for (const r of rendered) {
      if (seen.has(r.key)) continue;
      seen.add(r.key);
      next.push(r.line);
      changes.push({ type: 'progress', key: r.key });
    }
    if (next.length > PROGRESS_CAP) {
      const cut = next.splice(0, next.length - (PROGRESS_CAP - 1));
      const prior = SUMMARY_LINE.exec(cut[0]);
      const dropped = prior ? Number(prior[1]) + cut.length - 1 : cut.length;
      next.unshift(summary(dropped));
      changes.push({ type: 'progress-summary', dropped });
    }
    return { lines: next, changes };
  });
}

// The settings region's text (T-D6), from the loaded config. Under notify it
// names the configured channels only: never a server, topic, URL, or a
// tokenEnv name or value.
function renderSettings(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new Error('renderSettings: no config');
  const out = [`- wipCap: ${cfg.wipCap}`, `- noMovementLimit: ${cfg.noMovementLimit}`];
  const workers = Object.entries(cfg.workers || {}).map(([id, w]) => `${oneLine(id)} (${oneLine(w && w.mode)})`);
  out.push(`- workers: ${workers.join(', ') || 'none'}`);
  for (const t of cfg.targets || []) {
    const branch = t.integrationBranch ? `\`${oneLine(t.integrationBranch)}\`` : 'none';
    out.push(`- target ${oneLine(t.repo)}: integrationBranch ${branch}, autoMerge ${t.autoMerge === true}`);
  }
  const n = cfg.notify;
  const channels = n ? [n.desktop === true && 'desktop', n.ntfy && 'ntfy'].filter(Boolean) : [];
  out.push(`- notify: ${channels.join(', ') || 'none'}`);
  return out.join('\n');
}

// Replaces the settings region with text when it differs.
function replaceSettings(body, text) {
  const want = String(text).split('\n').map(stripCr);
  if (want.length === 1 && want[0] === '') want.length = 0;
  for (const l of want) {
    if (/^<!-- \/?fleet:(progress|settings) -->[ \t]*$/.test(l)) throw new Error(`replaceSettings: the text holds a marker line [${l}]`);
  }
  return editRegion(body, 'settings', content => {
    const same = content.length === want.length && content.every((l, i) => l === want[i]);
    return same ? { lines: content, changes: [] } : { lines: want, changes: [{ type: 'settings' }] };
  });
}

// facts: { merged: number[] | Set, progress: [{ key, at, text }], config }.
// A fact left undefined is not applied, and its region is not checked.
function apply(body, facts) {
  const f = facts || {};
  let cur = { body, changes: [], notes: [] };
  const step = r => { cur = { body: r.body, changes: cur.changes.concat(r.changes), notes: cur.notes.concat(r.notes) }; };
  if (f.merged !== undefined) step(checkMerged(cur.body, f.merged));
  if (f.progress !== undefined) step(appendProgress(cur.body, f.progress));
  if (f.config !== undefined) step(replaceSettings(cur.body, renderSettings(f.config)));
  return cur;
}

module.exports = { checkMerged, appendProgress, renderSettings, replaceSettings, apply, oneLine, PROGRESS_CAP };
