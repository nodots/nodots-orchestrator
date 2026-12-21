// N0.5: a running tmux worker's card shows how to reach it, `fleet attach <id>`,
// with a copy button and the tmux target. The session record reaches the UI
// unchanged (routes/worker-detail.js), so its `terminal` field (N-D5, written by
// src/launch.js) is what the card reads.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Workers from '../src/views/Workers.jsx';

const TOKEN = 'w'.repeat(64);
const NOW = Date.parse('2026-11-27T22:30:00.000Z');
const TMUX = { kind: 'tmux', socket: '/tmp/fleet-tmux/fleet.sock', target: 'fleet:P1.2' };

const fleet = { id: 'fleet', workers: { a: 'local' } };
const packages = {
  fleet: 'fleet', fetchedAt: '2026-11-28T08:00:00.000Z', edges: [],
  packages: [{
    id: 'P1.2', issue: 12, title: 'P1.2 API layer', state: 'OPEN', status: 'cell:active', worker: 'a',
    phase: null, branch: 'feat/p1-2', dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: true, deps: [], depsMerged: true, launchable: false,
  }],
};

const session = over => ({
  issue: 12, id: 'P1.2', worker: 'a', mode: 'local', status: 'running', attempt: 1, tier: 'default',
  branch: 'feat/p1-2', worktree: '/wt/api-p1-2', logPath: '/state/logs/12-1.log',
  startedAt: '2026-11-27T21:00:00.000Z', alive: true, terminal: TMUX,
  ...over,
});

let detail;
let sessions;
let fetchMock;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  detail = { fleet: 'fleet', worker: 'a', mode: 'local', sessionTimeoutMinutes: 120, maxBudgetUsd: 25, session: session(), log: null, worktree: null };
  sessions = { sessions: [], dispatches: {} };
  fetchMock = vi.fn(async (path) => {
    if (/^\/api\/fleets\/[^/]+\/sessions$/.test(path)) return new Response(JSON.stringify(sessions), { status: 200 });
    if (path === '/api/fleets/fleet/workers/a') return new Response(JSON.stringify(detail), { status: 200 });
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

const card = () => within(screen.getByRole('article', { name: 'worker a' }));

test('a running tmux session shows fleet attach <id> and the tmux target', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  const a = card();
  expect(await a.findByText('fleet attach P1.2')).toBeTruthy();
  expect(a.getByText('fleet:P1.2')).toBeTruthy();
});

test('the copy button writes the attach command to the clipboard', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(<Workers fleet={fleet} packages={packages} />);
  const a = card();
  await a.findByText('fleet attach P1.2');
  await act(async () => { fireEvent.click(a.getByRole('button', { name: 'Copy fleet attach P1.2' })); });
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith('fleet attach P1.2');
  expect(a.getByText('copied')).toBeTruthy();
});

test('a clipboard that refuses the write says so, and does not claim the copy', async () => {
  const writeText = vi.fn(async () => { throw new Error('denied'); });
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(<Workers fleet={fleet} packages={packages} />);
  const a = card();
  await a.findByText('fleet attach P1.2');
  await act(async () => { fireEvent.click(a.getByRole('button', { name: 'Copy fleet attach P1.2' })); });
  expect(a.getByText('copy failed: denied')).toBeTruthy();
  expect(a.queryByText('copied')).toBeNull();
});

const absent = async () => {
  const a = card();
  // The card has loaded its session before the absence is judged.
  await a.findByText('P1.2 #12 · P1.2 API layer');
  expect(a.queryByText(/fleet attach/)).toBeNull();
  expect(a.queryByRole('button', { name: /^Copy/ })).toBeNull();
};

test('a detached session shows no attach line', async () => {
  detail.session = session({ terminal: { kind: 'detached' } });
  render(<Workers fleet={fleet} packages={packages} />);
  await absent();
});

test('a session with no terminal shows no attach line', async () => {
  detail.session = session({ terminal: undefined });
  render(<Workers fleet={fleet} packages={packages} />);
  await absent();
});

test('an exited tmux session shows no attach line', async () => {
  detail.session = session({ status: 'closed', outcome: 'exited', endedAt: '2026-11-27T22:00:00.000Z', alive: false });
  render(<Workers fleet={fleet} packages={packages} />);
  await absent();
});

test('a running tmux session whose process is gone shows no attach line', async () => {
  detail.session = session({ alive: false });
  render(<Workers fleet={fleet} packages={packages} />);
  await absent();
});

test('a stopped tmux session shows no attach line', async () => {
  detail.session = session({ status: 'closed', outcome: 'stopped', alive: false, stopRequested: { at: '2026-11-27T22:00:00.000Z', reason: 'held' } });
  render(<Workers fleet={fleet} packages={packages} />);
  await absent();
});

test('a drop fleet shows no attach line, even when its session carries a tmux terminal', async () => {
  const drop = { id: 'drop-box', peer: true, drop: true, workers: { a: 'local' } };
  sessions = { sessions: [session()], dispatches: {} };
  render(<Workers fleet={drop} packages={{ ...packages, fleet: drop.id }} />);
  await absent();
  expect(fetchMock.mock.calls.map(([p]) => p)).not.toContain('/api/fleets/drop-box/workers/a');
});
