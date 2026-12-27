'use strict';

/*
 * Which open PRs wait on a person, and which still wait on fleet: a port of
 * EDI-Automation's tools/fleet/pr-ready.jq (#241). The cycle (cycle.js) labels
 * the first `ready-for-review` and takes the label off the others, when the
 * config sets readyForReview.
 *
 * classify({ prs, live, held, records }) -> [{ number, title, ready, state }]
 *   prs      the open PRs against a target's base ref, as tracker.js
 *            listOpenPullsForReview reads them: number, title, headRefName,
 *            headRefOid, statusCheckRollup, comments [{ body }], labels
 *   live     head branches with a live fleet worker on this machine (an
 *            external worker's session is on another machine and is not seen)
 *   held     PR numbers whose package is held: re-dispatched maxEscalations
 *            times, without agent-ready, or held by the cycle for a person
 *   records  the target's state.review[<repo>].failed:
 *            { <pr>: { <reviewer>: { headSha, kind } } }
 * live and held may be arrays or Sets. Pure: no tracker, no state.
 *
 * Each PR gets the first rule that matches:
 *   [WIP] or [BLOCKED] title          not ready  marked <M>
 *   live worker on the head branch    not ready  worker running
 *   not [READY], no checks            ready      not a package PR (no CI checks)
 *   CI not green                      not ready  CI <red|running>
 *   not [READY]                       ready      not a package PR
 *   not verified at head              not ready  no VERIFIED stamp at <sha>
 *   REVIEWED at head                  ready      reviewer passed
 *   review failed at head, held       ready      review failed at <sha>; package held ...
 *   review failed at head             not ready  rework pending
 *   invalid/timeout/wrote at head     ready      no valid review at head (<kind>); ...
 *   otherwise                         not ready  reviewer not finished at head
 * Green is every check SUCCESS, SKIPPED or NEUTRAL; as in pr-ready.jq's all(),
 * a [READY] PR with no checks is green.
 * Verified at head is stamp.js's rule (verifiedAtHead): a comment whose first
 * line is a VERIFIED stamp at the head, or a green CI run at the head
 * (ciEvidence: every check but the stamp check passed, and one ran). A stamp
 * is needed only when the checks ran outside CI. A stamp.js without
 * ciEvidence leaves the stamp the only evidence.
 */

const path = require('path');
const { defaultPluginRoot } = require('./config');

// The stamp patterns have one definition, the plugin's stamp.js. The cycle
// passes the module from cfg.scriptsDir; without one, the sibling plugin's.
function stampModule(stamp) {
  if (stamp) return stamp;
  const root = defaultPluginRoot();
  if (!root) throw new Error('ready.js: no stamp.js given and no agentic-work-packages plugin found beside fleet');
  return require(path.join(root, 'skills', 'agentic-work-packages', 'assets', 'scripts', 'stamp.js'));
}
// review.js posts this on a failed verdict: "Review by <name> failed at <sha>."
const REVIEW_FAILED = /^Review by \S+ failed at ([0-9a-f]{40})\b/gm;
const MARKER = /^\s*\[(WIP|BLOCKED)\]/i;
const READY = /^\s*\[READY\]/;
const GREEN = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
// A check that has not concluded: a CheckRun with no conclusion yet, or a
// StatusContext still PENDING / EXPECTED.
const RUNNING = new Set(['', 'PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED']);
const NO_VALID = new Set(['invalid', 'timeout', 'wrote']);

const short = sha => String(sha || '').slice(0, 7);
const asSet = x => (x instanceof Set ? x : new Set(x || []));
const bodies = pr => (pr.comments || []).map(c => String(typeof c === 'string' ? c : (c && c.body) || ''));
// A CheckRun reports conclusion (empty until it completes); a StatusContext, state.
const checkValue = c => String((c && (c.conclusion || c.state)) || '').toUpperCase();

function ciState(checks) {
  const values = checks.map(checkValue);
  if (values.every(v => GREEN.has(v))) return null;
  return values.some(v => !GREEN.has(v) && !RUNNING.has(v)) ? 'red' : 'running';
}

function classifyOne(pr, live, held, records, VERIFIED, REVIEWED, ciVerified) {
  const title = String(pr.title || '');
  const head = pr.headRefOid;
  const out = (ready, state) => ({ number: pr.number, title, ready, state });

  const marker = MARKER.exec(title);
  if (marker) return out(false, `marked [${marker[1].toUpperCase()}]`);
  if (live.has(pr.headRefName)) return out(false, 'worker running');
  const pkg = READY.test(title);
  const checks = pr.statusCheckRollup || [];
  if (!pkg && !checks.length) return out(true, 'not a package PR (no CI checks)');
  const ci = ciState(checks);
  if (ci) return out(false, `CI ${ci}`);
  if (!pkg) return out(true, 'not a package PR');

  const texts = bodies(pr);
  const verified = texts.some(b => { const m = VERIFIED.exec(b.split('\n')[0]); return Boolean(m) && m[2] === head; })
    || ciVerified(checks);
  if (!verified) return out(false, `no VERIFIED stamp at ${short(head)}`);
  const at = re => texts.some(b => [...b.matchAll(re)].some(m => m[m.length - 1] === head));
  if (at(REVIEWED)) return out(true, 'reviewer passed');

  const rec = Object.values((records && records[pr.number]) || {}).filter(x => x && x.headSha === head);
  if (rec.some(x => x.kind === 'failed') || at(REVIEW_FAILED)) {
    return held.has(pr.number)
      ? out(true, `review failed at ${short(head)}; package held, fleet will not send it back`)
      : out(false, 'rework pending');
  }
  const none = rec.find(x => NO_VALID.has(x.kind));
  if (none) return out(true, `no valid review at head (${none.kind}); fleet will not review again`);
  return out(false, 'reviewer not finished at head');
}

function classify({ prs, live, held, records, stamp } = {}) {
  const s = stampModule(stamp);
  // VERIFIED counts as a comment's first line only, so without the m flag;
  // REVIEWED on any line, as stamp.js currentReviews reads it.
  const VERIFIED = new RegExp(s.STAMP.source);
  const REVIEWED = new RegExp(s.REVIEW_STAMP.source, 'gm');
  const ciVerified = typeof s.ciEvidence === 'function' ? checks => s.ciEvidence(checks).ok : () => false;
  const l = asSet(live);
  const h = asSet(held);
  return (prs || []).map(pr => classifyOne(pr, l, h, records || {}, VERIFIED, REVIEWED, ciVerified));
}

module.exports = { classify, ciState };
