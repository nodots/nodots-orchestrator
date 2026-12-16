// The Board's columns, by a package's cell: label. Shared by the Board and the
// summary tiles, so the two never count differently.

export const COLUMNS = [
  { key: 'backlog', label: 'Backlog' },
  { key: 'queued', label: 'Queued' },
  { key: 'active', label: 'Active' },
  { key: 'review', label: 'Awaiting review' },
  { key: 'merged', label: 'Merged' },
];

const BY_LABEL = {
  'cell:queued': 'queued',
  'cell:active': 'active',
  'cell:blocked': 'active',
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

// Where the Board puts a row: a column key; 'backlog' for a package whose
// cell: label is missing or unknown (not yet promoted, or a fault: faultOf);
// 'other' for an open issue that is not a package (no cell: label, no
// SCOPE.json); or null for a closed issue, which is not shown. A closed package
// that merged is history: it counts in Merged, whatever its label says.
export function placeOf(p) {
  if (p.state === 'CLOSED') return p.merged ? 'merged' : null;
  const col = columnOf(p.status);
  if (col) return col;
  return p.package === false ? 'other' : 'backlog';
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

// { total, backlog, queued, active, blocked, review, merged, launchable }:
// the packages the Board shows in its columns.
export function countPackages(packages) {
  const n = { total: 0, backlog: 0, queued: 0, active: 0, blocked: 0, review: 0, merged: 0, launchable: 0 };
  for (const p of packages) {
    const place = placeOf(p);
    if (place === null || place === 'other') continue;
    n.total += 1;
    n[place] += 1;
    if (place === 'active' && isBlocked(p.status)) n.blocked += 1;
    if (p.launchable) n.launchable += 1;
  }
  return n;
}
