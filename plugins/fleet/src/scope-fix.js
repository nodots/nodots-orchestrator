'use strict';

/*
 * fleet fix-scope <issue> [--apply]: rewrite the values of a package's
 * SCOPE.json block that the fleet does not accept (scope.js validate) to the
 * ones it does, when the intent is unambiguous: "single-worker" is solo,
 * "strongest available" is strongest, "session default" is default.
 *
 * Only execution.pattern, execution.model and execution.mode are rewritten,
 * each by its own "key": "value" pair inside the fenced block, so the rest of
 * the issue body is kept byte for byte. A value that names more than one
 * accepted value, or none, is left and reported. Every other problem (a block
 * that is not JSON, an unsafe branch, empty allowedPaths) is a decision for a
 * person and is reported, never guessed at.
 *
 * With --apply, the new body is written to the issue and a comment names each
 * change. Refused, nothing written: the issue is not a package of the epic, or
 * nothing in its block can be fixed.
 */

const scope = require('./scope');

// Each accepted value, and the words that name it. A value naming exactly one
// accepted value is rewritten to it.
const SYNONYMS = {
  pattern: [
    ['solo', /\b(solo|single|one)\b/],
    ['implement+review', /\breview/],
    ['implement+test', /\btest/],
    ['gate-verify', /\b(gate|verif)/],
  ],
  model: [
    ['strongest', /\b(strong|best|most capable|opus|largest)/],
    ['cheapest', /\b(cheap|fast|haiku|small)/],
    ['default', /\b(default|standard|session|normal)/],
  ],
  mode: [
    ['local', /\blocal/],
    ['cloud', /\b(cloud|remote)/],
  ],
};
const ACCEPTED = { pattern: scope.PATTERNS, model: scope.TIERS, mode: new Set(['local', 'cloud']) };

// suggest(key, value) -> the one accepted value it names, or null.
function suggest(key, value) {
  if (typeof value !== 'string') return null;
  const v = value.toLowerCase();
  const hits = SYNONYMS[key].filter(([, re]) => re.test(v)).map(([to]) => to);
  return hits.length === 1 ? hits[0] : null;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// fixBody(body) -> { body, changes: [{ field, from, to }], left: [problem] }
// body is the input when nothing changed.
function fixBody(body) {
  const text = String(body || '');
  const { scope: sc, error } = scope.extract(text);
  if (error) return { body: text, changes: [], left: [error] };
  const ex = sc.execution && typeof sc.execution === 'object' ? sc.execution : {};
  const heading = /^#{2,4}\s*`?SCOPE\.json`?\s*$/im.exec(text);
  const from = heading ? heading.index + heading[0].length : 0;
  const fence = /```(?:json)?[^\n]*\n([\s\S]*?)\n```/m.exec(text.slice(from));
  const start = from + fence.index;
  let block = fence[0];
  const changes = [];
  for (const key of ['pattern', 'model', 'mode']) {
    const cur = ex[key];
    if (cur === undefined || ACCEPTED[key].has(cur)) continue;
    const to = suggest(key, cur);
    if (!to) continue;
    // The pair inside the execution object: the first after "execution".
    const at = block.search(/"execution"\s*:/);
    if (at < 0) continue;
    const pair = new RegExp(`("${key}"\\s*:\\s*)${escape(JSON.stringify(cur))}`);
    const tail = block.slice(at);
    if (!pair.test(tail)) continue;
    block = block.slice(0, at) + tail.replace(pair, `$1${JSON.stringify(to)}`);
    changes.push({ field: `execution.${key}`, from: cur, to });
  }
  const out = text.slice(0, start) + block + text.slice(start + fence[0].length);
  const left = scope.describe({ title: '', body: out }).problems;
  return { body: changes.length ? out : text, changes, left };
}

function fixComment({ by, at, changes, left }) {
  return [
    `**SCOPE.json fixed** by ${by} at ${at}, through fleet fix-scope:`,
    '',
    ...changes.map(c => `- \`${c.field}\`: \`${c.from}\` → \`${c.to}\``),
    ...(left.length ? ['', 'Left for a person:', ...left.map(p => `- ${p}`)] : []),
  ].join('\n');
}

// fixScope(cfg, { issue, apply }, { tracker }) -> { report, exit, summary }
function fixScope(cfg, { issue: number, apply = false }, { tracker }) {
  const report = { issue: number, dryRun: !apply, changes: [], left: [], written: false };
  const done = (exit, summary) => ({ report, exit, summary });
  const v = tracker.viewIssue(cfg.repo, number);
  if (!v.ok) return done(70, `#${number} cannot be read: ${v.error}`);
  if (scope.partOf(v.issue.body) !== cfg.epic) return done(1, `refused, nothing written: #${number} is not a package of epic ${cfg.repo}#${cfg.epic}`);
  const id = scope.packageId(v.issue.title);
  const before = scope.describe(v.issue).problems;
  if (!before.length) return done(0, `${id} (#${number}): its SCOPE.json has no problem; nothing to fix`);
  const fixed = fixBody(v.issue.body);
  report.changes = fixed.changes;
  report.left = fixed.left;
  const named = fixed.changes.map(c => `${c.field} ${c.from} -> ${c.to}`).join('; ');
  if (!fixed.changes.length) return done(1, `refused, nothing written: ${id} (#${number}): nothing here can be fixed without a person: ${before.join('; ')}`);
  const leftText = fixed.left.length ? `; left for a person: ${fixed.left.join('; ')}` : '';
  if (!apply) return done(0, `dry run: would fix ${id} (#${number}): ${named}${leftText}; run with --apply`);
  const w = tracker.editIssueBody(cfg.repo, number, fixed.body);
  if (!w.ok) return done(1, `${id} (#${number}): the issue body could not be written: ${w.error}`);
  report.written = true;
  const me = tracker.login(cfg.repo);
  const c = tracker.comment(cfg.repo, number, fixComment({ by: me.ok ? me.login : 'unknown', at: new Date().toISOString(), changes: fixed.changes, left: fixed.left }));
  return done(fixed.left.length ? 1 : 0, `fixed ${id} (#${number}): ${named}${leftText}${c.ok ? '' : `; the comment failed: ${c.error}`}`);
}

module.exports = { fixScope, fixBody, suggest, fixComment };
