'use strict';

/*
 * The progress check: before a review-failed package is re-dispatched, judge
 * whether its reworks still converge. A port of EDI-Automation's
 * tools/fleet/progress.jq (#241, decisions X-D4 and X-D5 on #242).
 *
 * decide(verdicts) -> { decision: 'continue'|'hold', rule, reason, counts, evidence }
 *   verdicts oldest first, each { head, verdict, findings: [{ file, line, claim }] }.
 *   Rules, first match wins, on the latest verdict against the one before it:
 *     passed, needs-decision, repeat, first-review, not-converging, converging, flat.
 *   Line numbers are ignored.
 *
 * history(cfg, repo, pr) -> verdicts, read from the review stage's own files
 * (<stateDir>/review/<name>-<pr>-*\/verdict.json, src/review.js), one per head.
 *
 * check(ctx) holds a package the rules say to hold: agent-ready removed, one
 * comment on the package issue per head, alarm no-progress. A comment already
 * carrying the marker for this head means a person re-added agent-ready after
 * the hold: they overrule it until the PR has a new head.
 */

const fs = require('fs');
const path = require('path');
const { parseVerdict } = require('./review');

// EDI's regex as written, case-insensitive. The last four terms are
// EDI-specific and ported as-is so EDI's behavior does not change (X-D5).
const NEEDS_DECISION = /(package issue|the issue) (does not|doesn't) (say|specify|define|decide)|not (yet )?decided|design decision|outside (this|the) lane|forbidden (in|by) (this|the) lane|Contracts change|recorded (REST|Graph|Jira) responses|hand-written|not captured from a live/i;

const STOP = new Set(['about', 'after', 'again', 'against', 'because', 'before', 'being', 'between', 'could', 'every', 'finding', 'found', 'their', 'there', 'these', 'those', 'through', 'under', 'where', 'which', 'while', 'would', 'without', 'still', 'since', 'other', 'others', 'therefore']);

const short = sha => String(sha).slice(0, 7);
const oneLine = (s, n) => String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const base = f => path.posix.basename(String(f).replace(/\\/g, '/'));

function words(claim) {
  return new Set((String(claim).toLowerCase().match(/[a-z][a-z0-9]{4,}/g) || []).filter(w => !STOP.has(w)));
}

// Same file basename, and at least half of the smaller significant-word set
// shared. Two empty sets share nothing, so they are not a repeat.
function repeats(a, b) {
  if (base(a.file) !== base(b.file)) return false;
  const A = words(a.claim);
  const B = words(b.claim);
  const small = Math.min(A.size, B.size);
  if (small === 0) return false;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared * 2 >= small;
}

function decide(verdicts) {
  if (!Array.isArray(verdicts) || !verdicts.length) throw new Error('progress.decide: no verdicts to judge');
  const counts = verdicts.map(v => (v.findings || []).length);
  const latest = verdicts[verdicts.length - 1];
  const prev = verdicts.length > 1 ? verdicts[verdicts.length - 2] : null;
  const findings = latest.findings || [];
  const out = (decision, rule, reason, evidence = findings) => ({ decision, rule, reason, counts, evidence });

  if (latest.verdict === 'pass') return out('continue', 'passed', 'passed: the latest review passed', []);
  const asks = findings.filter(f => NEEDS_DECISION.test(String(f.claim)));
  if (asks.length) return out('hold', 'needs-decision', 'needs-decision: a finding asks for a decision the package does not make', asks);
  if (prev) {
    const rep = findings.filter(f => (prev.findings || []).some(p => repeats(f, p)));
    if (rep.length) return out('hold', 'repeat', `repeat: ${rep.length} finding(s) repeat the previous review`, rep);
  }
  const n = counts.length;
  if (n === 1) return out('continue', 'first-review', 'first-review: one review so far');
  if (n >= 3 && counts[n - 1] >= counts[n - 3]) return out('hold', 'not-converging', `not-converging: ${counts[n - 1]} finding(s) now, ${counts[n - 3]} two reviews earlier`);
  if (counts[n - 1] < counts[n - 2]) return out('continue', 'converging', `converging: ${counts[n - 1]} finding(s), down from ${counts[n - 2]}`);
  return out('continue', 'flat', `flat: ${counts[n - 1]} finding(s), as before`);
}

// The first line of the review stage's prompt.md (review.buildPrompt).
const PROMPT_HEAD = /^# Review of (\S+) PR #(\d+) at ([0-9a-f]{7,40})\s*$/;

// history(cfg, repo, pr) -> [{ head, verdict, findings, mtime, dir }], oldest head first.
// One entry per head: the failing verdict there (the latest by mtime when more
// than one reviewer failed), else the latest pass. Heads are ordered by their
// first verdict's mtime. A dir whose prompt names another repo or PR, or whose
// verdict does not parse, is skipped.
function history(cfg, repo, pr) {
  const root = path.join(cfg.stateDir, 'review');
  const prefix = `${String(repo).split('/').pop()}-${pr}-`;
  let names = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const all = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const dir = path.join(root, name);
    let first;
    let text;
    let mtime;
    try {
      first = fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8').split('\n')[0];
      text = fs.readFileSync(path.join(dir, 'verdict.json'), 'utf8');
      mtime = fs.statSync(path.join(dir, 'verdict.json')).mtimeMs;
    } catch { continue; }
    const m = PROMPT_HEAD.exec(first);
    if (!m || m[1] !== repo || Number(m[2]) !== Number(pr)) continue;
    const v = parseVerdict(text);
    if (!v.ok) continue;
    all.push({ head: m[3], verdict: v.verdict, findings: v.findings, mtime, dir });
  }
  const heads = new Map();
  for (const v of all.sort((a, b) => a.mtime - b.mtime)) {
    const h = heads.get(v.head) || { first: v.mtime, list: [] };
    h.list.push(v);
    heads.set(v.head, h);
  }
  return [...heads.values()].sort((a, b) => a.first - b.first).map(h => {
    const fails = h.list.filter(v => v.verdict === 'fail');
    return (fails.length ? fails : h.list)[(fails.length ? fails : h.list).length - 1];
  });
}

