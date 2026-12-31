import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import Alarms from '../src/views/Alarms.jsx';
import { runAction } from '../src/api.js';

// The app bar's Dry run and Run cycle, and the Alarms view's Resume (U2.1b):
// each confirms, then POSTs to its U2.1 route, shows progress, then the result.

const TOKEN = 'c'.repeat(64);

const fleets = { fleets: [{ id: 'one', repo: 'acme/host', epic: 1 }] };
const packages = { fleet: 'one', fetchedAt: 'x', edges: [], packages: [] };
const alarms = { newest: 'C1', open: [], resolved: [] };
const sessions = { streak: 3, latched: { at: '2026-11-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' }, sessions: [], dispatches: {} };

// A run's result in the shape src/ui/actions.js runFleet answers.
const cycleResult = {
  args: ['cycle', '--apply', '--json', '--config', '/x/fleet.config.json'], exit: 0, signal: null, timedOut: false, truncated: false,
  cycleId: '20261201T000000Z-ab12', report: { cycleId: '20261201T000000Z-ab12', dryRun: false, outcome: 'movement', alarms: [] },
  stdoutTail: '{}', stderrTail: 'cycle: 1 launched\n',
};
const failedResult = {
  args: ['cycle', '--json', '--config', '/x/fleet.config.json'], exit: 3, signal: null, timedOut: false, truncated: false,
  report: null, stdoutTail: '', stderrTail: 'fleet cycle: gh issue list failed: HTTP 502\n',
};

const json = (status, body) => new Response(JSON.stringify(body), { status });
let fetchMock;
let actionAnswer;     // path -> Response (or a promise of one) for the action POSTs
const posts = () => fetchMock.mock.calls.filter(([, init]) => init && init.method === 'POST');

