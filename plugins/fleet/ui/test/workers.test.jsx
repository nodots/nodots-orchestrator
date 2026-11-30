import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Workers, { elapsedText, workerState } from '../src/views/Workers.jsx';

const TOKEN = 'w'.repeat(64);
const NOW = Date.parse('2026-11-27T22:30:00.000Z');

const fleet = { id: 'fleet', workers: { a: 'local', b: 'local', jack: 'external', d: 'local' } };

function pkg(over) {
  return {
    id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:queued', worker: null,
    phase: null, branch: null, dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: false, deps: [], depsMerged: true, launchable: false,
    ...over,
  };
}

const packages = {
  fleet: 'fleet',
  fetchedAt: '2026-11-28T08:00:00.000Z',
  edges: [],
  packages: [
    pkg({ id: 'P1.1', issue: 11, title: 'P1.1 Base schema', state: 'CLOSED', status: 'cell:merged', worker: 'a', merged: true, branch: 'feat/p1-1' }),
    pkg({ id: 'P1.2', issue: 12, title: 'P1.2 API layer', status: 'cell:active', worker: 'a', session: true, branch: 'feat/p1-2' }),
    pkg({ id: 'P1.3', issue: 13, title: 'P1.3 Web client', status: 'cell:awaiting-review', worker: 'b', branch: 'feat/p1-3' }),
    pkg({
      id: 'P1.6', issue: 16, title: 'P1.6 Partner sync', status: 'cell:queued', worker: 'jack', branch: 'feat/p1-6',
      pr: { repo: 'acme/api', number: 160, head: '6'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/acme/api/pull/160' },
    }),
  ],
};

const session = over => ({
  issue: 12, id: 'P1.2', worker: 'a', mode: 'local', status: 'running', attempt: 1, tier: 'default',
  branch: 'feat/p1-2', worktree: '/wt/api-p1-2', logPath: '/state/logs/12-1.log', startedAt: '2026-11-27T21:00:00.000Z', alive: true,
  ...over,
});

const details = {
  a: {
    fleet: 'fleet', worker: 'a', mode: 'local', sessionTimeoutMinutes: 120, maxBudgetUsd: 25,
    session: session(),
    log: { path: '/state/logs/12-1.log', exists: true, truncated: false, lines: ['{"type":"system"}', 'Writing the failing test for the API layer.'] },
    worktree: { path: '/wt/api-p1-2', exists: true, branch: 'feat/p1-2', status: ['?? new.txt'], lastCommit: { sha: 'abcdef0123456789abcdef0123456789abcdef01', subject: 'fixture: acme/api', date: '2026-11-27T20:00:00Z' } },
  },
  b: {
    fleet: 'fleet', worker: 'b', mode: 'local', sessionTimeoutMinutes: 120, maxBudgetUsd: 25,
    session: session({ issue: 13, id: 'P1.3', worker: 'b', status: 'closed', outcome: 'pr', attempt: 2, tier: 'strongest', startedAt: '2026-11-20T08:00:00.000Z', endedAt: '2026-11-20T12:30:00.000Z', alive: false, costUsd: 3.5 }),
    log: { path: '/state/logs/13-2.log', exists: false, truncated: false, lines: null },
    worktree: { path: '/wt/web-p1-3', exists: false },
  },
  jack: { fleet: 'fleet', worker: 'jack', mode: 'external', sessionTimeoutMinutes: 120, maxBudgetUsd: 25, session: null, log: null, worktree: null },
  d: { fleet: 'fleet', worker: 'd', mode: 'local', sessionTimeoutMinutes: 120, maxBudgetUsd: 25, session: null, log: null, worktree: null },
};

const sessions = {
  sessions: [],
  dispatches: {
    'P1.2': [{ n: 1, tier: 'default', reason: null, ts: '2026-11-27T21:00:00.000Z' }],
    'P1.3': [
      { n: 1, tier: 'default', reason: null, ts: '2026-11-18T08:00:00.000Z' },
      { n: 2, tier: 'strongest', reason: 'no PR after a clean exit', ts: '2026-11-20T08:00:00.000Z' },
    ],
  },
};

let fetchMock;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (path) => {
    if (path === '/api/fleets/fleet/sessions') return new Response(JSON.stringify(sessions), { status: 200 });
    const m = /^\/api\/fleets\/fleet\/workers\/([^/]+)$/.exec(path);
    if (m && details[decodeURIComponent(m[1])]) return new Response(JSON.stringify(details[decodeURIComponent(m[1])]), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const card = id => screen.getByRole('article', { name: `worker ${id}` });

test('one card per configured worker, in config order', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  expect(screen.getByRole('heading', { name: 'Workers', level: 2 })).toBeTruthy();
  const names = screen.getAllByRole('article').map(a => a.getAttribute('aria-label'));
  expect(names).toEqual(['worker a', 'worker b', 'worker jack', 'worker d']);
  await within(card('a')).findByText('running');
});

test('a running worker: package, state, attempt, tier and the clock against the timeout', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  const a = within(card('a'));
  expect(await a.findByText('running')).toBeTruthy();
  expect(a.getByText('P1.2 #12 · P1.2 API layer')).toBeTruthy();
  expect(a.getByText('attempt 1 · tier default')).toBeTruthy();
  expect(a.getByText('elapsed 1h 30m of 120m')).toBeTruthy();
  expect(a.getByText('dispatch 1 · default · 2026-11-27T21:00:00.000Z')).toBeTruthy();
  // The session record carries no spend, so none is shown.
  expect(a.queryByText(/spent/)).toBeNull();
});

test('a closed session: the worker is assigned when it holds an open package, and its spend shows when recorded', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  const b = within(card('b'));
  expect(await b.findByText('assigned')).toBeTruthy();
  expect(b.getByText('P1.3 #13 · P1.3 Web client')).toBeTruthy();
  expect(b.getByText('attempt 2 · tier strongest')).toBeTruthy();
  expect(b.getByText('session closed (pr) after 4h 30m')).toBeTruthy();
  expect(b.getByText('spent $3.50 of $25')).toBeTruthy();
  expect(b.getByText('dispatch 2 · strongest · no PR after a clean exit · 2026-11-20T08:00:00.000Z')).toBeTruthy();
});

