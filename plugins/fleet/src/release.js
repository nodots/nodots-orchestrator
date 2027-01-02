'use strict';

/*
 * fleet release <issue> --reason <text>: take a package's closed session record
 * out of the state, so the next cycle may launch the package again (#265).
 *
 * A closed record blocks a fresh launch, and it should: a package held at
 * maxEscalations or after a repeated vanishing has one. A coordinator who has
 * settled the cause (closed the PR, re-cut the lane in the issue) releases it
 * here instead of editing state.json. The record goes to state.releases with
 * the reason. The dispatch history stays, so the next launch is the next
 * attempt, and a failure after it meets maxEscalations as before.
 *
 * Refused, with nothing changed, for a package with no session, one whose
 * session is not closed (running, parked, waiting on a retry), one without
 * agent-ready, and one with an open or a merged PR on its branch: an open PR
 * goes back to its worker with a REWORK comment, and a merged one is done.
 *
 * Exit: 0 released, or a dry run · 1 refused · 70 a tracker read failed · 79
 * another cycle holds the lock.
 */

const { EXIT } = require('./cycle');

const REFUSED = 1;

// release(cfg, { issue, apply, reason }, { store, tracker, now }) -> { exit, summary, report }
function release(cfg, { issue, apply = false, reason }, { store, tracker, now = () => Date.now() }) {
  const report = { issue, dryRun: !apply, reason };
  const done = (exit, summary) => ({ exit, summary, report });
  const refuse = why => { report.refused = why; return done(REFUSED, `#${issue} is not released: ${why}`); };

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) { report.locked = lock.reason; return done(EXIT.locked, `${lock.reason}; nothing released`); }
  try {
    const state = store.load();
    const s = state.sessions[issue];
    if (!s) return refuse('it has no session record on this machine');
    if (s.status !== 'closed') return refuse(`its session is ${s.status}, not closed`);

    const iss = tracker.viewIssue(cfg.repo, issue);
    if (!iss.ok) return done(EXIT.internal, `#${issue} could not be read: ${iss.error}; nothing released`);
    const labels = (iss.issue.labels || []).map(l => (typeof l === 'string' ? l : l.name));
    if (!labels.includes('agent-ready')) return refuse('it has no agent-ready label');
    const p = tracker.listPulls(s.target, [s.branch]);
    if (!p.ok) return done(EXIT.internal, `the PRs of ${s.target} could not be read: ${p.error}; nothing released`);
    const on = is => p.pulls.find(x => x.headRefName === s.branch && String(x.state).toUpperCase() === is);
    const merged = on('MERGED');
    if (merged) return refuse(`PR #${merged.number} on ${s.branch} is merged`);
    const open = on('OPEN');
    if (open) return refuse(`PR #${open.number} is open; close it, or send its worker back with a REWORK comment`);

    const rec = { at: new Date(now()).toISOString(), id: s.id, issue: s.issue, attempt: s.attempt, outcome: s.outcome, reason };
    report.released = rec;
    if (!apply) return done(EXIT.ok, `dry run: would release ${s.id} (#${issue}, attempt ${s.attempt}, ${s.outcome}); run with --apply`);
    delete state.sessions[issue];
    state.releases = [...(state.releases || []), rec];
    store.save(state);
    return done(EXIT.ok, `${s.id} (#${issue}) released; the next cycle may launch it as attempt ${((state.dispatches || {})[s.id] || []).length + 1}`);
  } finally {
    store.unlock();
  }
}

module.exports = { release };
