import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import { ALL_FLEETS, fleetLabel } from '../src/components/FleetGroup.jsx';
import { programGraph } from '../src/views/Dependencies.jsx';
import { peerWorkers } from '../src/views/Workers.jsx';
import { summaryLines } from '../src/views/Cycles.jsx';

// The "All fleets" scope (U3.3): the picker's entry, the program graph's
// lanes, and each view's rows grouped by fleet, a peer's with no button.

const TOKEN = 'c'.repeat(64);

const local = { id: 'one', peer: false, file: '/x/one.json', repo: 'acme/host', epic: 1, workers: { a: 'local' } };
const peer = { id: 'peer-acme-fleet2-5', peer: true, file: 'peer:acme/fleet2#5@x', repo: 'acme/fleet2', epic: 5, account: 'x', coordinators: null };
const row = (id, over = {}) => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status: 'cell:queued', worker: 'a', problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false, branch: null, ...over,
});
const summary = {
  cycleId: 'C-peer', at: '2026-12-01T11:00:00Z', outcome: 'ok', counts: { queued: 1, merged: 1 }, streak: 1, latched: null,
  alarms: [{ code: 'stale-pr', issue: 54 }], launched: [{ id: 'Q54', issue: 54, worker: 'b' }],
  comment: { id: 1, author: 'x', at: '2026-12-01T11:00:00Z' },
};
const packagesOf = {
  one: { fleet: 'one', fetchedAt: 'x', edges: [], packages: [row('P1')] },
  [peer.id]: { fleet: peer.id, fetchedAt: 'x', peer: true, edges: [], packages: [row('Q51', { merged: true, state: 'CLOSED' }), row('Q54', { worker: 'b' })], summary, summaryError: null, coordinators: ['x'] },
};
const programs = {
  programs: [
    { id: 'acme/host#1', repo: 'acme/host', epic: 1, title: 'Host', fleet: 'one', fleets: ['one'], peer: false, watched: true, merged: 0, total: 1, dependsOn: ['acme/fleet2#5'], problems: [], error: null },
    { id: 'acme/fleet2#5', repo: 'acme/fleet2', epic: 5, title: 'Peer', fleet: peer.id, fleets: [peer.id], peer: true, watched: true, merged: 2, total: 2, dependsOn: ['acme/other#7'], problems: [], error: null },
    { id: 'acme/other#7', repo: 'acme/other', epic: 7, title: null, fleet: null, fleets: [], peer: false, watched: false, merged: null, total: null, dependsOn: [], problems: [], error: null },
  ],
  edges: [{ from: 'acme/fleet2#5', to: 'acme/host#1' }, { from: 'acme/other#7', to: 'acme/fleet2#5' }],
};

