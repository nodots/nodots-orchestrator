import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Workers, { stopNote, workerState } from '../src/views/Workers.jsx';

// The Stop action in the Workers view (U2.2): a live session's Stop button asks
// for a reason, posts { issue, reason } to /api/fleets/:id/actions/stop, shows
// the run's result and reloads the workers.

const TOKEN = 's'.repeat(64);
const fleet = { id: 'fleet', workers: { a: 'local', b: 'local' } };
const packages = { fleet: 'fleet', fetchedAt: '2026-11-28T08:00:00.000Z', edges: [], packages: [] };

const session = over => ({
  issue: 12, id: 'P1.2', worker: 'a', mode: 'local', status: 'running', attempt: 1, tier: 'default', pid: 4242,
  branch: 'feat/p1-2', worktree: '/wt/api-p1-2', logPath: '/state/logs/12-1.log', startedAt: '2026-11-27T21:00:00.000Z', alive: true,
  ...over,
});
const detail = (worker, s) => ({ fleet: 'fleet', worker, mode: 'local', sessionTimeoutMinutes: 120, maxBudgetUsd: 25, session: s, log: null, worktree: null });

let details;
let stopAnswer;
let fetchMock;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  details = {
    a: detail('a', session()),
    b: detail('b', session({ issue: 13, id: 'P1.3', worker: 'b', status: 'closed', outcome: 'pr', alive: false, endedAt: '2026-11-28T00:00:00.000Z' })),
  };
  stopAnswer = () => {
    details.a = detail('a', session({ alive: false, stopRequested: { at: '2026-12-01T10:00:00.000Z', reason: 'wrong approach' } }));
    return new Response(JSON.stringify({ args: ['stop', '12', '--apply', '--reason', 'wrong approach'], exit: 0, signal: null, stdoutTail: '{}', stderrTail: 'fleet stop: P1.2 (#12, pid 4242) stopped with SIGTERM; agent-ready removed\n' }), { status: 200 });
  };
  fetchMock = vi.fn(async (path, init) => {
    if (path === '/api/fleets/fleet/sessions') return new Response(JSON.stringify({ sessions: [], dispatches: {} }), { status: 200 });
    if (path === '/api/fleets/fleet/actions/stop' && init && init.method === 'POST') return stopAnswer();
    const m = /^\/api\/fleets\/fleet\/workers\/([^/]+)$/.exec(path);
    if (m && details[m[1]]) return new Response(JSON.stringify(details[m[1]]), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const card = id => within(screen.getByRole('article', { name: `worker ${id}` }));
const stopCalls = () => fetchMock.mock.calls.filter(([p]) => p === '/api/fleets/fleet/actions/stop');

test('a stopped session is stopped, before any other state', () => {
  expect(workerState('a', session({ alive: false, stopRequested: { at: 'x', reason: 'y' } }), [])).toBe('stopped');
  expect(workerState('a', session({ status: 'retry', stopRequested: { at: 'x', reason: 'y' } }), [])).toBe('stopped');
  expect(workerState('a', session(), [])).toBe('running');
  // A stop that failed leaves the process alive: it is still running, and Stop can be tried again.
  expect(workerState('a', session({ alive: true, stopRequested: { at: 'x', reason: 'y' } }), [])).toBe('running');
});

test('a session whose stop failed keeps its Stop button', async () => {
  details.a = detail('a', session({ stopRequested: { at: 'x', reason: 'y' } }));
  render(<Workers fleet={fleet} packages={packages} />);
  expect(await card('a').findByRole('button', { name: 'Stop' })).toBeTruthy();
  expect(card('a').getByText('running')).toBeTruthy();
});

test('stopNote: the summary line on success, the exit and the line on failure', () => {
  expect(stopNote({ exit: 0, stderrTail: 'a\nfleet stop: done\n' })).toEqual({ severity: 'success', text: 'fleet stop: done' });
  expect(stopNote({ exit: 79, stderrTail: 'fleet stop: cycle 1@h holds the lock; nothing signalled\n' })).toEqual({ severity: 'error', text: 'fleet stop exited 79: fleet stop: cycle 1@h holds the lock; nothing signalled' });
  expect(stopNote({ exit: null, signal: 'SIGKILL', stderrTail: '' })).toEqual({ severity: 'error', text: 'fleet stop was killed (SIGKILL)' });
});

test('only a live session has a Stop button', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  expect(await card('a').findByRole('button', { name: 'Stop' })).toBeTruthy();
  await card('b').findByText('P1.3 #13');
  expect(card('b').queryByRole('button', { name: 'Stop' })).toBeNull();
});

test('Stop asks for a reason, posts it, shows the result and the stopped worker', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  fireEvent.click(await card('a').findByRole('button', { name: 'Stop' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Stop worker a' }));
  const confirm = dialog.getByRole('button', { name: 'Stop' });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(dialog.getByLabelText('Reason'), { target: { value: '   ' } });
  expect(confirm.disabled).toBe(true);
  expect(stopCalls()).toHaveLength(0);

  fireEvent.change(dialog.getByLabelText('Reason'), { target: { value: 'wrong approach' } });
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);

  await waitFor(() => expect(stopCalls()).toHaveLength(1));
  const [, init] = stopCalls()[0];
  expect(init.headers['Content-Type']).toBe('application/json');
  expect(JSON.parse(init.body)).toEqual({ issue: 12, reason: 'wrong approach' });

  expect(await card('a').findByText('stopped')).toBeTruthy();
  expect(card('a').getByText('fleet stop: P1.2 (#12, pid 4242) stopped with SIGTERM; agent-ready removed')).toBeTruthy();
  expect(card('a').getByText('stopped by the coordinator at 2026-12-01T10:00:00.000Z: wrong approach')).toBeTruthy();
  expect(card('a').queryByRole('button', { name: 'Stop' })).toBeNull();
  expect(card('a').queryByText('process not alive')).toBeNull();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('Cancel closes the dialog and runs nothing', async () => {
  render(<Workers fleet={fleet} packages={packages} />);
  fireEvent.click(await card('a').findByRole('button', { name: 'Stop' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Stop worker a' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(stopCalls()).toHaveLength(0);
});

test('a refused stop shows its error on the card', async () => {
  stopAnswer = () => new Response(JSON.stringify({ error: 'fleet fleet: cycle is running (started 2026-12-01T10:00:00.000Z); one action at a time' }), { status: 409 });
  render(<Workers fleet={fleet} packages={packages} />);
  fireEvent.click(await card('a').findByRole('button', { name: 'Stop' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Stop worker a' }));
  fireEvent.change(dialog.getByLabelText('Reason'), { target: { value: 'x' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Stop' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await card('a').findByText(/409 fleet fleet: cycle is running/)).toBeTruthy();
  expect(await card('a').findByText('running')).toBeTruthy();
});
