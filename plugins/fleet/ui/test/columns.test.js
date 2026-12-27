import { expect, test } from 'vitest';
import { COLUMNS, countPackages, faultOf, placeOf } from '../src/columns.js';

// Rows in the shape GET /api/fleets/:id/packages returns (src/ui/model.js).
const row = (over = {}) => ({
  id: 'X', issue: 1, title: 'X', state: 'OPEN', status: null, worker: null, problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false, package: true, ...over,
});
const PR = { repo: 'acme/web', number: 7, head: 'a'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/pr/7' };

test('the columns are Backlog, Blocked, Queued, Active, Awaiting review; no Merged column', () => {
  expect(COLUMNS.map(c => c.label)).toEqual(['Backlog', 'Blocked', 'Queued', 'Active', 'Awaiting review']);
  expect(COLUMNS.map(c => c.key)).not.toContain('merged');
  expect(COLUMNS[0].key).toBe('backlog');
});

test('Blocked holds cell:blocked, a SCOPE.json fault, an unknown label, an unlabeled PR and an open launch alarm', () => {
  expect(placeOf(row({ status: 'cell:blocked' }))).toBe('blocked');
  expect(placeOf(row({ status: 'cell:queued', problems: ['SCOPE.json block is not JSON'] }))).toBe('blocked');
  expect(placeOf(row({ status: 'cell:sideways' }))).toBe('blocked');
  expect(placeOf(row({ pr: PR }))).toBe('blocked');
  expect(placeOf(row({ status: 'cell:active', alarms: [{ code: 'launch-trust', detail: 'x' }] }))).toBe('blocked');
  expect(placeOf(row({ status: 'cell:queued', alarms: [{ code: 'unlaunchable', detail: 'x' }] }))).toBe('blocked');
  // Any other alarm leaves the package where its label puts it.
  expect(placeOf(row({ status: 'cell:active', alarms: [{ code: 'stale-session', detail: 'x' }] }))).toBe('active');
  // A not-a-package issue is never blocked, and neither is a closed one.
  expect(placeOf(row({ package: false, alarms: [{ code: 'launch-trust', detail: 'x' }] }))).toBe('other');
  expect(placeOf(row({ state: 'CLOSED', merged: true, status: 'cell:blocked' }))).toBe('merged');
});

test('a closed merged package places in merged, which is not a column', () => {
  expect(placeOf(row({ state: 'CLOSED', merged: true }))).toBe('merged');
  expect(COLUMNS.some(c => c.key === 'merged')).toBe(false);
});

test('a package with no cell: label is in Backlog; not-a-package and closed are unchanged', () => {
  expect(placeOf(row())).toBe('backlog');
  expect(placeOf(row({ package: false }))).toBe('other');
  expect(placeOf(row({ state: 'CLOSED' }))).toBe(null);
  expect(placeOf(row({ state: 'CLOSED', merged: true }))).toBe('merged');
  expect(placeOf(row({ status: 'cell:queued' }))).toBe('queued');
});

test('faultOf: ordinary backlog is no fault', () => {
  expect(faultOf(row({ depsMerged: false, deps: [{ branch: 'feat/a', id: 'A', issue: 2, merged: false }] }))).toBe(null);
  expect(faultOf(row({ status: 'cell:queued' }))).toBe(null);
  expect(faultOf(row({ status: 'cell:blocked', pr: PR }))).toBe(null);
});

test('faultOf: SCOPE.json problems, an unknown cell: label, and an unlabeled PR each name the reason', () => {
  expect(faultOf(row({ problems: ['SCOPE.json block is not JSON', 'second'] }))).toBe('SCOPE.json: SCOPE.json block is not JSON');
  expect(faultOf(row({ status: 'cell:sideways' }))).toBe('unknown label cell:sideways');
  expect(faultOf(row({ pr: PR }))).toBe('PR #7 has no cell: label');
});

test('countPackages: backlog counts in total; closed and not-a-package count nowhere', () => {
  const n = countPackages([
    row({ id: 'B1' }),
    row({ id: 'B2', status: 'cell:sideways' }),
    row({ id: 'Q1', status: 'cell:queued' }),
    row({ id: 'N1', package: false }),
    row({ id: 'C1', state: 'CLOSED' }),
  ]);
  expect(n.backlog).toBe(1);
  expect(n.blocked).toBe(1);
  expect(n.queued).toBe(1);
  expect(n.total).toBe(3);
  expect(n).not.toHaveProperty('unplaced');
});

test('countPackages: Blocked counts the Blocked column, and Active holds no blocked package', () => {
  const n = countPackages([
    row({ id: 'A1', status: 'cell:active' }),
    row({ id: 'K1', status: 'cell:blocked' }),
    row({ id: 'A2', status: 'cell:active', alarms: [{ code: 'launch-worktree', detail: 'x' }] }),
    row({ id: 'M1', state: 'CLOSED', merged: true }),
  ]);
  expect(n.active).toBe(1);
  expect(n.blocked).toBe(2);
  expect(n.merged).toBe(1);
  expect(n.total).toBe(4);
});
