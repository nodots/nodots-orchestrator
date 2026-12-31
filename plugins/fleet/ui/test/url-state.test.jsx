import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';

// B0.8: the shell keeps view, fleet, nav and closed in the URL fragment, so a
// refresh, or a copied link, opens the same place. A view or fleet change is a
// history entry; a toggle is not. Back and Forward move between them.

const row = id => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status: 'cell:queued', worker: 'a', problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false,
});
const list = [
  { id: 'done', peer: false, repo: 'acme/host', epic: 1, closed: true },
  { id: 'live', peer: false, repo: 'acme/host', epic: 2, closed: false },
];
const packagesOf = {
  done: { fleet: 'done', fetchedAt: 'x', edges: [], packages: [row('D1')] },
  live: { fleet: 'live', fetchedAt: 'x', edges: [], packages: [row('L1')] },
};
const json = (status, body) => new Response(JSON.stringify(body), { status });
function routes(path) {
  if (path === '/api/fleets') return json(200, { fleets: list.map(({ closed, ...f }) => f) });
  if (path.split('?')[0] === '/api/fleet-status') return json(200, { fleets: Object.fromEntries(list.map(f => [f.id, { closed: f.closed, error: null }])) });
  const m = /^\/api\/fleets\/([^/]+)\/(packages|sessions)$/.exec(path);
  if (m && m[2] === 'packages') return json(200, packagesOf[m[1]]);
  if (m) return json(200, { sessions: [], dispatches: {} });
  return json(404, { error: 'not found' });
}
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', 'f'.repeat(64));
  vi.stubGlobal('fetch', vi.fn(async path => routes(path)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const params = () => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));
const nav = () => screen.getByRole('navigation', { name: 'Views' });
const selected = () => within(nav()).getAllByRole('button').filter(b => b.classList.contains('Mui-selected'));

// The Fleet picker is an MUI Select (G0.11): its entries are in a list it
// opens, and its value is in the hidden input after it.
const fleetPicker = () => screen.getByRole('combobox', { name: 'Fleet' });
const pickedFleet = () => fleetPicker().nextElementSibling.value;
function pickFleet(value) {
  fireEvent.mouseDown(fleetPicker());
  fireEvent.click(within(screen.getByRole('listbox', { name: 'Fleet' })).getAllByRole('option').find(o => o.getAttribute('data-value') === value));
}

// These two run in order: the first leaves nav=rail in the hash, and
// test/setup.js clears it before the second.
test('collapsing the nav writes nav=rail', async () => {
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse navigation' }));
  expect(params().nav).toBe('rail');
});

test('the next test starts with the nav expanded and no hash', async () => {
  expect(window.location.hash).toBe('');
  render(<App />);
  await screen.findByRole('heading', { name: 'Now', level: 2 });
  expect(screen.getByRole('button', { name: 'Collapse navigation' }).getAttribute('aria-expanded')).toBe('true');
});

test('a hash with view, fleet, nav and closed opens that place', async () => {
  window.history.replaceState(null, '', '#view=cycles&fleet=done&nav=rail&closed=1');
  const errors = vi.spyOn(console, 'error');
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Cycles', level: 2 })).toBeTruthy();
  expect(pickedFleet()).toBe('done');
  expect(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }).checked).toBe(true);
  expect(nav().getAttribute('data-collapsed')).toBe('true');
  expect(selected().map(b => b.getAttribute('aria-label'))).toEqual(['Cycles']);
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test('a view or fleet change is a history entry; a toggle replaces the entry', async () => {
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  const start = window.history.length;
  fireEvent.click(within(nav()).getByRole('button', { name: 'Cycles' }));
  expect(params()).toEqual({ view: 'cycles' });
  expect(window.history.length).toBe(start + 1);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(params()).toEqual({ view: 'cycles', closed: '1' });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse navigation' }));
  expect(params()).toEqual({ view: 'cycles', closed: '1', nav: 'rail' });
  expect(window.history.length).toBe(start + 1);
  pickFleet('done');
  expect(params()).toEqual({ view: 'cycles', closed: '1', nav: 'rail', fleet: 'done' });
  expect(window.history.length).toBe(start + 2);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(params().closed).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: 'Expand navigation' }));
  expect(params().nav).toBeUndefined();
});

test('Back after Now to Cycles shows Now; Forward shows Cycles', async () => {
  render(<App />);
  await screen.findByRole('heading', { name: 'Now', level: 2 });
  fireEvent.click(within(nav()).getByRole('button', { name: 'Cycles' }));
  expect(await screen.findByRole('heading', { name: 'Cycles', level: 2 })).toBeTruthy();
  const popped = () => new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
  let p = popped();
  await act(async () => { window.history.back(); await p; });
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
  p = popped();
  await act(async () => { window.history.forward(); await p; });
  expect(await screen.findByRole('heading', { name: 'Cycles', level: 2 })).toBeTruthy();
});

test('Back and Forward keep the nav rail and Show closed fleets as they are', async () => {
  render(<App />);
  await screen.findByRole('heading', { name: 'Now', level: 2 });
  fireEvent.click(within(nav()).getByRole('button', { name: 'Cycles' }));
  await screen.findByRole('heading', { name: 'Cycles', level: 2 });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse navigation' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  const popped = () => new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
  let p = popped();
  await act(async () => { window.history.back(); await p; });
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
  expect(nav().getAttribute('data-collapsed')).toBe('true');
  expect(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }).checked).toBe(true);
  expect(params()).toEqual({ nav: 'rail', closed: '1' });
  fireEvent.click(screen.getByRole('button', { name: 'Expand navigation' }));
  p = popped();
  await act(async () => { window.history.forward(); await p; });
  expect(await screen.findByRole('heading', { name: 'Cycles', level: 2 })).toBeTruthy();
  expect(nav().getAttribute('data-collapsed')).toBe('false');
  expect(params()).toEqual({ view: 'cycles', closed: '1' });
});

test('a picked fleet hidden by the switch leaves the URL; the switch back on does not return to it', async () => {
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  const toggle = screen.getByRole('checkbox', { name: 'Show closed fleets (1)' });
  fireEvent.click(toggle);
  pickFleet('done');
  expect(params().fleet).toBe('done');
  fireEvent.click(toggle);
  expect(pickedFleet()).toBe('live');
  expect(params().fleet).toBeUndefined();
  fireEvent.click(toggle);
  expect(pickedFleet()).toBe('live');
});

test('a fleet parameter not in the list is dropped from the URL', async () => {
  window.history.replaceState(null, '', '#fleet=gone&view=cycles');
  render(<App />);
  await screen.findByRole('heading', { name: 'Cycles', level: 2 });
  expect(pickedFleet()).toBe('live');
  expect(params()).toEqual({ view: 'cycles' });
});

test('a hashchange (a same-document goto) is read; token is ignored, then dropped on the next write', async () => {
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  act(() => {
    window.history.replaceState(null, '', `#token=${'a'.repeat(64)}&view=alarms`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(await screen.findByRole('heading', { name: 'Alarms', level: 2 })).toBeTruthy();
  fireEvent.click(within(nav()).getByRole('button', { name: 'Workers' }));
  expect(params()).toEqual({ view: 'workers' });
});
