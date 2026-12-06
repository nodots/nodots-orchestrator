import { expect, test } from 'vitest';
import { fleetItems, liveOf, packageItems, sortItems } from '../src/attention.js';

// The attention queue: each rule, from a package row or a fleet's run state.
const pr = (ci, over = {}) => ({ repo: 'acme/api', number: 9, head: 'a'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/pr/9', ci, ...over });
const row = over => ({ id: 'P', issue: 1, title: 'P title', state: 'OPEN', status: 'cell:active', pr: null, stamp: null, merged: false, session: false, deps: [], problems: [], ...over });
const kinds = p => packageItems('f', row(p)).map(i => `${i.kind}:${i.level}`);
const PASS = { state: 'SUCCESS', pass: 5, fail: 0, pending: 0 };
const FAIL = { state: 'FAILURE', pass: 4, fail: 1, pending: 0 };
const RUN = { state: 'PENDING', pass: 1, fail: 0, pending: 4 };

test('a PR with CI passing is a merge item; failing is a fix item; running is neither', () => {
  expect(kinds({ pr: pr(PASS) })).toEqual(['merge:info']);
  expect(kinds({ pr: pr(FAIL) })).toEqual(['ci-failing:warning']);
  expect(kinds({ pr: pr(RUN) })).toEqual([]);
  expect(kinds({ pr: pr(PASS, { isDraft: true }) })).toEqual([]);
});

test('a stale stamp, a blocked package, a SCOPE problem', () => {
  expect(kinds({ pr: pr(RUN), stamp: { suite: 's', sha: 'b'.repeat(40), current: false } })).toEqual(['stamp-stale:warning']);
  expect(kinds({ status: 'cell:blocked', session: true })).toEqual(['blocked:warning']);
  expect(kinds({ status: 'cell:queued', problems: ['SCOPE.json block is not JSON'] })).toEqual(['scope:error']);
});

test('active with no session and no PR is stalled; with a session it is not', () => {
  expect(kinds({})).toEqual(['stalled:warning']);
  expect(kinds({ session: true })).toEqual([]);
});

test('a queued package waiting on a branch no package builds', () => {
  const items = packageItems('f', row({ status: 'cell:queued', deps: [{ branch: 'feat/row-actions', id: null, issue: null, merged: false }, { branch: 'feat/n3-0', id: 'N3.0', issue: 2, merged: false }] }));
  expect(items.map(i => i.kind)).toEqual(['outside-dep']);
  expect(items[0].reason).toContain('feat/row-actions');
  expect(items[0].reason).not.toContain('feat/n3-0');
});

test('a merged or closed package needs nothing', () => {
  expect(kinds({ merged: true, pr: pr(FAIL) })).toEqual([]);
  expect(kinds({ state: 'CLOSED', status: 'cell:blocked' })).toEqual([]);
});

test('fleet items: the latch, a streak one cycle from it, each open alarm', () => {
  expect(fleetItems('f', { sessions: { streak: 3, latched: { reason: '3 consecutive cycles without movement' } }, limit: 3 })
    .map(i => [i.kind, i.reason])).toEqual([['latched', 'the stop latch is set: 3 consecutive cycles without movement; clear it to run cycles again']]);
  expect(fleetItems('f', { sessions: { streak: 2, latched: null }, limit: 3 }).map(i => i.kind)).toEqual(['streak']);
  expect(fleetItems('f', { sessions: { streak: 1, latched: null }, limit: 3 })).toEqual([]);
  expect(fleetItems('f', { alarms: { open: [{ code: 'worker-crash', issue: 7, firstSeen: 'c1' }] } }).map(i => [i.kind, i.title, i.level]))
    .toEqual([['alarm', 'worker-crash', 'error']]);
});

test('errors first, then warnings, then info', () => {
  const items = sortItems([
    { key: 'a', fleetId: 'f', level: 'info' }, { key: 'b', fleetId: 'f', level: 'error' }, { key: 'c', fleetId: 'f', level: 'warning' },
  ]);
  expect(items.map(i => i.level)).toEqual(['error', 'warning', 'info']);
});

test('live: running sessions, the newest cycle, and PRs with CI running', () => {
  const live = liveOf({
    packages: { packages: [row({ pr: pr(RUN) }), row({ id: 'Q', issue: 2, pr: pr(PASS) })] },
    sessions: { sessions: [{ worker: 'a', id: 'P', issue: 1 }] },
    cycles: { cycles: [{ cycleId: 'new' }, { cycleId: 'old' }] },
  });
  expect([live.sessions.length, live.lastCycle.cycleId, live.ciRunning.map(r => r.id)]).toEqual([1, 'new', ['P']]);
});
