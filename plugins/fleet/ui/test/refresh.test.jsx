import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App, { REFRESH_MS } from '../src/App.jsx';

// The Board reads the packages again every REFRESH_MS while the page is
// visible, in place: the view is not remounted, and a failed read keeps the
// last data. Closed and non-package issues stay off the columns and tiles.

const TOKEN = 'e'.repeat(64);

const row = (id, over = {}) => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status: 'cell:queued', worker: 'a', problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false, package: true, ...over,
});

let rows;
let packagesStatus;
let visibility;
const json = (status, body) => new Response(JSON.stringify(body), { status });
function routes(path) {
  if (path === '/api/fleets') return json(200, { fleets: [{ id: 'one', repo: 'acme/host', epic: 1 }] });
  if (path.split('?')[0] === '/api/fleet-status') return json(200, { fleets: { one: { closed: false, error: null } } });
  if (path === '/api/fleets/one/packages') {
    return packagesStatus === 200 ? json(200, { fleet: 'one', fetchedAt: 'x', edges: [], packages: rows }) : json(packagesStatus, { error: 'tracker down' });
  }
  if (path === '/api/fleets/one/sessions') return json(200, { sessions: [], dispatches: {} });
  return json(404, { error: 'not found' });
}
let fetchMock;
const calls = path => fetchMock.mock.calls.filter(c => c[0] === path).length;

beforeEach(() => {
  // Now is the default view; these tests read the Board.
  window.history.replaceState(null, '', '#view=board');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  rows = [row('P1'), row('N1', { status: null, package: false })];
  packagesStatus = 200;
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (path) => routes(path));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const tick = () => act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
const value = name => within(screen.getByRole('group', { name })).getByTestId('tile-value').textContent;

test('after 30 s the packages are read again and the Board shows the new data', async () => {
  render(<App />);
  expect(await screen.findByRole('article', { name: 'P1' })).toBeTruthy();
  expect(calls('/api/fleets/one/packages')).toBe(1);
  rows = [...rows, row('P2', { status: 'cell:active' })];
  await tick();
  expect(calls('/api/fleets/one/packages')).toBe(2);
  expect(within(screen.getByRole('region', { name: 'Active' })).getByRole('article', { name: 'P2' })).toBeTruthy();
  expect(value('Packages')).toBe('2');
});

test('a timed read does not remount the view', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  fireEvent.click(screen.getByRole('button', { name: 'Show Not a package (1)' }));
  const sessions = calls('/api/fleets/one/sessions');
  await tick();
  expect(calls('/api/fleets/one/packages')).toBe(2);
  // A remount would collapse Not a package again and read the sessions again.
  expect(screen.getByRole('button', { name: 'Hide Not a package (1)' })).toBeTruthy();
  expect(calls('/api/fleets/one/sessions')).toBe(sessions);
});

test('a failed timed read keeps the last data', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  packagesStatus = 502;
  await tick();
  expect(calls('/api/fleets/one/packages')).toBe(2);
  expect(screen.getByRole('article', { name: 'P1' })).toBeTruthy();
  expect(screen.queryByText('tracker down')).toBeNull();
});

test('no read while the tab is hidden; one when it is visible again', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  visibility = 'hidden';
  await tick();
  await tick();
  expect(calls('/api/fleets/one/packages')).toBe(1);
  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(calls('/api/fleets/one/packages')).toBe(2);
});

test('the tiles count no closed issue and no issue that is not a package; a closed merged package counts in Merged', async () => {
  rows = [
    row('P1'),
    row('N1', { status: null, package: false }),
    row('C1', { state: 'CLOSED', status: null, package: false }),
    row('C2', { state: 'CLOSED', status: 'cell:queued' }),
    row('C3', { state: 'CLOSED', status: 'cell:merged', merged: true }),
    row('U1', { status: null }),
  ];
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  expect(value('Packages')).toBe('3');
  expect(value('Queued')).toBe('1');
  expect(value('Merged')).toBe('1');
  expect(value('Backlog')).toBe('1');
  const backlog = screen.getByRole('region', { name: 'Backlog' });
  expect(within(backlog).getAllByRole('article').map(a => a.getAttribute('aria-label'))).toEqual(['U1']);
  expect(screen.queryByRole('group', { name: 'No column' })).toBeNull();
});

test('the Backlog tile is always shown, after Packages, and equals the Backlog column', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  const tiles = screen.getAllByTestId('tile-value').map(v => v.parentElement.getAttribute('aria-label'));
  expect(tiles.slice(0, 2)).toEqual(['Packages', 'Backlog']);
  expect(value('Backlog')).toBe('0');
  expect(within(screen.getByRole('region', { name: 'Backlog' })).queryAllByRole('article')).toEqual([]);
});
