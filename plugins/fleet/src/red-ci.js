'use strict';

/*
 * The red-CI stage (#265): a [READY] package PR whose required checks fail
 * goes back to the worker that opened it, at the same tier. It is a dispatch and counts toward maxEscalations, as a failed review
 * is, and the reason names the check, the run and the failed step.
 *
 * A PR is sent back when all of these hold:
 *   - it is a [READY]: PR, not a draft, and the sync derived
 *     cell:awaiting-review (stamped, the review policy met) or cell:active (no
 *     current VERIFIED stamp). A PR that waits on a reviewer, the lab or a
 *     BLOCKER.md is not the worker's;
 *   - a required check failed at its head, and no required check is pending. On
 *     a branch with no required check, every check counts. The stamp check
 *     judges the evidence, not the code, and never counts;
 *   - its session on this machine is closed.
 *
 * Once per head: state.redCi[<target repo>][<pr>] is the head acted on. A push
 * is judged afresh; a rerun that fails again at the same head is not.
 *
 * The PR list carries the head's check rollup (tracker.js PR_FIELDS), so the
 * checks are read only for a PR whose rollup is red. A forge whose list has no
 * rollup (Gitea) is asked per PR.
 *
 * Dry run: nothing is recorded and nothing is requested; the report says what
 * would be sent back.
 */

const path = require('path');
const scope = require('./scope');

const short = sha => String(sha).slice(0, 7);
const oneLine = (s, n = 80) => String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const RUN = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/;

// Whether the list's rollup rules out a failed check at the head.
function notRed(pull) {
  if (pull.commits === undefined) return false;   // not in this forge's list
  const last = pull.commits && Array.isArray(pull.commits.nodes) ? pull.commits.nodes[0] : null;
  const roll = last && last.commit ? last.commit.statusCheckRollup : null;
  return !roll || !['FAILURE', 'ERROR'].includes(String(roll.state).toUpperCase());
}

// redChecks(tracker, repo, pr, stampCheck) -> { ok, red: [check], pending } | { ok:false, error }
function redChecks(tracker, repo, pr, stampCheck) {
  let c = tracker.prChecks(repo, pr, { required: true });
  if (!c.ok && /no required checks/i.test(String(c.error))) c = tracker.prChecks(repo, pr);
  if (!c.ok) return { ok: false, error: oneLine(c.error, 200) };
  const checks = c.checks.filter(x => x.name !== stampCheck);
  return { ok: true, red: checks.filter(x => x.bucket === 'fail'), pending: checks.some(x => x.bucket === 'pending') };
}

// What failed, for the worker: "<check> failed at <sha> (run <id>, step <name>)".
// A run or a step that cannot be read is left out.
function describe(tracker, repo, check, sha) {
  const m = RUN.exec(String(check.link || ''));
  const step = m && m[2] ? tracker.failedStep(repo, m[1], m[2]) : null;
  const where = [m ? `run ${m[1]}` : null, step ? `step ${oneLine(step)}` : null].filter(Boolean).join(', ');
  return `${oneLine(check.name) || 'a check'} failed at ${short(sha)}${where ? ` (${where})` : ''}`;
}

// stage(ctx) -> { requests: [{ session, next: 'ci-failed', reason }] }
// ctx: { cfg, state, apply, tracker, pulls, pullsFailed, sync, alarm, r, pending }
// pending: the re-dispatch requests already made this cycle. Mutates
// state.redCi and r.review.
function stage({ cfg, state, apply, tracker, pulls, pullsFailed = new Set(), sync, alarm, r, pending = [] }) {
  const out = { requests: [] };
  const { STAMP_CHECK } = require(path.join(cfg.scriptsDir, 'stamp.js'));
  const busy = new Set(pending.map(q => q.session && q.session.issue));
  const judged = new Set((sync.rows || []).filter(x => x.to === 'cell:awaiting-review' || x.to === 'cell:active').map(x => x.number));

  for (const t of cfg.targets) {
    if (pullsFailed.has(t.repo)) continue;
    const seen = (state.redCi && state.redCi[t.repo]) || {};
    for (const si of (sync.state && sync.state.issues) || []) {
      if (!si.pr || si.repo !== t.repo || !judged.has(si.number)) continue;
      const p = pulls.find(x => x.repo === t.repo && x.number === si.pr.number);
      if (!p || String(p.state).toUpperCase() !== 'OPEN' || p.isDraft || !/^\[READY\]:/.test(String(p.title || '')) || p.headRefOid !== si.pr.headSha) continue;
      const head = p.headRefOid;
      if (seen[p.number] === head || notRed(p)) continue;
      const s = state.sessions[si.number];
      if (s && (s.status !== 'closed' || busy.has(s.issue))) continue;   // judged again next cycle

      const note = (action, detail) => r.review.push({ target: t.repo, pr: p.number, action, detail });
      const id = scope.packageId(si.title) || `#${si.number}`;
      const c = redChecks(tracker, t.repo, p.number, STAMP_CHECK);
      if (!c.ok) {
        // No checks at all is not red; any other failed read is said.
        if (!/no checks reported/i.test(c.error)) note('ci-unread', `${id}: gh pr checks: ${c.error}; read again next cycle`);
        continue;
      }
      if (!c.red.length || c.pending) continue;
      const more = c.red.length > 1 ? `, and ${c.red.length - 1} more failed` : '';
      if (!apply) { note('would-ci-rework', `${id}: ${oneLine(c.red[0].name)} failed at ${short(head)}${more}`); continue; }

      const what = `${describe(tracker, t.repo, c.red[0], head)}${more}`;
      state.redCi = state.redCi || {};
      state.redCi[t.repo] = { ...(state.redCi[t.repo] || {}), [p.number]: head };
      if (!s) {
        alarm('ci-redispatch-failed', `${id}: ${what} on ${t.repo}#${p.number}, but there is no session record on this machine, so nobody is re-dispatched`, si.number);
        continue;
      }
      note('ci-rework', `${id}: ${what}`);
      out.requests.push({ session: s, next: 'ci-failed', reason: `ci-failed: ${what}; fix it on PR #${p.number}` });
    }
  }
  return out;
}

module.exports = { stage };
