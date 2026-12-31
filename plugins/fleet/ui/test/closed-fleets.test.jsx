import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import { ALL_FLEETS } from '../src/components/FleetGroup.jsx';

// A closed fleet (fleet close: its epic is closed) is left out of the
// picker and of All fleets, unless "Show closed fleets" is on.

const TOKEN = 'd'.repeat(64);

const row = id => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status: 'cell:queued', worker: 'a', problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false,
});
const packagesOf = {
  done: { fleet: 'done', fetchedAt: 'x', edges: [], packages: [row('D1')] },
  live: { fleet: 'live', fetchedAt: 'x', edges: [], packages: [row('L1')] },
};
let list;
const json = (status, body) => new Response(JSON.stringify(body), { status });
function routes(path) {
  if (path === '/api/fleets') return json(200, { fleets: list.map(({ closed, ...f }) => f) });
  if (path.split('?')[0] === '/api/fleet-status') return json(200, { fleets: Object.fromEntries(list.map(f => [f.id, { closed: f.closed, error: null }])) });
  const m = /^\/api\/fleets\/([^/]+)\/(packages|sessions)$/.exec(path);
  if (m && m[2] === 'packages') return json(200, packagesOf[m[1]]);
  if (m) return json(200, { sessions: [], dispatches: {} });
  return json(404, { error: 'not found' });
}
let fetchMock;
beforeEach(() => {
  window.history.replaceState(null, '', '#view=board');
  list = [
    { id: 'done', peer: false, repo: 'acme/host', epic: 1, closed: true },
    { id: 'live', peer: false, repo: 'acme/host', epic: 2, closed: false },
  ];
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (path) => routes(path));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

// The Fleet picker is an MUI Select (G0.11): its entries are in a list it
// opens, and its value is in the hidden input after it. hidden: the page
// behind an open list is aria-hidden.
const fleetPicker = () => screen.getByRole('combobox', { name: 'Fleet', hidden: true });
const fleetList = () => screen.getByRole('listbox', { name: 'Fleet' });
const pickedFleet = () => fleetPicker().nextElementSibling.value;
function pickFleet(value) {
  fireEvent.mouseDown(fleetPicker());
  fireEvent.click(within(fleetList()).getAllByRole('option').find(o => o.getAttribute('data-value') === value));
}
// The entries' texts: the list is opened, read, and closed again.
function options() {
  fireEvent.mouseDown(fleetPicker());
  const texts = within(fleetList()).getAllByRole('option').map(o => o.textContent);
  fireEvent.keyDown(fleetList(), { key: 'Escape' });
  return texts;
}

test('a closed fleet is left out of the picker; the switch shows it, marked closed', async () => {
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(options()).toEqual(['live (acme/host #2)', 'All fleets']);
  expect(pickedFleet()).toBe('live');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(options()).toEqual(['done (acme/host #1) · closed', 'live (acme/host #2)', 'All fleets']);
  expect(pickedFleet()).toBe('live');
});

test('All fleets reads no closed fleet until the switch is on', async () => {
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  pickFleet(ALL_FLEETS);
  expect(await screen.findByRole('article', { name: 'L1' })).toBeTruthy();
  expect(screen.queryByRole('article', { name: 'D1' })).toBeNull();
  expect(fetchMock.mock.calls.map(c => c[0])).not.toContain('/api/fleets/done/packages');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(await screen.findByRole('article', { name: 'D1' })).toBeTruthy();
});

test('a picked fleet hidden by the switch gives way to the first shown', async () => {
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  const toggle = screen.getByRole('checkbox', { name: 'Show closed fleets (1)' });
  fireEvent.click(toggle);
  pickFleet('done');
  expect(pickedFleet()).toBe('done');
  fireEvent.click(toggle);
  expect(pickedFleet()).toBe('live');
});

test('every fleet closed: an info note, and no switch-less dead end', async () => {
  list = list.map(f => ({ ...f, closed: true }));
  render(<App />);
  expect(await screen.findByText('Every fleet here is closed (2). Switch on Show closed fleets to see them.')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (2)' }));
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(options()).toEqual(['done (acme/host #1) · closed', 'live (acme/host #2) · closed', 'All fleets']);
});

test('a status that cannot be read shows every fleet', async () => {
  fetchMock.mockImplementation(async (path) => (path === '/api/fleet-status' ? json(502, { error: 'boom' }) : routes(path)));
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(options()).toEqual(['done (acme/host #1)', 'live (acme/host #2)', 'All fleets']);
});

test('no closed fleet: no switch', async () => {
  list = list.map(f => ({ ...f, closed: false }));
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(screen.queryByRole('checkbox', { name: /Show closed fleets/ })).toBeNull();
});

// The Close fleet / Reopen fleet button (CloseFleetButton.jsx).
function withActions(check, after = {}) {
  const posts = [];
  fetchMock.mockImplementation(async (path, init) => {
    const m = /^\/api\/fleets\/([^/]+)\/actions\/([a-z-]+)$/.exec(path);
    if (!m) return routes(path);
    const body = JSON.parse(init.body || '{}');
    posts.push([m[2], body]);
    if (m[2] === 'close-check') return json(200, { exit: 0, report: check, stdoutTail: '', stderrTail: '' });
    if (after[m[2]]) after[m[2]]();
    return json(200, { exit: 0, report: { closed: true }, stdoutTail: '', stderrTail: '' });
  });
  return posts;
}

test('Close fleet: nothing in the way, the reason is optional, close is sent', async () => {
  const posts = withActions({ refusals: [], overridden: [], closed: false }, { close: () => { list = list.map(f => (f.id === 'live' ? { ...f, closed: true } : f)); } });
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  fireEvent.click(screen.getByRole('button', { name: 'Close fleet' }));
  const dialog = await screen.findByRole('dialog', { name: 'Close fleet' });
  const send = await within(dialog).findByRole('button', { name: 'Close fleet' });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  expect(await within(dialog).findByText('Exit code 0')).toBeTruthy();
  expect(posts).toEqual([['close-check', {}], ['close', {}]]);
  // The fleets are read again, status fresh: the closed fleet leaves the picker.
  await screen.findByText('Every fleet here is closed (2). Switch on Show closed fleets to see them.');
  expect(fetchMock.mock.calls.map(c => c[0])).toContain('/api/fleet-status?refresh=1');
});

test('Close fleet: an open PR needs Force and a reason', async () => {
  const posts = withActions({ refusals: [], overridden: ['acme/api#201 (T1.2) is open'], closed: false });
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  fireEvent.click(screen.getByRole('button', { name: 'Close fleet' }));
  const dialog = await screen.findByRole('dialog', { name: 'Close fleet' });
  expect(await within(dialog).findByText('acme/api#201 (T1.2) is open')).toBeTruthy();
  const send = within(dialog).getByRole('button', { name: 'Close fleet' });
  expect(send.disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /Force/ }));
  expect(send.disabled).toBe(true);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason' }), { target: { value: 'T1.2 abandoned' } });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  await within(dialog).findByText('Exit code 0');
  expect(posts[1]).toEqual(['close', { force: true, reason: 'T1.2 abandoned' }]);
});

