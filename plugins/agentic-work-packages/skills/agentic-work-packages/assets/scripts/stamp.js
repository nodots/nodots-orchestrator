'use strict';
// The one definition of the VERIFIED and REVIEWED stamps and of what makes each
// current, and of when a PR is verified at its head (verifiedAtHead). Callers:
// sync-cells.sh (label derivation), scripts/check-stamp.js (PR check), and
// fleet's ready.js and merge.js.

const STAMP = /^VERIFIED:\s*(\S.*?)\s+@\s+([0-9a-f]{40})\s*$/m;
const REVIEW_STAMP = /^REVIEWED:\s*(\S.*?)\s+@\s+([0-9a-f]{40})\s*$/m;

// A stamp is current only when it names the PR's head sha. Any push after the
// stamp changes that sha and voids the evidence.
function currentStamp(pr) {
  if (!pr || !pr.headSha) return null;
  for (const body of pr.comments || []) {
    const m = STAMP.exec(String(body));
    if (m && m[2] === pr.headSha) return { suite: m[1], sha: m[2] };
  }
  return null;
}

// The stamp check's own job name (.github/workflows/stamp-check.yml). It judges
// the evidence and is never part of it, so the CI half of the rule skips it.
const STAMP_CHECK = 'READY PRs carry a current VERIFIED stamp';
const RAN = new Set(['SUCCESS', 'NEUTRAL', 'PASS']);
const SKIPPED = new Set(['SKIPPED', 'SKIPPING']);
// One check as gh reports it: a CheckRun from statusCheckRollup (name,
// conclusion, empty until it completes), a StatusContext (context, state), or
// a `gh pr checks` row (name, state, bucket).
const checkName = c => String((c && (c.name || c.context)) || '');
const checkResult = c => String((c && (c.conclusion || c.state || c.bucket)) || '').toUpperCase();

// ciEvidence(checks, { exclude }) -> { ok, ran, failing }
// ok when every check other than <exclude> (the stamp check) has completed and
// passed (SUCCESS, SKIPPED or NEUTRAL) and at least one of them ran, that is,
// did not skip. failing names each other check as "<name> <result>".
function ciEvidence(checks, { exclude = STAMP_CHECK } = {}) {
  const others = (Array.isArray(checks) ? checks : []).filter(c => checkName(c) !== exclude);
  const failing = others
    .filter(c => !RAN.has(checkResult(c)) && !SKIPPED.has(checkResult(c)))
    .map(c => `${checkName(c) || '(unnamed check)'} ${checkResult(c) || 'PENDING'}`);
  const ran = others.filter(c => RAN.has(checkResult(c))).length;
  return { ok: failing.length === 0 && ran > 0, ran, failing };
}

// The rule: a [READY] PR is verified at its head when (a) a current VERIFIED
// stamp is there, or (b) the checks at the head meet ciEvidence. A stamp is
// needed only when the checks ran outside CI.
// pr: { headSha, comments, checks } -> { by: 'stamp', suite, sha } |
//   { by: 'ci', sha, ran } | null
function verifiedAtHead(pr) {
  const stamp = currentStamp(pr);
  if (stamp) return { by: 'stamp', suite: stamp.suite, sha: stamp.sha };
  if (!pr || !pr.headSha) return null;
  const ci = ciEvidence(pr.checks);
  return ci.ok ? { by: 'ci', sha: pr.headSha, ran: ci.ran } : null;
}

// Every REVIEWED stamp at the head, in comment order, one per reviewer name: a
// reviewer that stamps twice is still one review.
function currentReviews(pr) {
  if (!pr || !pr.headSha) return [];
  const all = new RegExp(REVIEW_STAMP.source, 'gm');
  const seen = new Set();
  const reviews = [];
  for (const body of pr.comments || []) {
    for (const m of String(body).matchAll(all)) {
      if (m[2] !== pr.headSha || seen.has(m[1])) continue;
      seen.add(m[1]);
      reviews.push({ reviewer: m[1], sha: m[2] });
    }
  }
  return reviews;
}

// A null policy is met: a repo that declares no review policy needs none.
// `reviews` is currentReviews' output, already one per reviewer.
function reviewMet(policy, reviews) {
  if (!policy) return true;
  return reviews.length >= policy.passes;
}

module.exports = { STAMP, REVIEW_STAMP, STAMP_CHECK, currentStamp, ciEvidence, verifiedAtHead, currentReviews, reviewMet };
