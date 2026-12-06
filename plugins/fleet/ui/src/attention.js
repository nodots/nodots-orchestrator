// What needs a person, from what the UI already reads: the package rows
// (GET /api/fleets/:id/packages), the session state (…/sessions), the open
// alarms (…/alarms) and the stop limit of the config (…/config). Pure, so the
// Now view and its tests share it.
//
// An item: { key, level, kind, title, reason, pkg?, pr?, fleetId, step? }
//   level  error   the fleet is stopped or alarmed, or a package cannot go on
//          warning a package waits on a person to fix or decide
//          info    a step a person takes for work to move: merge, an outside PR
//   kind   alarm | latched | streak | ci-failing | stamp-stale | blocked |
//          stalled | scope | merge | outside-dep | waiting | in-progress
//          (in-progress: a coordinator works on a blocked package now)
//   step   planItems' order: 1 is the item to act on first; a waiting item
//          has none, as nothing a person does on it moves it

import { ciSummary } from './views/Board.jsx';

// The order a person acts in: an alarm and a lane the fleet cannot read
// first; a merge before the work it unblocks; the stop latch after every other
// step of its fleet, since cleared first the next cycles latch it again.
const KIND_ORDER = ['alarm', 'scope', 'merge', 'blocked', 'ci-failing', 'stalled', 'stamp-stale', 'outside-dep', 'streak', 'latched', 'in-progress', 'waiting'];

function prText(pr) { return `${pr.repo}#${pr.number}`; }

// The items of one package row.
export function packageItems(fleetId, p) {
  if (!p || p.state !== 'OPEN' || p.merged) return [];
  const out = [];
  const item = (kind, level, reason, extra = {}) => out.push({
    key: `${fleetId}/${p.issue}/${kind}`, fleetId, kind, level, reason,
    title: `${p.id} #${p.issue}`, pkg: { id: p.id, issue: p.issue, title: p.title, branch: p.branch || null, allowedPaths: p.allowedPaths || [], forbiddenPaths: p.forbiddenPaths || [], problems: p.problems || [], sessionLive: Boolean(p.sessionLive), coordinators: p.coordinators || [] }, ...extra,
  });
  const pr = p.pr && p.pr.state === 'OPEN' ? p.pr : null;
  const ci = pr ? ciSummary(pr.ci) : null;

  if (p.problems && p.problems.length) item('scope', 'error', `SCOPE.json cannot be read: ${p.problems[0]}`);
  // A worker runs for it now: it is under Running now, and nothing here asks
  // a person until that session ends.
  if (p.sessionLive) return out;
  // Blocked on a package of the epic that has not merged: no decision moves
  // it; that package's own item does.
  const upstream = (p.deps || []).filter(d => d.id !== null && !d.merged);
  if (p.status === 'cell:blocked' && upstream.length) {
    item('waiting', 'info', `waits on ${upstream.map(d => `${d.id} (#${d.issue})`).join(', ')} to merge; nothing to do here until then`,
      { waitsOn: upstream.map(d => ({ id: d.id, issue: d.issue })) });
    return out;
  }
  // A coordinator works on it now: In progress, not a step; its open asks
  // stay there to answer.
  const coords = p.coordinators || [];
  if (p.status === 'cell:blocked' && coords.length) {
    item('in-progress', 'info', `${coords.length === 1 ? 'a coordinator works' : `${coords.length} coordinators work`} on it: ${coords.map(c => `on ${c.branch}${c.onBranch ? ' (the package branch)' : ''}`).join('; ')}`);
  } else if (p.status === 'cell:blocked') item('blocked', 'warning', 'blocked: read its BLOCKER.md and decide');
  if (ci && ci.key === 'fail') item('ci-failing', 'warning', `CI failing on ${prText(pr)} (${ci.detail})`, { pr });
  if (pr && p.stamp && !p.stamp.current && (!ci || ci.key !== 'fail')) {
    item('stamp-stale', 'warning', `VERIFIED stamp on ${prText(pr)} names an older commit`, { pr });
  }
  if (pr && !pr.isDraft && ci && ci.key === 'pass' && p.status !== 'cell:blocked') {
    item('merge', 'info', `${prText(pr)} is ready: CI passing, merge it`, { pr });
  }
  if (p.status === 'cell:active' && !p.sessionLive && !p.pr) {
    item('stalled', 'warning', 'labeled active, with no live worker and no PR');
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

// planItems(items) -> the items in the order to act on them, each but a
// waiting one numbered (step). Within a kind, the package more waiting items
// name comes first: acting on it moves the most work. The stop latch's reason
// says to clear it last when its fleet has other steps.
export function planItems(items) {
  const unblocks = item => (item.pkg ? items.filter(w => w.kind === 'waiting' && w.fleetId === item.fleetId && w.waitsOn.some(d => d.issue === item.pkg.issue)).length : 0);
  const sorted = [...items].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || unblocks(b) - unblocks(a)
    || String(a.fleetId).localeCompare(String(b.fleetId)) || String(a.key).localeCompare(String(b.key)));
  let step = 0;
  return sorted.map(i => {
    if (i.kind === 'waiting' || i.kind === 'in-progress') return i;
    step += 1;
    const n = unblocks(i);
    const others = sorted.some(o => o !== i && o.fleetId === i.fleetId && o.kind !== 'waiting' && o.kind !== 'in-progress' && o.kind !== 'latched');
    const reason = i.kind === 'latched' && others ? `${i.reason}; do it after this fleet's other steps, or the next cycles stop it again`
      : n ? `${i.reason}; ${n} waiting ${n === 1 ? 'package moves' : 'packages move'} once this is done` : i.reason;
    return { ...i, step, reason, othersOpen: others };
  });
}

// The paths an option names in backticks: a glob or a file path (one with a
// "/" or an extension), without a ":line" suffix.
export function globsIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/`([^`\s]+)`/g)) {
    const g = m[1].replace(/:\d+(-\d+)?$/, '');
    if ((g.includes('/') || /\.[a-z]{1,5}$/i.test(g)) && !g.startsWith('/') && !g.startsWith('-') && !g.split('/').includes('..') && !/^(origin|feat|fix|test|coord)\//.test(g) && !out.includes(g)) out.push(g);
  }
  return out;
}

// The commands an option names in backticks, as the permission rules that
// allow them: `docker compose` -> Bash(docker compose *); a rule written out,
// `Bash(docker run:*)`, as it is. A path, a glob, an environment assignment
// or a flag is not a command.
export function commandsIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/`([^`]+)`/g)) {
    const c = m[1].trim().replace(/\s+(…|\.\.\.).*$/, '');
    if (/^[A-Z][A-Za-z0-9_]*\([^()\n]+\)$/.test(c)) { if (!out.includes(c)) out.push(c); continue; }
    if (!/^[a-z][\w.-]*( [a-z][\w.-]*)*$/i.test(c) || c.includes('/') || c.includes('=') || /\.[a-z]{1,5}$/i.test(c)) continue;
    const rule = `Bash(${c} *)`;
    if (!out.includes(rule)) out.push(rule);
  }
  return out;
}