test('Close fleet: a live worker blocks the close; nothing can be sent', async () => {
  const posts = withActions({ refusals: ['worker session for #11 T1.2 is live (pid 9)'], overridden: [], closed: false });
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  fireEvent.click(screen.getByRole('button', { name: 'Close fleet' }));
  const dialog = await screen.findByRole('dialog', { name: 'Close fleet' });
  expect(await within(dialog).findByText('worker session for #11 T1.2 is live (pid 9)')).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Close fleet' })).toBeNull();
  expect(posts).toEqual([['close-check', {}]]);
});

test('Reopen fleet: a closed fleet, shown, reopens with a reason', async () => {
  const posts = withActions({});
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  pickFleet('done');
  fireEvent.click(screen.getByRole('button', { name: 'Reopen fleet' }));
  const dialog = await screen.findByRole('dialog', { name: 'Reopen fleet' });
  const send = within(dialog).getByRole('button', { name: 'Reopen fleet' });
  expect(send.disabled).toBe(true);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason' }), { target: { value: 'one more' } });
  fireEvent.click(send);
  await within(dialog).findByText('Exit code 0');
  expect(posts).toEqual([['reopen', { reason: 'one more' }]]);
});

test('All fleets and a peer have no Close fleet button', async () => {
  list = [...list, { id: 'peer-x', peer: true, repo: 'acme/p', epic: 3, closed: false }];
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  pickFleet(ALL_FLEETS);
  expect(screen.queryByRole('button', { name: 'Close fleet' })).toBeNull();
  pickFleet('peer-x');
  expect(screen.queryByRole('button', { name: 'Close fleet' })).toBeNull();
});