test('an external worker: its branch and PR, and no session data', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  const j = within(card('jack'));
  expect(await j.findByText('assigned')).toBeTruthy();
  expect(j.getByText('external')).toBeTruthy();
  expect(j.getByText('P1.6 #16 · P1.6 Partner sync')).toBeTruthy();
  expect(j.getByText('branch feat/p1-6')).toBeTruthy();
  expect(j.getByRole('link', { name: 'acme/api#160' }).getAttribute('href')).toBe('https://example.invalid/acme/api/pull/160');
  expect(j.getByText('not dispatched')).toBeTruthy();
  expect(j.getByText('fleet cannot see an external worker\'s session')).toBeTruthy();
  expect(j.queryByText(/elapsed/)).toBeNull();
  expect(j.queryByRole('button', { name: /log/i })).toBeNull();
});

test('a local worker with no session and no package is idle', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  const d = within(card('d'));
  expect(await d.findByText('idle')).toBeTruthy();
  expect(d.getByText('no session')).toBeTruthy();
});

test('the detail panel shows the log tail and the worktree state', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  fireEvent.click(await within(card('a')).findByRole('button', { name: 'Show log and worktree' }));
  const panel = within(screen.getByRole('region', { name: 'worker a detail' }));
  expect(panel.getByText('/state/logs/12-1.log')).toBeTruthy();
  expect(panel.getByTestId('log-tail').textContent).toBe('{"type":"system"}\nWriting the failing test for the API layer.');
  expect(panel.getByText('/wt/api-p1-2 on feat/p1-2')).toBeTruthy();
  expect(panel.getByText('last commit abcdef0 fixture: acme/api')).toBeTruthy();
  expect(panel.getByTestId('worktree-status').textContent).toBe('?? new.txt');
});

test('an absent log or worktree is said to be absent', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  fireEvent.click(await within(card('b')).findByRole('button', { name: 'Show log and worktree' }));
  const panel = within(screen.getByRole('region', { name: 'worker b detail' }));
  expect(panel.getByText('no log file at /state/logs/13-2.log')).toBeTruthy();
  expect(panel.getByText('no worktree at /wt/web-p1-3')).toBeTruthy();
  expect(panel.queryByTestId('log-tail')).toBeNull();
});

test('a worker read that fails is shown on its card, and the other cards still render', async () => {
  const ok = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/fleets/fleet/workers/b') return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
    return ok(path);
  });
  render(<Workers fleet={fleet} packages={packages} />);
  expect(await within(card('b')).findByText('GET /api/fleets/fleet/workers/b: 500 boom')).toBeTruthy();
  expect(await within(card('a')).findByText('running')).toBeTruthy();
});

test('workerState: running, parked, assigned, idle', () => {
  const open = [pkg({ worker: 'x', status: 'cell:queued' })];
  expect(workerState('x', { status: 'running' }, [])).toBe('running');
  expect(workerState('x', { status: 'launching' }, [])).toBe('running');
  expect(workerState('x', { status: 'parked' }, open)).toBe('parked');
  expect(workerState('x', { status: 'closed' }, open)).toBe('assigned');
  expect(workerState('x', null, open)).toBe('assigned');
  expect(workerState('x', null, [pkg({ worker: 'x', merged: true })])).toBe('idle');
  expect(workerState('x', null, [pkg({ worker: 'x', state: 'CLOSED' })])).toBe('idle');
  expect(workerState('x', null, [])).toBe('idle');
});

test('elapsedText: over the timeout is marked', () => {
  const s = { status: 'running', startedAt: '2026-11-27T21:00:00.000Z' };
  expect(elapsedText(s, 120, Date.parse('2026-11-27T21:05:00.000Z'))).toBe('elapsed 0h 05m of 120m');
  expect(elapsedText(s, 120, Date.parse('2026-11-27T23:30:00.000Z'))).toBe('elapsed 2h 30m of 120m (over)');
});