const json = (status, body) => new Response(JSON.stringify(body), { status });
let fetchMock;
function routes(path) {
  if (path === '/api/fleets') return json(200, { fleets: [local, peer] });
  if (path === '/api/programs') return json(200, programs);
  const m = /^\/api\/fleets\/([^/]+)\/(.+)$/.exec(path);
  if (!m) return json(404, { error: 'not found' });
  const id = decodeURIComponent(m[1]);
  if (m[2] === 'packages') return json(200, packagesOf[id]);
  if (id === peer.id) return json(404, { error: `fleet ${id} is a peer` });
  if (m[2] === 'sessions') return json(200, { streak: 0, latched: null, sessions: [], dispatches: {} });
  if (m[2] === 'alarms') return json(200, { newest: 'C1', open: [{ code: 'no-movement', issue: null, firstSeen: 'C1', lastSeen: 'C1' }], resolved: [] });
  if (m[2] === 'cycles') return json(200, { cycles: [{ cycleId: 'C1', at: '2026-12-01T00:00:00Z', outcome: 'ok', streak: 0, counts: {} }] });
  if (m[2] === 'workers/a') return json(200, { worker: 'a', session: null, sessionTimeoutMinutes: 120 });
  if (m[2] === 'config') return json(200, { file: '/x/one.json', raw: { repo: 'acme/host' }, loaded: { repo: 'acme/host' } });
  if (m[2] === 'doctor') return json(200, { exit: 0, lines: [], startedAt: 'x' });
  return json(404, { error: 'not found' });
}
beforeEach(() => {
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

test('programGraph puts each program in its fleet\'s lane, an unwatched one last, merged once every package is', () => {
  const g = programGraph(programs, [local, peer]);
  expect(g.packages.map(p => [p.id, p.phase, p.merged, p.title])).toEqual([
    ['acme/host#1', 'one · acme/host #1', false, '0/1 merged'],
    ['acme/fleet2#5', 'peer-acme-fleet2-5 · acme/fleet2 #5 · peer', true, '2/2 merged'],
    ['acme/other#7', 'Not watched here', false, 'not watched here'],
  ]);
  expect(g.edges).toEqual(programs.edges);
});

test('a program whose fleet failed is not merged, and says the read failed', () => {
  const failed = { ...programs.programs[0], merged: null, total: null, error: 'issue list failed' };
  const [p] = programGraph({ programs: [failed], edges: [] }, [local]).packages;
  expect([p.merged, p.title]).toEqual([false, 'read failed']);
});

test('peerWorkers: the worker labels on a peer\'s packages, with their open packages', () => {
  const list = peerWorkers(packagesOf[peer.id].packages);
  expect(list.map(w => [w.id, w.open.map(p => p.id)])).toEqual([['a', []], ['b', ['Q54']]]);
});

test('summaryLines: a peer summary\'s alarms and launches', () => {
  expect(summaryLines(summary)).toEqual([
    { title: 'Alarms', lines: ['stale-pr (#54)'] },
    { title: 'Launched', lines: ['Q54 (#54) → worker:b'] },
  ]);
  expect(summaryLines({ alarms: [], launched: [] })).toEqual([]);
});

// The Fleet picker is an MUI Select (G0.11): its entries are in a list it
// opens. hidden: the page behind an open list is aria-hidden.
const fleetOptions = () => within(screen.getByRole('listbox', { name: 'Fleet' })).getAllByRole('option');
function pickFleet(value) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Fleet', hidden: true }));
  fireEvent.click(fleetOptions().find(o => o.getAttribute('data-value') === value));
}

async function pickAll(view) {
  render(<App />);
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Fleet' }));
  expect(fleetOptions().map(o => o.textContent)).toEqual(['one (acme/host #1)', 'peer-acme-fleet2-5 (acme/fleet2 #5)', 'All fleets']);
  fireEvent.click(fleetOptions()[2]);
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: view }));
  await screen.findAllByRole('heading', { name: view, level: 2 });
}

const group = id => screen.findByRole('region', { name: `fleet ${id}` });

test('All fleets has no app-bar action, and a peer picked alone has none either', async () => {
  render(<App />);
  const bar = screen.getByRole('banner');
  expect(await within(bar).findByRole('button', { name: 'Run cycle' })).toBeTruthy();
  pickFleet(peer.id);
  expect(within(bar).queryAllByRole('button')).toEqual([]);
  pickFleet(ALL_FLEETS);
  expect(within(bar).queryAllByRole('button')).toEqual([]);
});

