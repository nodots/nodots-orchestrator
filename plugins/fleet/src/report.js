'use strict';

/*
 * The cycle report: the one of three answers the cycle contract requires
 * (coordination.md §The cycle contract), as JSON for machines and one block
 * of text for the epic's progress log. Posting is idempotent: the comment
 * carries a marker with the cycle id, and a repost checks for it first.
 */

const MARKER = id => `<!-- fleet-cycle:${id} -->`;

// counts.awaitingLab and counts.verifying are present only for a config with
// a verify target (cycle.js counts), so every other report is unchanged.
const hasLab = c => c.awaitingLab !== undefined;
// counts.awaitingReviewer and counts.reviewing likewise, for a config with reviewers.
const hasReview = c => c.awaitingReviewer !== undefined;

function summarize(r) {
  const c = r.counts || {};
  const head = r.outcome === 'movement'
    ? `MOVEMENT ${r.movement.map(m => `${m.package} ${m.artifact.type}:${m.artifact.ref}`).join(', ')}`
    : r.outcome === 'exhaustion'
      ? `EXHAUSTION open=${c.open} queued=${c.queued} active=${c.active} review=${c.awaitingReview} blocked=${c.blocked} merged=${c.merged} live=${c.live} free=${c.wipFree}${hasLab(c) ? ` lab=${c.awaitingLab} verifying=${c.verifying}` : ''}${hasReview(c) ? ` reviewer=${c.awaitingReviewer} reviewing=${c.reviewing}` : ''}`
      : `ALARM ${r.alarms.map(a => a.code).join(', ') || 'see report'}`;
  return `fleet cycle ${r.cycleId}: ${head}${decidedNote(r)}; streak=${r.streak}${r.latched ? ' LATCHED' : ''}`;
}

// The decide stage's decisions (cycle.js decideStage) in the one-line summary,
// or nothing when there are none: "; decided <id>=<option>, ..."
function decidedNote(r) {
  const d = r.decided || [];
  return d.length ? `; ${r.dryRun ? 'would decide' : 'decided'} ${d.map(x => `${x.id}=${x.option}`).join(', ')}` : '';
}

