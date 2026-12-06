'use strict';

/*
 * fleet lane <issue> [--allow <glob>]... [--disallow <glob>]...
 *   [--forbid <glob>]... [--unforbid <glob>]... [--apply]:
 * add globs to, or take them from, the allowedPaths (--allow, --disallow) and
 * forbiddenPaths (--forbid, --unforbid) of a package's SCOPE.json block on its
 * issue. A forbidden "<dir>/**" over an allowed path makes the lane
 * unworkable, so allowing such a path takes an --unforbid of it in the same
 * edit. The issue is the source of truth for the lane; the next
 * launch writes it to the branch's .agentic/cells/<branch>/SCOPE.json.
 *
 * Only the two arrays are rewritten, in the layout it had (one entry a
 * line, or inline), so the rest of the issue body is kept byte for byte. The
 * result must parse to the same block with the new list, and must not add a
 * problem scope.js validate reports (an allowed glob a forbidden one covers, an
 * empty list); otherwise nothing is written.
 *
 * With --apply, the body is written and a comment names each change. Refused,
 * nothing written: the issue is not a package of the epic; its block is not
 * JSON; a glob is unsafe (empty, absolute, "..", whitespace at the ends); a
 * --disallow or --unforbid glob is not in its list; --forbid with no
 * forbiddenPaths array in the block; nothing would change.
 */

const scope = require('./scope');

function safeGlob(g) {
  return typeof g === 'string' && g.length > 0 && g === g.trim() && !g.startsWith('/') && !g.split('/').includes('..') && !g.includes('\0');
}

// The <key> array inside the fenced block: { start, end, text } as offsets in
// body, or null.
function arraySpan(body, key = 'allowedPaths') {
  const text = String(body || '');
  const heading = /^#{2,4}\s*`?SCOPE\.json`?\s*$/im.exec(text);
  const from = heading ? heading.index + heading[0].length : 0;
  const fence = /```(?:json)?[^\n]*\n([\s\S]*?)\n```/m.exec(text.slice(from));
  if (!fence) return null;
  const blockStart = from + fence.index;
  const block = fence[0];
  const at = new RegExp(`"${key}"\\s*:\\s*\\[`).exec(block);
  if (!at) return null;
  // The closing bracket: the first "]" outside a string after the opening one.
  let i = at.index + at[0].length;
  let inStr = false;
  for (; i < block.length; i++) {
    const c = block[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === ']') break;
  }
  if (i >= block.length) return null;
  const open = at.index + at[0].length - 1;
  return { start: blockStart + open, end: blockStart + i + 1, text: block.slice(open, i + 1) };
}

// render(list, old): the new array text in the old one's layout.
function render(list, old) {
  const m = /\[\s*\n([ \t]*)"/.exec(old);
  if (!m) return `[${list.map(p => JSON.stringify(p)).join(', ')}]`;
  const indent = m[1];
  const close = (/\n([ \t]*)\]$/.exec(old) || [null, ''])[1];
  return `[\n${list.map(p => indent + JSON.stringify(p)).join(',\n')}\n${close}]`;
}

// One list's edit: { ok, list, added, removed } | { ok: false, error }.
function editList(cur, add, drop, name) {
  const missing = drop.filter(g => !cur.includes(g));
  if (missing.length) return { ok: false, error: `not in ${name}: ${missing.join(', ')}` };
  const removed = drop.filter((g, i) => drop.indexOf(g) === i);
  const kept = cur.filter(p => !removed.includes(p));
  const added = add.filter((g, i) => add.indexOf(g) === i && !kept.includes(g));
  return { ok: true, list: [...kept, ...added], added, removed };
}