test('All fleets: the tiles count every fleet\'s packages', async () => {
  await pickAll('Board');
  expect(within(screen.getByRole('group', { name: 'Packages' })).getByTestId('tile-value').textContent).toBe('3');
  // One board for every fleet: one Board heading, one set of columns, no fleet groups.
  expect(screen.getAllByRole('heading', { name: 'Board', level: 2 })).toHaveLength(1);
  expect(screen.queryByRole('region', { name: 'fleet one' })).toBeNull();
  expect(screen.queryByRole('region', { name: `fleet ${peer.id}` })).toBeNull();
  const queued = screen.getByRole('region', { name: 'Queued' });
  const p1 = await within(queued).findByRole('article', { name: 'P1' });
  expect(p1.textContent).toContain('fleet one');
  const q54 = within(queued).getByRole('article', { name: 'Q54' });
  expect(q54.textContent).toContain(`fleet ${peer.id}`);
  expect(q54.textContent).toContain('attempt on the peer\'s machine');
  // Q51 is closed and merged: Merged, whatever its label says. Merged is a
  // collapsed section under the columns; its toggle opens it.
  fireEvent.click(within(screen.getByRole('region', { name: 'Merged' })).getByRole('button', { name: /^Show Merged/ }));
  expect(within(screen.getByRole('region', { name: 'Merged' })).getByRole('article', { name: 'Q51' }).textContent).toContain(`fleet ${peer.id}`);
  // A peer answers only its packages: nothing here asks it for local state.
  expect(fetchMock.mock.calls.map(c => c[0]).filter(p => p.startsWith(`/api/fleets/${peer.id}/`) && !p.endsWith('/packages'))).toEqual([]);
});

test('All fleets: Dependencies reads /api/programs and draws the program graph', async () => {
  await pickAll('Dependencies');
  const graph = await screen.findByRole('group', { name: 'Program graph' });
  expect([...graph.querySelectorAll('[data-band]')].map(b => b.getAttribute('data-band'))).toEqual([fleetLabel(local), fleetLabel(peer), 'Not watched here']);
  expect(graph.querySelector('path[data-from="acme/fleet2#5"][data-to="acme/host#1"]')).toBeTruthy();
  fireEvent.click(within(graph).getByRole('button', { name: 'acme/fleet2#5' }));
  const panel = screen.getByRole('region', { name: 'Program detail' });
  expect(panel.textContent).toContain('Depends on acme/other#7');
  expect(panel.textContent).toContain('Needed by acme/host#1');
});

test('All fleets: Workers, Alarms and Cycles group by fleet, and the peer group has no button', async () => {
  await pickAll('Workers');
  expect(within(await group('one')).getByRole('article', { name: 'worker a' })).toBeTruthy();
  const pw = await group(peer.id);
  expect(within(pw).getAllByRole('article').map(a => a.getAttribute('aria-label'))).toEqual(['worker a', 'worker b']);
  expect(within(pw).queryAllByRole('button')).toEqual([]);

  fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Alarms' }));
  expect(await within(await group('one')).findByRole('button', { name: 'Resume' })).toBeTruthy();
  const pa = await group(peer.id);
  expect(within(pa).getByRole('table', { name: 'Alarms' }).textContent).toContain('stale-pr');
  expect(within(pa).queryAllByRole('button')).toEqual([]);

  fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Cycles' }));
  expect(await within(await group('one')).findByRole('button', { name: 'C1' })).toBeTruthy();
  const pc = await group(peer.id);
  expect(within(pc).getByRole('region', { name: 'Cycle C-peer' }).textContent).toContain('queued 1 · merged 1');
  expect(within(pc).queryAllByRole('button')).toEqual([]);
});

test('All fleets: Config switches between fleets, and the peer\'s is read-only', async () => {
  await pickAll('Config');
  const which = screen.getByRole('combobox', { name: 'Config of' });
  expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
  fireEvent.change(which, { target: { value: peer.id } });
  const shown = screen.getByRole('region', { name: `config ${peer.id}` });
  expect(shown.textContent).toContain('read-only');
  expect(shown.textContent).toContain('acme/fleet2#5@x');
  // No button but the Merged tile, which only opens the Board.
  expect(within(screen.getByRole('main')).queryAllByRole('button').filter(b => !/^Show \d+ merged$/.test(b.getAttribute('aria-label')))).toEqual([]);
});

test('a fleet whose packages fail shows its error in its group; the others still show', async () => {
  const base = routes;
  fetchMock.mockImplementation(async (path) => (path === `/api/fleets/${peer.id}/packages` ? json(502, { error: 'peer read failed' }) : base(path)));
  await pickAll('Workers');
  expect((await group(peer.id)).textContent).toContain('peer read failed');
  expect(within(await group('one')).getByRole('article', { name: 'worker a' })).toBeTruthy();
});
