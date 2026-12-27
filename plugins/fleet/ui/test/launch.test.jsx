import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Board, { launchOutcome } from '../src/views/Board.jsx';
import Dependencies from '../src/views/Dependencies.jsx';

// The Dispatch button (U2.3) on the Board's launchable cards and in the
// Dependencies side panel: POST /api/fleets/:id/actions/launch { issue }.

const TOKEN = 'c'.repeat(64);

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
  fetchedAt: '2026-12-01T08:00:00.000Z',
  edges: [{ from: 'P1.1', to: 'P1.4' }, { from: 'P1.1', to: 'P1.5' }],
  packages: [
    pkg({ id: 'P1.1', issue: 11, title: 'P1.1 Base schema', state: 'CLOSED', status: 'cell:merged', worker: 'a', merged: true, branch: 'feat/p1-1' }),
    pkg({ id: 'P1.4', issue: 14, title: 'P1.4 Search', worker: 'b', branch: 'feat/p1-4', dependsOn: ['feat/p1-1'], deps: [{ branch: 'feat/p1-1', id: 'P1.1', issue: 11, merged: true }], launchable: true }),
    pkg({ id: 'P1.5', issue: 15, title: 'P1.5 Reports', worker: 'a', branch: 'feat/p1-5', dependsOn: ['feat/p1-1'], deps: [{ branch: 'feat/p1-1', id: 'P1.1', issue: 11, merged: true }] }),
    pkg({ id: 'P1.7', issue: 17, title: 'P1.7 Dashboard', worker: null }),
  ],
};

const fleet = { id: 'fleet' };
const LAUNCH = '/api/fleets/fleet/actions/launch';
let fetchMock;
let launchResponse;

beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  launchResponse = () => new Response(JSON.stringify({
    args: ['launch', '14', '--apply'], exit: 0, cycleId: '20261201T000000Z-cd34',
    report: { cycleId: '20261201T000000Z-cd34', launched: [{ issue: 14 }], alarms: [], dryRun: false }, stdoutTail: '', stderrTail: '',
  }), { status: 200 });
  fetchMock = vi.fn(async (path) => {
    if (path === '/api/fleets/fleet/sessions') return new Response(JSON.stringify({ sessions: [], dispatches: {} }), { status: 200 });
    if (path === LAUNCH) return launchResponse();
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, '', window.location.pathname);
});

const card = id => screen.getByRole('article', { name: id });
const launchCalls = () => fetchMock.mock.calls.filter(([p]) => p === LAUNCH);

test('Board: Dispatch is on the launchable card only', () => {
  // P1.1 is merged: its card is in the Merged section, opened by merged=1.
  window.history.replaceState(null, '', '#merged=1');
  render(<Board fleet={fleet} packages={packages} />);
  expect(within(card('P1.4')).getByRole('button', { name: 'Dispatch P1.4' })).toBeTruthy();
  for (const id of ['P1.1', 'P1.5', 'P1.7']) expect(within(card(id)).queryByRole('button', { name: /^Dispatch/ })).toBeNull();
});

test('Board: Dispatch posts the issue once, then shows the launch', async () => {
  render(<Board fleet={fleet} packages={packages} />);
  const button = within(card('P1.4')).getByRole('button', { name: 'Dispatch P1.4' });
  fireEvent.click(button);
  expect(await within(card('P1.4')).findByText('dispatched in cycle 20261201T000000Z-cd34')).toBeTruthy();
  expect(launchCalls()).toHaveLength(1);
  const [, init] = launchCalls()[0];
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body)).toEqual({ issue: 14 });
  expect(init.headers['Content-Type']).toBe('application/json');
  // Dispatched once: the button does not offer a second launch.
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(launchCalls()).toHaveLength(1);
});

test('Board: a refused launch shows the server\'s reason and can be tried again', async () => {
  launchResponse = () => new Response(JSON.stringify({ error: 'fleet fleet: cycle is running (started 2026-12-01T08:00:00.000Z); one action at a time' }), { status: 409 });
  render(<Board fleet={fleet} packages={packages} />);
  fireEvent.click(within(card('P1.4')).getByRole('button', { name: 'Dispatch P1.4' }));
  expect(await within(card('P1.4')).findByText(/409 fleet fleet: cycle is running/)).toBeTruthy();
  expect(within(card('P1.4')).getByRole('button', { name: 'Dispatch P1.4' }).disabled).toBe(false);
});

test('Board: a launch that ran but launched nothing is a failure, with its alarms', async () => {
  launchResponse = () => new Response(JSON.stringify({
    args: ['launch', '14', '--apply'], exit: 70, cycleId: '20261201T000000Z-ef56',
    report: { cycleId: '20261201T000000Z-ef56', launched: [], alarms: [{ code: 'launch-failed', detail: 'worktree add failed', issue: 14 }], dryRun: false }, stdoutTail: '', stderrTail: '',
  }), { status: 200 });
  render(<Board fleet={fleet} packages={packages} />);
  fireEvent.click(within(card('P1.4')).getByRole('button', { name: 'Dispatch P1.4' }));
  expect(await within(card('P1.4')).findByText('not dispatched (exit 70): launch-failed: worktree add failed')).toBeTruthy();
});

test('launchOutcome: a timed-out run, and a run that launched nothing and said nothing', () => {
  expect(launchOutcome({ exit: null, timedOut: true, report: null, stdoutTail: '', stderrTail: 'killed' }, 14))
    .toEqual({ ok: false, text: 'not dispatched (timed out): killed' });
  // The report on stdout is never shown raw.
  expect(launchOutcome({ exit: 0, report: { launched: [], alarms: [] }, stdoutTail: '{"launched": []}', stderrTail: '' }, 14))
    .toEqual({ ok: false, text: 'not dispatched (exit 0): nothing launched' });
  // A launch of another issue is not this one's.
  expect(launchOutcome({ exit: 0, cycleId: 'c', report: { launched: [{ issue: 15 }], alarms: [] }, stderrTail: '' }, 14).ok).toBe(false);
});

test('Dependencies: the side panel offers Dispatch for a launchable package only', async () => {
  render(<Dependencies fleet={fleet} packages={packages} />);
  expect(screen.queryByRole('button', { name: /^Dispatch/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'P1.5', exact: true }));
  expect(screen.queryByRole('button', { name: /^Dispatch/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'P1.4, launchable' }));
  fireEvent.click(screen.getByRole('button', { name: 'Dispatch P1.4' }));
  expect(await screen.findByText('dispatched in cycle 20261201T000000Z-cd34')).toBeTruthy();
  expect(launchCalls()).toHaveLength(1);
  expect(JSON.parse(launchCalls()[0][1].body)).toEqual({ issue: 14 });
});
