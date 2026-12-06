import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Now from '../src/views/Now.jsx';

// The Now view: the attention queue first, then what each fleet runs now.
const TOKEN = 'd'.repeat(64);
const json = body => new Response(JSON.stringify(body), { status: 200 });
const pr = (n, ci) => ({ repo: 'acme/api', number: n, head: 'a'.repeat(40), state: 'OPEN', isDraft: false, url: `https://example.invalid/pr/${n}`, ci });
const row = over => ({ id: 'P', issue: 1, title: 'P title', state: 'OPEN', status: 'cell:active', worker: 'a', pr: null, stamp: null, merged: false, session: false, deps: [], problems: [], dependsOn: [], ...over });
const packages = {
  fleet: 'one', edges: [], packages: [
    row({ id: 'N3.0', issue: 872, title: 'label types', pr: pr(878, { state: 'SUCCESS', pass: 15, fail: 0, pending: 0 }) }),
    row({ id: 'N3.2', issue: 874, title: 'finance', pr: pr(879, { state: 'PENDING', pass: 4, fail: 0, pending: 11 }) }),
    row({ id: 'N3.4', issue: 876, title: 'queues', status: 'cell:queued', deps: [{ branch: 'feat/row-actions', id: null, issue: null, merged: false }] }),
    row({ id: 'N3.5', issue: 880, title: 'running', session: true }),
  ],
};
const fleet = { id: 'one', repo: 'acme/host', epic: 738, peer: false };
let fetchMock;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async path => {
    if (path === '/api/fleets/one/sessions') return json({ streak: 2, latched: null, sessions: [{ worker: 'b', id: 'N3.5', issue: 880, attempt: 1, startedAt: new Date(Date.now() - 5 * 60000).toISOString() }], dispatches: {} });
    if (path === '/api/fleets/one/alarms') return json({ open: [], resolved: [] });
    if (path === '/api/fleets/one/cycles') return json({ cycles: [{ cycleId: 'c2', at: new Date(Date.now() - 3 * 60000).toISOString(), outcome: 'exhaustion', dryRun: false, counts: { live: 1, wipFree: 1, wipCap: 3, queued: 4, active: 2, merged: 9 } }] });
    if (path === '/api/fleets/one/config') return json({ loaded: { noMovementLimit: 3 } });
    if (path === '/api/fleets/one/packages') return json(packages);
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

test('the queue lists what needs a person, errors and warnings before info', async () => {
  render(<Now fleet={fleet} packages={packages} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const names = within(list).getAllByRole('listitem').map(i => i.getAttribute('aria-label'));
  expect(names).toEqual(['no movement: no movement', 'merge: N3.0 #872', 'outside dependency: N3.4 #876']);
  expect(screen.getByRole('heading', { name: 'Needs attention (3)', level: 3 })).toBeTruthy();
  expect(within(list).getByRole('link', { name: 'acme/api#878' }).getAttribute('href')).toBe('https://example.invalid/pr/878');
});

test('running now: the workers, the last cycle, and CI in flight', async () => {
  render(<Now fleet={fleet} packages={packages} />);
  const now = await screen.findByRole('region', { name: 'now: one' });
  expect(within(now).getByText(/^1 worker running: b on N3\.5 #880 \(attempt 1, started 5 min ago\)$/)).toBeTruthy();
  expect(within(now).getByText(/^last cycle 3 min ago: EXHAUSTION · 1 live · WIP free 1\/3/)).toBeTruthy();
  expect(within(now).getByText(/CI running for N3\.2/)).toBeTruthy();
});

test('the shell\'s packages are used: the first read asks only for the run state', async () => {
  render(<Now fleet={fleet} packages={packages} />);
  await screen.findByRole('list', { name: 'needs attention' });
  const paths = fetchMock.mock.calls.map(c => c[0]);
  expect(paths).not.toContain('/api/fleets/one/packages');
  expect(paths.sort()).toEqual(['/api/fleets/one/alarms', '/api/fleets/one/config', '/api/fleets/one/cycles', '/api/fleets/one/sessions']);
});

test('nothing to do says so', async () => {
  fetchMock.mockImplementation(async path => {
    if (path.endsWith('/sessions')) return json({ streak: 0, latched: null, sessions: [], dispatches: {} });
    if (path.endsWith('/alarms')) return json({ open: [] });
    if (path.endsWith('/cycles')) return json({ cycles: [] });
    return json({ loaded: { noMovementLimit: 3 } });
  });
  render(<Now fleet={fleet} packages={{ fleet: 'one', edges: [], packages: [] }} />);
  expect(await screen.findByText('Nothing needs a person right now.')).toBeTruthy();
  expect(screen.getByText('no worker running')).toBeTruthy();
  expect(screen.getByText('no cycle has run')).toBeTruthy();
});

test('All fleets: one queue across fleets, each item marked with its fleet', async () => {
  const two = { id: 'two', repo: 'acme/other', epic: 9, peer: true };
  render(<Now all={[{ fleet, status: 'ok', data: packages }, { fleet: two, status: 'ok', data: { fleet: 'two', edges: [], packages: [row({ id: 'T1', issue: 5, title: 't', status: 'cell:blocked' })] } }]} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  expect(within(list).getAllByText('fleet two')).toHaveLength(1);
  expect(within(list).getAllByText('fleet one')).toHaveLength(3);
  expect(screen.getByText('a peer fleet: its workers and cycles run on its own machine')).toBeTruthy();
  expect(fetchMock.mock.calls.map(c => c[0]).filter(p => p.startsWith('/api/fleets/two/'))).toEqual([]);
});

// --- the buttons on each item ----------------------------------------------------------
const posted = () => fetchMock.mock.calls.filter(([, o]) => o && o.method === 'POST').map(([p, o]) => [p, JSON.parse(o.body)]);
const okRun = { args: [], exit: 0, stdoutTail: '', stderrTail: '' };
const item = (list, name) => within(list).getByRole('listitem', { name });

test('merge: Merge PR confirms, then posts the issue to the merge route', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  render(<Now fleet={fleet} packages={packages} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'merge: N3.0 #872')).getByRole('button', { name: 'Merge PR' }));
  const dialog = await screen.findByRole('dialog', { name: 'Merge PR' });
  expect(within(dialog).getByText(/^Merge acme\/api#878 at aaaaaaa\?/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Merge PR' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/merge', { issue: 872 }]]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(item(list, 'merge: N3.0 #872')).getByRole('link', { name: 'Open PR' }).getAttribute('href')).toBe('https://example.invalid/pr/878');
});

test('stalled: Relaunch worker needs a reason and sends it with the issue', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const stalled = { ...packages, packages: [row({ id: 'S1', issue: 90, title: 'stalled', branch: 'feat/s1' })] };
  render(<Now fleet={fleet} packages={stalled} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'stalled: S1 #90')).getByRole('button', { name: 'Relaunch worker' }));
  const dialog = await screen.findByRole('dialog', { name: 'Relaunch worker' });
  const send = within(dialog).getByRole('button', { name: 'Relaunch worker' });
  expect(send.disabled).toBe(true);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason' }), { target: { value: 'the session was lost' } });
  fireEvent.click(send);
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/relaunch', { issue: 90, reason: 'the session was lost' }]]);
});

test('fix CI: Rerun failed checks, Send to worker with its prefix, and Open checks', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const failing = { ...packages, packages: [row({ id: 'F1', issue: 91, title: 'f', branch: 'feat/f1', session: true, pr: pr(901, { state: 'FAILURE', pass: 3, fail: 1, pending: 0 }) })] };
  render(<Now fleet={fleet} packages={failing} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const card = item(list, 'fix CI: F1 #91');
  expect(within(card).getByRole('link', { name: 'Open checks' }).getAttribute('href')).toBe('https://example.invalid/pr/901/checks');
  fireEvent.click(within(card).getByRole('button', { name: 'Send to worker' }));
  const dialog = await screen.findByRole('dialog', { name: 'Send to worker' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'What to fix' }), { target: { value: 'the visual gate' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send to worker' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/relaunch', { issue: 91, reason: 'CI fails on the PR: the visual gate' }]]);
  expect(within(card).getByRole('button', { name: 'Rerun failed checks' })).toBeTruthy();
});