const marker = head => `Held by the progress check at \`${short(head)}\``;

function holdComment(head, d) {
  const lines = (d.evidence || []).slice(0, 5).map(f => `- ${oneLine(f.file, 200)}:${f.line} ${oneLine(f.claim, 160)}`);
  return [
    `${marker(head)} before re-dispatch: **${d.reason}**. Findings per review, oldest first: ${d.counts.join(', ')}.`,
    '',
    ...(lines.length ? [...lines, ''] : []),
    'Settle the cause, then add `agent-ready` back to resume.',
  ].join('\n');
}

// check(ctx) -> { held: false, decision? } | { held: true, why }
// ctx: { cfg, tracker, apply, issue, id, repo, pr, alarm }
// Writes only with apply: agent-ready removed first, then the comment, so a
// failed comment never leaves the package dispatchable without one.
function check({ cfg, tracker, apply, issue, id, repo, pr, alarm }) {
  const verdicts = history(cfg, repo, pr);
  if (!verdicts.length) return { held: false };
  const d = decide(verdicts);
  if (d.decision !== 'hold') return { held: false, decision: d };
  const head = verdicts[verdicts.length - 1].head;
  const c = tracker.listComments(cfg.repo, issue);
  if (!c.ok) {
    alarm('progress-check-failed', `${id}: ${d.reason} at ${short(head)}, but the comments on #${issue} could not be read (${oneLine(c.error, 200)}); it is not re-dispatched`, issue);
    return { held: true, why: 'progress-check-failed' };
  }
  if (c.comments.some(x => String(x.body || '').includes(marker(head)))) return { held: false, decision: d, overruled: true };
  if (apply) {
    const w = tracker.removeLabel(cfg.repo, issue, 'agent-ready');
    if (!w.ok) {
      alarm('progress-write-failed', `${id}: removing agent-ready from #${issue} failed: ${oneLine(w.error, 200)}; it is not re-dispatched`, issue);
      return { held: true, why: 'progress-write-failed' };
    }
    const k = tracker.comment(cfg.repo, issue, holdComment(head, d));
    if (!k.ok) alarm('progress-write-failed', `${id}: the hold comment on #${issue} failed: ${oneLine(k.error, 200)}`, issue);
  }
  alarm('no-progress', `${id}: ${d.reason} at ${short(head)}; findings per review ${d.counts.join(', ')}. ${apply ? 'agent-ready removed' : 'dry run: would remove agent-ready'}`, issue);
  return { held: true, why: `no-progress: ${d.reason}` };
}

module.exports = { decide, history, check, holdComment, words, repeats, NEEDS_DECISION };