// editBody(body, { allow, disallow, forbid, unforbid })
//   -> { ok, body, added, removed, forbidden, unforbidden, list, forbiddenList } | { ok: false, error }
function editBody(body, { allow = [], disallow = [], forbid = [], unforbid = [] }) {
  const text = String(body || '');
  const { scope: sc, error } = scope.extract(text);
  if (error) return { ok: false, error };
  if (!Array.isArray(sc.allowedPaths)) return { ok: false, error: 'SCOPE.json has no allowedPaths array' };
  for (const g of [...allow, ...disallow, ...forbid, ...unforbid]) if (!safeGlob(g)) return { ok: false, error: `[${g}] is not a safe glob: empty, absolute, with "..", or with whitespace at an end` };
  const hasForbidden = Array.isArray(sc.forbiddenPaths);
  if ((forbid.length || unforbid.length) && !hasForbidden) return { ok: false, error: 'SCOPE.json has no forbiddenPaths array; add one to the issue by hand' };
  const al = editList(sc.allowedPaths, allow, disallow, 'allowedPaths');
  if (!al.ok) return al;
  const fb = hasForbidden ? editList(sc.forbiddenPaths, forbid, unforbid, 'forbiddenPaths') : { ok: true, list: undefined, added: [], removed: [] };
  if (!fb.ok) return fb;
  if (!al.added.length && !al.removed.length && !fb.added.length && !fb.removed.length) return { ok: false, error: 'nothing to change: each glob to add is already listed' };
  let out = text;
  // forbiddenPaths first when it follows allowedPaths: each rewrite keeps the
  // other's offsets valid by working from the later span to the earlier.
  const spans = [['allowedPaths', al], ...(hasForbidden ? [['forbiddenPaths', fb]] : [])]
    .filter(([, e]) => e.added.length || e.removed.length)
    .map(([k, e]) => ({ k, e, span: arraySpan(text, k) }));
  for (const x of spans) if (!x.span) return { ok: false, error: `the ${x.k} array could not be found in the block` };
  spans.sort((x, y) => y.span.start - x.span.start);
  for (const { e, span } of spans) out = out.slice(0, span.start) + render(e.list, span.text) + out.slice(span.end);
  const want = { ...sc, allowedPaths: al.list, ...(hasForbidden ? { forbiddenPaths: fb.list } : {}) };
  const again = scope.extract(out);
  if (again.error || JSON.stringify(again.scope) !== JSON.stringify(want)) return { ok: false, error: 'the rewritten block does not parse to the new lists; edit the issue by hand' };
  const before = new Set(scope.validate(sc));
  const problems = scope.validate(again.scope).filter(p => !before.has(p));
  if (problems.length) return { ok: false, error: `the new lane has a problem: ${problems.join('; ')}` };
  return { ok: true, body: out, added: al.added, removed: al.removed, forbidden: fb.added, unforbidden: fb.removed, list: al.list, forbiddenList: fb.list };
}

function laneComment({ by, at, added, removed, forbidden = [], unforbidden = [], reason }) {
  return [
    `**Lane changed** by ${by} at ${at}, through fleet lane:`,
    '',
    ...added.map(g => `- allowed: \`${g}\``),
    ...removed.map(g => `- no longer allowed: \`${g}\``),
    ...forbidden.map(g => `- forbidden: \`${g}\``),
    ...unforbidden.map(g => `- no longer forbidden: \`${g}\``),
    ...(reason ? ['', `Reason: ${reason}`] : []),
    '',
    'The next launch of the package writes the lane to its branch.',
  ].join('\n');
}

// lane(cfg, { issue, allow, disallow, reason, apply }, { tracker }) -> { report, exit, summary }
function lane(cfg, { issue: number, allow = [], disallow = [], forbid = [], unforbid = [], reason = '', apply = false }, { tracker }) {
  const report = { issue: number, dryRun: !apply, added: [], removed: [], forbidden: [], unforbidden: [], allowedPaths: null, forbiddenPaths: null, written: false };
  const done = (exit, summary) => ({ report, exit, summary });
  const v = tracker.viewIssue(cfg.repo, number);
  if (!v.ok) return done(70, `#${number} cannot be read: ${v.error}`);
  if (scope.partOf(v.issue.body) !== cfg.epic) return done(1, `refused, nothing written: #${number} is not a package of epic ${cfg.repo}#${cfg.epic}`);
  const id = scope.packageId(v.issue.title);
  const r = editBody(v.issue.body, { allow, disallow, forbid, unforbid });
  if (!r.ok) return done(1, `refused, nothing written: ${id} (#${number}): ${r.error}`);
  Object.assign(report, { added: r.added, removed: r.removed, forbidden: r.forbidden, unforbidden: r.unforbidden, allowedPaths: r.list, forbiddenPaths: r.forbiddenList || null });
  const named = [...r.added.map(g => `+${g}`), ...r.removed.map(g => `-${g}`), ...r.forbidden.map(g => `forbid ${g}`), ...r.unforbidden.map(g => `unforbid ${g}`)].join(' ');
  if (!apply) return done(0, `dry run: would change the lane of ${id} (#${number}): ${named}; run with --apply`);
  const w = tracker.editIssueBody(cfg.repo, number, r.body);
  if (!w.ok) return done(1, `${id} (#${number}): the issue body could not be written: ${w.error}`);
  report.written = true;
  const me = tracker.login(cfg.repo);
  const c = tracker.comment(cfg.repo, number, laneComment({ by: me.ok ? me.login : 'unknown', at: new Date().toISOString(), added: r.added, removed: r.removed, forbidden: r.forbidden, unforbidden: r.unforbidden, reason: String(reason || '').trim() }));
  return done(0, `changed the lane of ${id} (#${number}): ${named}${c.ok ? '' : `; the comment failed: ${c.error}`}`);
}

module.exports = { lane, editBody, editList, arraySpan, render, safeGlob, laneComment };