// The decide stage's section: each decision, then each note (an item at its
// cap, a latch that stays). Nothing when the stage did not run or had neither.
function decidedLines(r) {
  const out = [];
  const d = r.decided || [];
  if (d.length) {
    out.push(r.dryRun ? '**Would decide by policy**' : '**Decided by policy**');
    for (const x of d) out.push(`- ${x.package ? `${x.package} (#${x.issue}) ` : ''}${x.id}: ${x.option} (${x.label}) — class ${x.class}`);
    out.push('');
  }
  const notes = r.decideNotes || [];
  if (notes.length) {
    out.push('**Decision policy**');
    for (const n of notes) out.push(`- ${n}`);
    out.push('');
  }
  return out;
}

// The launched row's standards record (launch.js): "off", or the check names
// and how many of the manifest's rules overlap the lane. A row without one
// (a record from before the field existed) adds nothing.
function standardsNote(s) {
  if (s === 'off') return ' · standards: off';
  if (!s || typeof s !== 'object') return '';
  return ` · standards: ${s.checks.join(', ')} (${s.applicable} of ${s.rules} rules in lane)`;
}

// The epic stage's lines (cycle.js epicStage): each checked package, the
// progress lines appended, a cap's summary, a settings change, then each note.
// In a dry run they are the changes the stage would make.
function epicLines(e) {
  if (!e) return [];
  const out = [];
  const changes = e.changes || [];
  for (const c of changes) if (c.type === 'check') out.push(`epic: check #${c.issue}`);
  const added = changes.filter(c => c.type === 'progress').length;
  if (added) out.push(`epic: progress +${added}`);
  for (const c of changes) if (c.type === 'progress-summary') out.push(`epic: progress capped, ${c.dropped} earlier lines summarized`);
  if (changes.some(c => c.type === 'settings')) out.push('epic: settings changed');
  for (const n of e.notes || []) out.push(`epic: ${n}`);
  return out;
}

function render(r) {
  const lines = [MARKER(r.cycleId), `## fleet cycle ${r.cycleId} — ${r.outcome.toUpperCase()}`, '', `_${r.at}_`, ''];
  if (r.movement.length) {
    lines.push('**Movement**');
    for (const m of r.movement) lines.push(`- ${m.package} (#${m.issue}): ${m.artifact.type} ${m.artifact.ref}${m.artifact.detail ? ` — ${m.artifact.detail}` : ''}`);
    lines.push('');
  }
  const c = r.counts;
  lines.push('**Counts** (read live at the end of the cycle)');
  lines.push(`open ${c.open} · queued ${c.queued} · active ${c.active} · awaiting-review ${c.awaitingReview} · blocked ${c.blocked} · merged ${c.merged} · live sessions ${c.live} · WIP free ${c.wipFree}/${c.wipCap}${hasLab(c) ? ` · awaiting-lab ${c.awaitingLab} · verifying ${c.verifying}` : ''}${hasReview(c) ? ` · awaiting-reviewer ${c.awaitingReviewer} · reviewing ${c.reviewing}` : ''}`);
  lines.push('');
  if (r.alarms.length) {
    lines.push('**Alarms**');
    for (const a of r.alarms) lines.push(`- ${a.code}${a.issue ? ` (#${a.issue})` : ''}: ${a.detail}`);
    lines.push('');
  }
  lines.push(...decidedLines(r));
  if (r.launched.length) {
    lines.push('**Launched**');
    for (const l of r.launched) lines.push(`- ${l.id} (#${l.issue}) → worker:${l.worker} ${l.mode} tier=${l.tier} attempt=${l.attempt} on ${l.branch}${l.ci && l.ci.gate === 'external' ? ` · CI external: ${l.ci.verifiedBy}` : ''}${standardsNote(l.standards)}`);
    lines.push('');
  }
  if (r.reaped.length) {
    lines.push('**Reaped**');
    for (const x of r.reaped) lines.push(`- ${x.id} (#${x.issue}) attempt ${x.attempt}: ${x.outcome} — ${x.detail}`);
    lines.push('');
  }
  if (r.escalations.length) {
    lines.push('**Escalations**');
    for (const e of r.escalations) lines.push(`- ESCALATE ${e.package} n=${e.n} ${e.from}->${e.to} reason=${e.reason}`);
    lines.push('');
  }
  if (r.verify && r.verify.length) {
    lines.push('**Verify**');
    for (const v of r.verify) lines.push(`- ${v.target}#${v.pr}: ${v.action}${v.detail ? ` — ${v.detail}` : ''}`);
    lines.push('');
  }
  if (r.review && r.review.length) {
    lines.push('**Review**');
    for (const v of r.review) lines.push(`- ${v.target}#${v.pr}: ${v.action}${v.detail ? ` — ${v.detail}` : ''}`);
    lines.push('');
  }
  // The merge stage's notes (merge.js): what merged, or would in a dry run,
  // then every PR it held, skipped, refused or failed, with the reason.
  const merged = (r.merge || []).filter(m => m.action === 'merged' || m.action === 'would-merge');
  const notMerged = (r.merge || []).filter(m => m.action !== 'merged' && m.action !== 'would-merge');
  if (merged.length) {
    lines.push('**Merged**');
    for (const m of merged) lines.push(`- ${m.target}#${m.pr}: ${m.action}${m.detail ? ` — ${m.detail}` : ''}`);
    lines.push('');
  }
  if (notMerged.length) {
    lines.push('**Not merged**');
    for (const m of notMerged) lines.push(`- ${m.target}#${m.pr}: ${m.action}${m.detail ? ` — ${m.detail}` : ''}`);
    lines.push('');
  }
  // The ready stage's PRs a person is the next step on (cycle.js readyStage),
  // present only with readyForReview.
  const ready = (r.ready || []).filter(x => x.ready);
  if (ready.length) {
    lines.push('**Ready for review**');
    for (const x of ready) lines.push(`- ${x.target}#${x.pr}: ${x.state}${x.change !== 'none' ? ` (${x.change})` : ''}`);
    lines.push('');
  }
  // The refusal stage's rows (cycle.js refusalStage, F0.9): each command a
  // session reaped this cycle was refused, its rule, and approved or asked.
  if (r.refused && r.refused.length) {
    lines.push('**Refused commands**');
    for (const x of r.refused) lines.push(`- ${x.id} (#${x.issue}): \`${x.command}\` — rule ${x.rule} — ${x.status}`);
    lines.push('');
  }
  if (r.parked && r.parked.length) {
    lines.push('**Parked (coordinator decision needed)**');
    for (const p of r.parked) lines.push(`- ${p.id} (#${p.issue}): ${p.detail}`);
    lines.push('');
  }
  if (r.held && r.held.length) {
    lines.push('**Held**');
    for (const h of r.held) lines.push(`- ${h.id} (#${h.number}): ${h.why}`);
    lines.push('');
  }
  if (r.promoted && r.promoted.length) lines.push(`**Promoted to cell:queued:** ${r.promoted.map(p => `${p.id} (#${p.number})`).join(', ')}`, '');
  if (r.assigned && r.assigned.length) lines.push(`**Assigned:** ${r.assigned.map(a => `#${a.number}→worker:${a.worker}`).join(', ')}`, '');
  if (r.sync && r.sync.changes && r.sync.changes.length) lines.push(`**Labels derived:** ${r.sync.changes.map(s => `#${s.number} ${s.from || 'none'}→${s.to}`).join(', ')}`, '');
  const epic = epicLines(r.epic);
  if (epic.length) lines.push(...epic, '');
  lines.push(`streak ${r.streak}${r.latched ? ` — LATCHED (${r.latched.reason}); run \`fleet resume --reason ...\` to continue` : ''}`);
  if (r.dryRun) lines.unshift('_dry run: nothing was written_', '');
  return lines.join('\n');
}

// The machine-readable summary post() appends to the epic comment, so a reader
// on another machine reads the cycle without parsing the Markdown. render()
// stays byte-for-byte what it was (verify-stage.test.sh pins it). Past
// SUMMARY_MAX bytes the launched rows are dropped and truncated is set.
const SUMMARY_MAX = 8192;
// "<" and ">" are escaped so no value can close the HTML comment early;
// JSON.parse reads the escapes back as the same characters.
const summaryComment = s => `<!-- fleet-cycle-summary: ${JSON.stringify(s).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} -->`;

function summaryBlock(r) {
  const s = {
    cycleId: r.cycleId,
    at: r.at,
    outcome: r.outcome,
    counts: r.counts,
    streak: r.streak,
    latched: r.latched || null,
    alarms: (r.alarms || []).map(a => ({ code: a.code, issue: a.issue === undefined ? null : a.issue })),
    launched: r.launched || [],
  };
  const full = summaryComment(s);
  if (Buffer.byteLength(full) <= SUMMARY_MAX) return full;
  const { launched, ...rest } = s;
  return summaryComment({ ...rest, truncated: true });
}

// post(tracker, cfg, report) -> { ok, skipped?, error? }
function post(tracker, cfg, report) {
  const existing = tracker.listComments(cfg.repo, cfg.epic);
  if (existing.ok && existing.comments.some(c => String(c.body || '').includes(MARKER(report.cycleId)))) return { ok: true, skipped: true };
  const r = tracker.comment(cfg.repo, cfg.epic, `${render(report)}\n${summaryBlock(report)}`);
  return r.ok ? { ok: true, url: r.url } : { ok: false, error: r.error };
}

module.exports = { render, summarize, post, MARKER };