// Where a coordinator's change goes, from the option's text: a new branch and
// PR against the base when it names main or another package; else the
// package's own branch, whose PR carries it.
export function coordinatorOnBranch(text) {
  return !/\bon main\b|\bto main\b|separate package|another package|\bre-cut\b|follow-up package/i.test(String(text));
}

// What a BLOCKER.md option asks for, as the action that carries it out:
//   wait        hold until other work merges: nothing to press
//   lane        a path into the lane: Edit lane, then relaunch
//   permission  a command the worker may not run: allow it, then relaunch
//   coordinate  a change outside the lane, on the base: a coordinator session
//   relaunch    a decision the worker acts on: Answer and relaunch
export function optionAction(text) {
  const t = String(text).toLowerCase();
  if (/^(hold|wait)\b/.test(t) || /\buntil\b[^.]*\bmerges?\b/.test(t)) return 'wait';
  if (/allowedpaths|\blane\b|\bwiden/.test(t)) return 'lane';
  const rules = commandsIn(text);
  if (rules.length && (/\ballow(ed|s|list)?\b|\bpermi(t|ssion)/.test(t) || rules.some(r => !r.endsWith(' *)')))) return 'permission';
  if (/\bcoordinator\b|separate package|\bon main\b|\bre-cut\b|\bcommits? (that|the|this)\b/.test(t)) return 'coordinate';
  return 'relaunch';
}

// The live state of a fleet: its worker and coordinator sessions whose
// process is alive, its last cycle, and the open PRs whose CI is running.
export function liveOf({ packages, sessions, cycles }) {
  const rows = (packages && packages.packages) || [];
  return {
    sessions: ((sessions && sessions.sessions) || []).filter(s => s.alive === true),
    coordinators: ((sessions && sessions.coordinatorSessions) || []).filter(s => s.alive === true),
    lastCycle: cycles && Array.isArray(cycles.cycles) && cycles.cycles.length ? cycles.cycles[0] : null,
    ciRunning: rows.filter(p => p.pr && p.pr.state === 'OPEN' && ciSummary(p.pr.ci)?.key === 'pending')
      .map(p => ({ id: p.id, issue: p.issue, pr: p.pr, ci: ciSummary(p.pr.ci) })),
  };
}
