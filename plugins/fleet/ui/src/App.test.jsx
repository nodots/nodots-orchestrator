import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from './App.jsx';
import { views } from './views/index.js';

const TOKEN = 'c'.repeat(64);

const fleets = { fleets: [{ id: 'one', repo: 'acme/host', epic: 1 }, { id: 'two', repo: 'acme/other', epic: 2 }] };
const row = (id, status, over = {}) => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status, worker: 'a', problems: [],
  pr: null, stamp: null, merged: status === 'cell:merged', session: false, deps: [], depsMerged: true, launchable: false, ...over,
});
const packagesOf = {
  one: { fleet: 'one', fetchedAt: 'x', edges: [], packages: [
    row('P1', 'cell:queued', { launchable: true }), row('P2', 'cell:queued'), row('P3', 'cell:active'),
    row('P4', 'cell:blocked'), row('P5', 'cell:awaiting-review'), row('P6', 'cell:merged'),
  ] },
  two: { fleet: 'two', fetchedAt: 'x', edges: [], packages: [row('Q1', 'cell:merged')] },
};

let fetchMock;
const json = (status, body) => new Response(JSON.stringify(body), { status });
function routes(path) {
  if (path === '/api/fleets') return json(200, fleets);
  const m = /^\/api\/fleets\/([^/]+)\/(packages|sessions)$/.exec(path);
  if (m && m[2] === 'packages') return json(200, packagesOf[m[1]]);
  if (m) return json(200, { sessions: [], dispatches: {} });
  return json(404, { error: 'not found' });
}
beforeEach(() => {
  // These tests work on the Board; Now is the default (A0.8).
  window.history.replaceState(null, '', '#view=board');
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (path) => routes(path));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const tile = name => screen.getByRole('group', { name });

// The Fleet picker is an MUI Select (G0.11): its entries are in a list it
// opens, and its value is in the hidden input after it.
const fleetPicker = () => screen.getByRole('combobox', { name: 'Fleet' });
const pickedFleet = () => fleetPicker().nextElementSibling.value;
function pickFleet(value) {
  fireEvent.mouseDown(fleetPicker());
  fireEvent.click(within(screen.getByRole('listbox', { name: 'Fleet' })).getAllByRole('option').find(o => o.getAttribute('data-value') === value));
}

test('the registry holds seven views, Now first', () => {
  expect(views.map(v => v.label)).toEqual(['Now', 'Board', 'Dependencies', 'Workers', 'Alarms', 'Cycles', 'Config']);
  expect(new Set(views.map(v => v.id)).size).toBe(7);
});

// A0.8: Now is the first view and the default.
test('A0.8: opening with no view shows Now on All fleets', async () => {
  window.history.replaceState(null, '', '#');
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(pickedFleet()).toBe('*');
  expect(screen.queryByRole('heading', { name: 'Board', level: 2 })).toBeNull();
});

test('A0.8: #view=board opens the Board, and a notice link opens the view it names', async () => {
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Board', level: 2 })).toBeTruthy();
  cleanup();
  window.history.replaceState(null, '', '#view=alarms&fleet=two');
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Alarms', level: 2 })).toBeTruthy();
  expect(pickedFleet()).toBe('two');
});

test('the app bar has the title, a fleet picker, and Dry run and Run cycle enabled once a fleet is loaded', async () => {
  render(<App />);
  expect(screen.getByRole('heading', { name: 'Nodots Agent Fleet', level: 1 })).toBeTruthy();
  expect(await screen.findByRole('combobox', { name: 'Fleet' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Dry run' }).disabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Run cycle' }).disabled).toBe(false);
});

test('summary tiles count the packages', async () => {
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  const value = name => within(tile(name)).getByTestId('tile-value').textContent;
  expect(value('Packages')).toBe('6');
  expect(value('Queued')).toBe('2');
  // The cell:blocked package is in Blocked, not in Active.
  expect(value('Active')).toBe('1');
  expect(value('Blocked')).toBe('1');
  expect(value('Awaiting review')).toBe('1');
  expect(value('Merged')).toBe('1');
  expect(value('Launchable')).toBe('1');
});

test('the nav lists seven views and each one renders', async () => {
  const errors = vi.spyOn(console, 'error');
  render(<App />);
  const nav = screen.getByRole('navigation', { name: 'Views' });
  const items = within(nav).getAllByRole('button');
  expect(items.map(i => i.textContent)).toEqual(views.map(v => v.label));
  await screen.findByRole('region', { name: 'Queued' });
  for (const v of views) {
    fireEvent.click(within(nav).getByRole('button', { name: v.label }));
    expect(await screen.findByRole('heading', { name: v.label, level: 2 })).toBeTruthy();
  }
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test('switching fleets never shows the old fleet\'s packages under the new fleet', async () => {
  let release;
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/fleets/two/packages') await new Promise(r => { release = r; });
    return routes(path);
  });
  pickFleet('two');
  expect(screen.queryByRole('group', { name: 'Packages' })).toBeNull();
  release();
  expect(await within(await screen.findByRole('group', { name: 'Packages' })).findByText('1')).toBeTruthy();
  await screen.findByRole('region', { name: 'Merged' });
  // The Board mounts once for fleet two, on fleet two's packages: one sessions read.
  expect(fetchMock.mock.calls.filter(([p]) => p === '/api/fleets/two/sessions')).toHaveLength(1);
});

// B0.8: the fleet and the view come from the URL fragment.
test('a fleet parameter naming the second fleet opens it', async () => {
  window.history.replaceState(null, '', '#fleet=two&view=board');
  render(<App />);
  await screen.findByRole('region', { name: 'Merged' });
  expect(pickedFleet()).toBe('two');
  expect(within(tile('Packages')).getByTestId('tile-value').textContent).toBe('1');
  expect(fetchMock.mock.calls.map(([p]) => p)).not.toContain('/api/fleets/one/packages');
});

test('an unknown view and a fleet not in the list fall back to Now on All fleets, with no error shown', async () => {
  window.history.replaceState(null, '', '#view=nope&fleet=gone');
  const errors = vi.spyOn(console, 'error');
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(pickedFleet()).toBe('*');
  // Now reads routes this file's fixture does not serve (inbox, activity, config);
  // its alerts are those reads'. Nothing names the unknown view or fleet.
  expect(screen.queryByText(/nope|gone/)).toBeNull();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

// J0.11: a drop fleet is read-only, and since J0.6 its snapshot's alarms are
// unblock items. The header has no Unblock entry for it; a local fleet with
// the same list has one.
test('J0.11: a drop fleet whose unblock list has an item shows no Unblock entry in the header; a local fleet with the same list shows it', async () => {
  const drop = { id: 'drop-lab', peer: true, drop: true, repo: 'acme/far', epic: 9, host: 'lab.example', at: '2026-12-16T11:55:00Z' };
  const item = {
    id: 'alarm:no-movement', source: 'alarm', decisionId: 'no-movement', issue: null, package: null, title: null, url: null,
    alarm: { code: 'no-movement', detail: 'no movement in 3 cycles', firstSeen: 'C8' }, class: null, question: 'no movement in 3 cycles', options: [],
  };
  const reads = [];
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/fleets') return json(200, { fleets: [fleets.fleets[0], drop] });
    const m = /^\/api\/fleets\/([^/]+)\/unblock$/.exec(path);
    if (m) {
      reads.push(m[1]);
      return json(200, { fleet: m[1], readOnly: m[1] === drop.id, items: [item] });
    }
    if (path === `/api/fleets/${drop.id}/packages`) {
      return json(200, { fleet: drop.id, fetchedAt: 'x', peer: true, drop: true, edges: [], packages: [row('R1', 'cell:queued')], snapshot: { host: 'lab.example', at: drop.at, ageSeconds: 300, stale: false } });
    }
    return routes(path);
  });
  const banner = () => screen.getByRole('banner');

  render(<App />);
  expect(await within(banner()).findByRole('button', { name: 'Unblock (1 blocked)' })).toBeTruthy();

  pickFleet(drop.id);
  await screen.findByRole('article', { name: 'R1' });
  // The Board's own read of the drop fleet's list has answered: an entry would be there by now.
  await vi.waitFor(() => expect(reads).toContain(drop.id));
  await new Promise(r => setTimeout(r, 0));
  expect(pickedFleet()).toBe(drop.id);
  expect(within(banner()).queryByRole('button', { name: /^Unblock/ })).toBeNull();
});

test('a 401 shows the expired-session message', async () => {
  fetchMock.mockImplementation(async () => json(401, { error: 'unauthorized' }));
  render(<App />);
  expect(await screen.findByText('session expired: open the URL fleet-ui printed')).toBeTruthy();
});

test('a failed packages read is shown, never an empty fleet', async () => {
  fetchMock.mockImplementation(async (path) => (path === '/api/fleets' ? routes(path) : json(502, { error: 'issue list for acme/host failed: boom' })));
  render(<App />);
  expect(await screen.findByText('GET /api/fleets/one/packages: 502 issue list for acme/host failed: boom')).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Packages' })).toBeNull();
});
