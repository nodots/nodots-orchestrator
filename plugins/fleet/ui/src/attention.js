// What needs a person, from what the UI already reads: the package rows
// (GET /api/fleets/:id/packages), the session state (…/sessions), the open
// alarms (…/alarms) and the stop limit of the config (…/config). Pure, so the
// Now view and its tests share it.
//
// An item: { key, level, kind, title, reason, pkg?, pr?, fleetId }
//   level  error   the fleet is stopped or alarmed, or a package cannot go on
//          warning a package waits on a person to fix or decide
//          info    a step a person takes for work to move: merge, an outside PR
//   kind   alarm | latched | streak | ci-failing | stamp-stale | blocked |
//          stalled | scope | merge | outside-dep

import { ciSummary } from './views/Board.jsx';

const LEVEL_ORDER = { error: 0, warning: 1, info: 2 };

function prText(pr) { return `${pr.repo}#${pr.number}`; }

// The items of one package row.
export function packageItems(fleetId, p) {
  if (!p || p.state !== 'OPEN' || p.merged) return [];
  const out = [];
  const item = (kind, level, reason, extra = {}) => out.push({
    key: `${fleetId}/${p.issue}/${kind}`, fleetId, kind, level, reason,
    title: `${p.id} #${p.issue}`, pkg: { id: p.id, issue: p.issue, title: p.title, branch: p.branch || null }, ...extra,
  });
  const pr = p.pr && p.pr.state === 'OPEN' ? p.pr : null;
  const ci = pr ? ciSummary(pr.ci) : null;

  if (p.problems && p.problems.length) item('scope', 'error', `SCOPE.json cannot be read: ${p.problems[0]}`);
  if (p.status === 'cell:blocked') item('blocked', 'warning', 'blocked: read its BLOCKER.md and decide');
  if (ci && ci.key === 'fail') item('ci-failing', 'warning', `CI failing on ${prText(pr)} (${ci.detail})`, { pr });
  if (pr && p.stamp && !p.stamp.current && (!ci || ci.key !== 'fail')) {
    item('stamp-stale', 'warning', `VERIFIED stamp on ${prText(pr)} names an older commit`, { pr });
  }
  if (pr && !pr.isDraft && ci && ci.key === 'pass' && p.status !== 'cell:blocked') {
    item('merge', 'info', `${prText(pr)} is ready: CI passing, merge it`, { pr });
  }
  if (p.status === 'cell:active' && !p.session && !p.pr) {
    item('stalled', 'warning', 'labeled active, with no worker session and no PR');
  }
  const outside = (p.deps || []).filter(d => d.id === null && !d.merged);
  if (p.status === 'cell:queued' && outside.length) {
    item('outside-dep', 'info', `waits on ${outside.map(d => d.branch).join(', ')}, which no package of this epic builds`, { branches: outside.map(d => d.branch) });
  }
  return out;
}

// The items of a fleet's run state: the stop latch, an EXHAUSTION streak one
// cycle from the latch, and each open alarm.
export function fleetItems(fleetId, { sessions, alarms, limit } = {}) {
  const out = [];
  if (sessions && sessions.latched) {
    out.push({ key: `${fleetId}/latched`, fleetId, kind: 'latched', level: 'error', title: 'fleet stopped',
      reason: `the stop latch is set${sessions.latched.reason ? `: ${sessions.latched.reason}` : ''}; clear it to run cycles again` });
  } else if (sessions && Number.isFinite(sessions.streak) && Number.isFinite(limit) && sessions.streak > 0 && sessions.streak >= limit - 1) {
    out.push({ key: `${fleetId}/streak`, fleetId, kind: 'streak', level: 'warning', title: 'no movement',
      reason: `${sessions.streak} cycles without movement; the fleet latches at ${limit}` });
  }
  for (const a of (alarms && alarms.open) || []) {
    out.push({ key: `${fleetId}/alarm/${a.code}/${a.issue ?? ''}`, fleetId, kind: 'alarm', level: 'error',
      title: a.code, alarm: a, reason: a.issue ? `issue #${a.issue}, open since ${a.firstSeen}` : `open since ${a.firstSeen}` });
  }
  return out;
}

export function sortItems(items) {
  return [...items].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]
    || String(a.fleetId).localeCompare(String(b.fleetId)) || String(a.key).localeCompare(String(b.key)));
}

// The live state of a fleet: its running sessions, its last cycle, and the
// open PRs whose CI is running.
export function liveOf({ packages, sessions, cycles }) {
  const rows = (packages && packages.packages) || [];
  return {
    sessions: (sessions && sessions.sessions) || [],
    lastCycle: cycles && Array.isArray(cycles.cycles) && cycles.cycles.length ? cycles.cycles[0] : null,
    ciRunning: rows.filter(p => p.pr && p.pr.state === 'OPEN' && ciSummary(p.pr.ci)?.key === 'pending')
      .map(p => ({ id: p.id, issue: p.issue, pr: p.pr, ci: ciSummary(p.pr.ci) })),
  };
}