test('scope: Fix issue and Open issue; outside dependency: the other branch\'s PR', async () => {
  const p2 = { ...packages, packages: [
    row({ id: 'B1', issue: 92, title: 'b', status: 'cell:queued', problems: ['SCOPE.json block is not JSON'] }),
    row({ id: 'N3.4', issue: 876, title: 'q', status: 'cell:queued', deps: [{ branch: 'feat/row-actions', id: null, issue: null, merged: false }] }),
  ] };
  render(<Now fleet={{ ...fleet, targets: ['acme/api'] }} packages={p2} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  expect(within(item(list, 'scope: B1 #92')).getByRole('button', { name: 'Fix issue' })).toBeTruthy();
  expect(within(item(list, 'scope: B1 #92')).getByRole('link', { name: 'Open issue' }).getAttribute('href')).toBe('https://github.com/acme/host/issues/92');
  expect(within(item(list, 'outside dependency: N3.4 #876')).getByRole('link', { name: 'Open PR on feat/row-actions' }).getAttribute('href'))
    .toBe('https://github.com/acme/api/pulls?q=is%3Apr%20head%3Afeat%2Frow-actions');
});

test('an alarm opens the Alarms view; a peer fleet\'s items get no action buttons', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (path === '/api/fleets/one/alarms' ? json({ open: [{ code: 'worker-crash', issue: 872, firstSeen: 'c1' }] }) : base(path, o)));
  const onView = vi.fn();
  const peer = { id: 'two', repo: 'acme/other', epic: 9, peer: true };
  render(<Now onView={onView} all={[
    { fleet, status: 'ok', data: { ...packages, packages: [] } },
    { fleet: peer, status: 'ok', data: { fleet: 'two', edges: [], packages: [row({ id: 'T1', issue: 5, title: 't', pr: pr(55, { state: 'SUCCESS', pass: 2, fail: 0, pending: 0 }) })] } },
  ]} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'alarm: worker-crash')).getByRole('button', { name: 'Open in Alarms' }));
  expect(onView).toHaveBeenCalledWith('alarms');
  const peerCard = item(list, 'merge: T1 #5');
  expect(within(peerCard).queryByRole('button', { name: 'Merge PR' })).toBeNull();
  expect(within(peerCard).getByRole('link', { name: 'Open PR' })).toBeTruthy();
});
