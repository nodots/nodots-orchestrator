import { expect, test } from 'vitest';
import { commandsIn, coordinatorOnBranch, fleetItems, globsIn, liveOf, optionAction, packageItems, planItems } from '../src/attention.js';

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

test('active with no live worker and no PR is stalled; with a live worker it is not', () => {
  expect(kinds({})).toEqual(['stalled:warning']);
  expect(kinds({ session: true })).toEqual(['stalled:warning']);
  expect(kinds({ session: true, sessionLive: true })).toEqual([]);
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

test('blocked on an unmerged package of the epic is waiting, with nothing else to do', () => {
  const dep = { branch: 'feat/n3-0', id: 'N3.0', issue: 872, merged: false };
  expect(kinds({ status: 'cell:blocked', deps: [dep] })).toEqual(['waiting:info']);
  expect(packageItems('f', row({ status: 'cell:blocked', deps: [dep] }))[0].reason).toBe('waits on N3.0 (#872) to merge; nothing to do here until then');
  expect(kinds({ status: 'cell:blocked', deps: [{ ...dep, merged: true }] })).toEqual(['blocked:warning']);
});

test('planItems: steps in the order to act, the package others wait on first, the latch last', () => {
  const pkg = issue => ({ id: `P${issue}`, issue });
  const items = planItems([
    { key: 'f/latched', fleetId: 'f', kind: 'latched', level: 'error', reason: 'the stop latch is set' },
    { key: 'f/3/waiting', fleetId: 'f', kind: 'waiting', level: 'info', reason: 'w', pkg: pkg(3), waitsOn: [{ id: 'P2', issue: 2 }] },
    { key: 'f/1/blocked', fleetId: 'f', kind: 'blocked', level: 'warning', reason: 'b1', pkg: pkg(1) },
    { key: 'f/2/blocked', fleetId: 'f', kind: 'blocked', level: 'warning', reason: 'b2', pkg: pkg(2) },
    { key: 'f/4/ci-failing', fleetId: 'f', kind: 'ci-failing', level: 'warning', reason: 'ci', pkg: pkg(4) },
  ]);
  expect(items.map(i => [i.key, i.step])).toEqual([['f/2/blocked', 1], ['f/1/blocked', 2], ['f/4/ci-failing', 3], ['f/latched', 4], ['f/3/waiting', undefined]]);
  expect(items[0].reason).toBe('b2; 1 waiting package moves once this is done');
  expect(items[3].reason).toBe("the stop latch is set; do it after this fleet's other steps, or the next cycles stop it again");
  expect(planItems([{ key: 'g/latched', fleetId: 'g', kind: 'latched', level: 'error', reason: 'r' }])[0].reason).toBe('r');
});

test('live: running sessions, the newest cycle, and PRs with CI running', () => {
  const live = liveOf({
    packages: { packages: [row({ pr: pr(RUN) }), row({ id: 'Q', issue: 2, pr: pr(PASS) })] },
    sessions: { sessions: [{ worker: 'a', id: 'P', issue: 1, alive: true }, { worker: 'b', id: 'Q', issue: 2, alive: false }], coordinatorSessions: [{ id: 'R', issue: 3, alive: true }, { id: 'S', issue: 4, alive: false }] },
    cycles: { cycles: [{ cycleId: 'new' }, { cycleId: 'old' }] },
  });
  expect([live.sessions.length, live.lastCycle.cycleId, live.ciRunning.map(r => r.id)]).toEqual([1, 'new', ['P']]);
  expect(live.coordinators.map(c => c.id)).toEqual(['R']);
});

test('optionAction: what a BLOCKER.md option asks for', () => {
  expect(optionAction('add `docs/ui/x.json` to this package\'s `allowedPaths`')).toBe('lane');
  expect(optionAction('widen N3.0\'s lane to `fake.ts`')).toBe('lane');
  expect(optionAction('the coordinator commits that one-line change on `feat/n3-3`')).toBe('coordinate');
  expect(optionAction('a separate package on main makes the fixture end a year out')).toBe('coordinate');
  expect(optionAction('hold this branch until N3.0 merges, then add the three facts')).toBe('wait');
  expect(optionAction('open the PR for the eight, and cut a follow-up package')).toBe('relaunch');
});

test('globsIn: the paths an option names, without line numbers or branches', () => {
  expect(globsIn('put `packages/a/b.ts:12-20` and `docs/ui/**` in; not `origin/feat/x`, `make lint` or `E2E_STACK=compose`')).toEqual(['packages/a/b.ts', 'docs/ui/**']);
});

test('commandsIn and the permission option: a command in backticks, or a rule written out', () => {
  expect(commandsIn('relaunch in a session allowed `docker compose` and `src/a.ts` and `X=1`')).toEqual(['Bash(docker compose *)']);
  expect(commandsIn('add `Bash(docker run:*)` to the allowlist')).toEqual(['Bash(docker run:*)']);
  expect(optionAction('allow `gh run download` and relaunch')).toBe('permission');
  expect(optionAction('add `Bash(docker run:*)` to the worker session\'s allowlist, then relaunch')).toBe('permission');
  expect(optionAction('run `make check` again and push')).toBe('relaunch');
});

test('coordinatorOnBranch: the package branch, unless the option names main or another package', () => {
  expect(coordinatorOnBranch('the coordinator commits the four images as baselines')).toBe(true);
  expect(coordinatorOnBranch('a separate package on main fixes the fixture')).toBe(false);
  expect(coordinatorOnBranch('re-cut the location into another package')).toBe(false);
});

test('in-progress: a blocked package with a live coordinator is not a step', () => {
  const p = { id: 'B', issue: 5, state: 'OPEN', status: 'cell:blocked', branch: 'feat/b', deps: [], coordinators: [{ branch: 'feat/b', onBranch: true }] };
  const items = planItems(packageItems('f', p));
  expect(items.map(i => [i.kind, i.step])).toEqual([['in-progress', undefined]]);
  expect(items[0].reason).toBe('a coordinator works on it: on feat/b (the package branch)');
});
