// The Board's columns, by a package's cell: label. Shared by the Board and the
// summary tiles, so the two never count differently.

export const COLUMNS = [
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

// { total, queued, active, blocked, review, merged, launchable, unplaced }
export function countPackages(packages) {
  const n = { total: packages.length, queued: 0, active: 0, blocked: 0, review: 0, merged: 0, launchable: 0, unplaced: 0 };
  for (const p of packages) {
    const col = columnOf(p.status);
    if (col) n[col] += 1;
    else n.unplaced += 1;
    if (isBlocked(p.status)) n.blocked += 1;
    if (p.launchable) n.launchable += 1;
  }
  return n;
}