beforeEach(() => {
  window.history.replaceState(null, '', '#view=board');
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  actionAnswer = () => json(200, cycleResult);
  fetchMock = vi.fn(async (path, init) => {
    if (init && init.method === 'POST') return actionAnswer(path, init);
    if (path === '/api/fleets') return json(200, fleets);
    if (path === '/api/fleets/one/packages') return json(200, packages);
    if (path === '/api/fleets/one/alarms') return json(200, alarms);
    if (path === '/api/fleets/one/sessions') return json(200, sessions);
    if (path === '/api/fleets/one/cycles') return json(200, { cycles: [] });
    return json(404, { error: 'not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

// A closed dialog stays in the DOM until its exit transition ends.
const dialogGone = () => vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

async function loadedApp() {
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
}

test('runAction posts to the action route with a JSON body', async () => {
  await runAction('one', 'resume', { reason: 'read the reports' });
  const [[path, init]] = posts();
  expect(path).toBe('/api/fleets/one/actions/resume');
  expect(JSON.parse(init.body)).toEqual({ reason: 'read the reports' });
  expect(init.headers['Content-Type']).toBe('application/json');
});

test('runAction refuses an action U2.1 has no route for, and sends nothing', async () => {
  await expect(runAction('one', 'merge', {})).rejects.toThrow('no action route "merge"');
  expect(posts()).toHaveLength(0);
});

test('Dry run and Run cycle are disabled until a fleet is loaded', async () => {
  let release;
  fetchMock.mockImplementationOnce(() => new Promise(r => { release = r; }));
  render(<App />);
  expect(screen.getByRole('button', { name: 'Dry run' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Run cycle' }).disabled).toBe(true);
  release(json(200, fleets));
  await screen.findByRole('group', { name: 'Packages' });
  expect(screen.getByRole('button', { name: 'Dry run' }).disabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Run cycle' }).disabled).toBe(false);
});

for (const [label, action] of [['Dry run', 'dry-run'], ['Run cycle', 'cycle']]) {
  test(`${label} confirms before it calls its route, and Cancel calls nothing`, async () => {
    await loadedApp();
    fireEvent.click(screen.getByRole('button', { name: label }));
    const dialog = await screen.findByRole('dialog', { name: label });
    expect(within(dialog).getByText(/fleet one/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await dialogGone();
    expect(posts()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: label })).getByRole('button', { name: label }));
    await screen.findByRole('region', { name: 'Result' });
    expect(posts().map(([p]) => p)).toEqual([`/api/fleets/one/actions/${action}`]);
  });
}

test('Run cycle shows progress while it runs, then the cycle\'s outcome', async () => {
  let release;
  actionAnswer = () => new Promise(r => { release = r; });
  await loadedApp();
  fireEvent.click(screen.getByRole('button', { name: 'Run cycle' }));
  const dialog = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run cycle' }));
  expect(await within(dialog).findByRole('progressbar', { name: 'running cycle' })).toBeTruthy();
  // Nothing in the dialog can be pressed while the cycle runs.
  expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Run cycle' })).toBeNull();
  release(json(200, cycleResult));
  const result = await within(dialog).findByRole('region', { name: 'Result' });
  expect(within(result).getByText('Outcome: MOVEMENT')).toBeTruthy();
  expect(within(result).getByText('Cycle 20261201T000000Z-ab12')).toBeTruthy();
  expect(within(result).getByText('Exit code 0')).toBeTruthy();
  expect(within(dialog).queryByRole('progressbar')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await dialogGone();
});

test('a run with no report shows its exit code and stderr tail', async () => {
  actionAnswer = () => json(200, failedResult);
  await loadedApp();
  fireEvent.click(screen.getByRole('button', { name: 'Dry run' }));
  const dialog = await screen.findByRole('dialog', { name: 'Dry run' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Dry run' }));
  const result = await within(dialog).findByRole('region', { name: 'Result' });
  expect(within(result).getByText('Exit code 3')).toBeTruthy();
  expect(within(result).getByText('fleet cycle: gh issue list failed: HTTP 502', { exact: false })).toBeTruthy();
  expect(within(result).queryByText(/^Outcome:/)).toBeNull();
});

test('a refused action (409) shows the server\'s message', async () => {
  actionAnswer = () => json(409, { error: 'fleet one: resume is running (started 2026-12-01T00:00:00.000Z); one action at a time' });
  await loadedApp();
  fireEvent.click(screen.getByRole('button', { name: 'Run cycle' }));
  const dialog = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run cycle' }));
  expect(await within(dialog).findByText('POST /api/fleets/one/actions/cycle: 409 fleet one: resume is running (started 2026-12-01T00:00:00.000Z); one action at a time')).toBeTruthy();
});

test('a finished action reloads the fleet\'s packages', async () => {
  await loadedApp();
  const reads = () => fetchMock.mock.calls.filter(([p]) => p === '/api/fleets/one/packages').length;
  expect(reads()).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Run cycle' }));
  const dialog = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run cycle' }));
  await within(dialog).findByRole('region', { name: 'Result' });
  await vi.waitFor(() => expect(reads()).toBe(2));
});

const resumeResult = { args: ['resume', '--reason', 'x'], exit: 0, signal: null, timedOut: false, truncated: false, report: null, stdoutTail: 'latch cleared; reason recorded.\n', stderrTail: '' };

async function openResume() {
  render(<Alarms fleet={{ id: 'one' }} packages={packages} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
  return screen.findByRole('dialog', { name: 'Resume' });
}

test('Resume confirms before it calls its route', async () => {
  actionAnswer = () => json(200, resumeResult);
  const dialog = await openResume();
  expect(posts()).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await dialogGone();
  expect(posts()).toHaveLength(0);
});

test('Resume cannot be sent without a reason', async () => {
  actionAnswer = () => json(200, resumeResult);
  const dialog = await openResume();
  const send = within(dialog).getByRole('button', { name: 'Resume' });
  const reason = within(dialog).getByRole('textbox', { name: /Reason/ });
  expect(send.disabled).toBe(true);
  fireEvent.change(reason, { target: { value: '   \n ' } });
  expect(send.disabled).toBe(true);
  // A submit that gets past the disabled button (Enter, a script) sends nothing either.
  fireEvent.submit(send.closest('form'));
  await new Promise(r => setTimeout(r, 0));
  expect(posts()).toHaveLength(0);
  expect(within(dialog).queryByRole('progressbar')).toBeNull();

  fireEvent.change(reason, { target: { value: 'read the last three reports; the gh outage is over' } });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  const result = await within(dialog).findByRole('region', { name: 'Result' });
  expect(within(result).getByText('Exit code 0')).toBeTruthy();
  expect(within(result).getByText('latch cleared; reason recorded.', { exact: false })).toBeTruthy();
  const [[path, init]] = posts();
  expect(path).toBe('/api/fleets/one/actions/resume');
  expect(JSON.parse(init.body)).toEqual({ reason: 'read the last three reports; the gh outage is over' });
});

test('Resume caps the reason at the 500 characters the route accepts', async () => {
  const dialog = await openResume();
  const reason = within(dialog).getByRole('textbox', { name: /Reason/ });
  expect(reason.getAttribute('maxlength')).toBe('500');
});

test('a resume reloads the latch', async () => {
  actionAnswer = () => json(200, resumeResult);
  const dialog = await openResume();
  const reads = () => fetchMock.mock.calls.filter(([p]) => p === '/api/fleets/one/sessions').length;
  expect(reads()).toBe(1);
  fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: 'checked' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Resume' }));
  await within(dialog).findByRole('region', { name: 'Result' });
  await vi.waitFor(() => expect(reads()).toBe(2));
});
