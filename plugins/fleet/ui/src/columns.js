// The Board's columns, by a package's cell: label. Shared by the Board and the
// summary tiles, so the two never count differently.

// Merged is no column: a merged package is history. placeOf still answers
// 'merged' for one, and the Board lists them in a collapsed section.
export const COLUMNS = [
  { key: 'backlog', label: 'Backlog' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'queued', label: 'Queued' },
  { key: 'active', label: 'Active' },
  { key: 'review', label: 'Awaiting review' },
];

const BY_LABEL = {
  'cell:queued': 'queued',
  'cell:active': 'active',
  'cell:blocked': 'blocked',
  'cell:awaiting-review': 'review',
  'cell:awaiting-reviewer': 'review',
  'cell:awaiting-lab': 'review',
  'cell:merged': 'merged',
};

// The column key for a cell: label, or null for no label or one no column holds.
export function columnOf(status) {
  return Object.hasOwn(BY_LABEL, status) ? BY_LABEL[status] : null;
}

export const isBlocked = status => status === 'cell:blocked';

// The open alarms (row.alarms, G0.2) that stop a package from launching.
export const isLaunchAlarm = a => Boolean(a) && typeof a.code === 'string' && (a.code === 'unlaunchable' || a.code.startsWith('launch-'));

// Where the Board puts a row: a column key; 'blocked' for an open package that
// needs the operator (cell:blocked, a fault: faultOf, or an open unlaunchable or
// launch-* alarm on its row), in no other column; 'backlog' for a package with
// no cell: label (not yet promoted); 'other' for an open issue that is not a
// package (no cell: label, no SCOPE.json); 'merged' for a closed package that
// merged, whatever its label says, which no column holds; or null for any
// other closed issue, which is not shown.
export function placeOf(p) {
  if (p.state === 'CLOSED') return p.merged ? 'merged' : null;
  if (p.package === false && columnOf(p.status) === null) return 'other';
  if (isBlocked(p.status) || faultOf(p) !== null) return 'blocked';
  if (Array.isArray(p.alarms) && p.alarms.some(isLaunchAlarm)) return 'blocked';
  return columnOf(p.status) || 'backlog';
}

// Why a package is a fault rather than ordinary backlog, or null: its
// SCOPE.json has problems, its cell: label is one no column holds, or it has a
// PR the sync has not labeled.
export function faultOf(p) {
  if (Array.isArray(p.problems) && p.problems.length > 0) return `SCOPE.json: ${p.problems[0]}`;
  if (p.status && columnOf(p.status) === null) return `unknown label ${p.status}`;
  if (!p.status && p.pr) return `PR #${p.pr.number} has no cell: label`;
  return null;
}

// { total, backlog, blocked, queued, active, review, merged, launchable }: the
// packages the Board shows, in its columns and its Merged section. blocked
// counts the Blocked column.
export function countPackages(packages) {
  const n = { total: 0, backlog: 0, blocked: 0, queued: 0, active: 0, review: 0, merged: 0, launchable: 0 };
  for (const p of packages) {
    const place = placeOf(p);
    if (place === null || place === 'other') continue;
    n.total += 1;
    n[place] += 1;
    if (p.launchable) n.launchable += 1;
  }
  return n;
}
