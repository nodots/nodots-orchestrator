import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import { ALL_FLEETS } from '../src/components/FleetGroup.jsx';

// A closed fleet (fleet close, #354: its epic is closed) is left out of the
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
  if (path === '/api/fleet-status') return json(200, { fleets: Object.fromEntries(list.map(f => [f.id, { closed: f.closed, error: null }])) });
  const m = /^\/api\/fleets\/([^/]+)\/(packages|sessions)$/.exec(path);
  if (m && m[2] === 'packages') return json(200, packagesOf[m[1]]);
  if (m) return json(200, { sessions: [], dispatches: {} });
  return json(404, { error: 'not found' });
}
let fetchMock;
beforeEach(() => {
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

const options = picker => within(picker).getAllByRole('option').map(o => o.textContent);

test('a closed fleet is left out of the picker; the switch shows it, marked closed', async () => {
  render(<App />);
  const picker = await screen.findByRole('combobox', { name: 'Fleet' });
  expect(options(picker)).toEqual(['live (acme/host #2)', 'All fleets']);
  expect(picker.value).toBe('live');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(options(picker)).toEqual(['done (acme/host #1) · closed', 'live (acme/host #2)', 'All fleets']);
  expect(picker.value).toBe('live');
});

test('All fleets reads no closed fleet until the switch is on', async () => {
  render(<App />);
  const picker = await screen.findByRole('combobox', { name: 'Fleet' });
  fireEvent.change(picker, { target: { value: ALL_FLEETS } });
  expect(await screen.findByRole('article', { name: 'L1' })).toBeTruthy();
  expect(screen.queryByRole('article', { name: 'D1' })).toBeNull();
  expect(fetchMock.mock.calls.map(c => c[0])).not.toContain('/api/fleets/done/packages');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(await screen.findByRole('article', { name: 'D1' })).toBeTruthy();
});

test('a picked fleet hidden by the switch gives way to the first shown', async () => {
  render(<App />);
  const picker = await screen.findByRole('combobox', { name: 'Fleet' });
  const toggle = screen.getByRole('checkbox', { name: 'Show closed fleets (1)' });
  fireEvent.click(toggle);
  fireEvent.change(picker, { target: { value: 'done' } });
  expect(picker.value).toBe('done');
  fireEvent.click(toggle);
  expect(picker.value).toBe('live');
});

test('every fleet closed: an info note, and no switch-less dead end', async () => {
  list = list.map(f => ({ ...f, closed: true }));
  render(<App />);
  expect(await screen.findByText('Every fleet here is closed (2). Switch on Show closed fleets to see them.')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (2)' }));
  const picker = await screen.findByRole('combobox', { name: 'Fleet' });
  expect(options(picker)).toEqual(['done (acme/host #1) · closed', 'live (acme/host #2) · closed', 'All fleets']);
});

test('a status that cannot be read shows every fleet', async () => {
  fetchMock.mockImplementation(async (path) => (path === '/api/fleet-status' ? json(502, { error: 'boom' }) : routes(path)));
  render(<App />);
  const picker = await screen.findByRole('combobox', { name: 'Fleet' });
  expect(options(picker)).toEqual(['done (acme/host #1)', 'live (acme/host #2)', 'All fleets']);
});

test('no closed fleet: no switch', async () => {
  list = list.map(f => ({ ...f, closed: false }));
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  expect(screen.queryByRole('checkbox', { name: /Show closed fleets/ })).toBeNull();
});
