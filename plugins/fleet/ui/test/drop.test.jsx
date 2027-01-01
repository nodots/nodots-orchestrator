import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import { DropBadge, ALL_FLEETS, ageText, fleetLabel } from '../src/components/FleetGroup.jsx';

// A drop fleet (L0.4): a peer read from a snapshot its machine uploads. Its
// views are the local fleet's, read-only, with its host, age and staleness.
// The server shapes are L0.3's (#421); every fixture here is constructed.

const TOKEN = 'd'.repeat(64);
const NOW = Date.parse('2026-12-16T12:00:00.000Z');

const drop = {
  id: 'drop-box', peer: true, drop: true, file: '/srv/drop/box/snapshot.json', dir: '/srv/drop/box', host: 'box.example',
  at: '2026-12-16T11:55:00Z', repo: 'acme/far', epic: 9, targets: [], workers: { g: 'local', h: 'local', ext: 'external' },
};
const peer = { id: 'peer-acme-fleet2-5', peer: true, file: 'peer:acme/fleet2#5@x', repo: 'acme/fleet2', epic: 5, account: 'x', coordinators: null };

const row = (id, over = {}) => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status: 'cell:queued', worker: null, problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false, branch: null, ...over,
});
const snapshot = (over = {}) => ({ host: 'box.example', at: '2026-12-16T11:55:00Z', ageSeconds: 300, stale: false, ...over });
const packagesOf = over => ({
  fleet: drop.id, fetchedAt: '2026-12-16T11:55:00Z', peer: true, drop: true, snapshot: snapshot(over), edges: [],
  packages: [
    row('R61', { status: 'cell:active', worker: 'g', session: true, branch: 'feat/r61' }),
    row('R62', { status: 'cell:awaiting-review', worker: 'h', branch: 'feat/r62' }),
    row('R63', { worker: 'ext', branch: 'feat/r63' }),
  ],
});
const sessions = {
  stateDir: '/srv/drop/box/state', streak: 2, latched: null, lastCycleId: 'C9', unposted: [],
  sessions: [
    { id: 'R61', issue: 61, worker: 'g', status: 'running', alive: true, pid: 4242, attempt: 2, tier: 'default', startedAt: '2026-12-16T11:00:00.000Z' },
    { id: 'R62', issue: 62, worker: 'h', status: 'done', alive: false, pid: 4243, attempt: 1, tier: 'default', outcome: 'pr-opened', startedAt: '2026-12-16T09:00:00.000Z', endedAt: '2026-12-16T10:30:00.000Z' },
  ],
  dispatches: { R61: [{ n: 1, tier: 'default', ts: '2026-12-16T10:00:00Z' }, { n: 2, tier: 'default', reason: 'retry', ts: '2026-12-16T11:00:00Z' }] },
};
const alarms = { newest: 'C9', open: [{ code: 'no-movement', issue: null, firstSeen: 'C8', lastSeen: 'C9' }], resolved: [] };
const cycles = {
  cycles: [
    { cycleId: 'C9', at: '2026-12-16T11:50:00Z', outcome: 'ok', streak: 2, counts: { active: 1 }, alarms: alarms.open },
    { cycleId: 'C8', at: '2026-12-16T11:40:00Z', outcome: 'ok', streak: 1, counts: { active: 1 }, alarms: alarms.open },
  ],
};

const json = (status, body) => new Response(JSON.stringify(body), { status });
let fetchMock;
let fleetList;
let snap;
function routes(path) {
  if (path === '/api/fleets') return json(200, { fleets: fleetList });
  if (path.startsWith('/api/fleet-status')) return json(200, { fleets: {} });
  const m = /^\/api\/fleets\/([^/]+)\/(.+)$/.exec(path);
  if (!m) return json(404, { error: 'not found' });
  const id = decodeURIComponent(m[1]);
  // The unblock wizard's read (UW) answers a peer read-only; these have no decision alarm.
  if (m[2] === 'unblock') return json(200, { fleet: id, readOnly: true, reason: `${id} is a peer`, items: [] });
  if (id === peer.id) {
    if (m[2] === 'packages') return json(200, { fleet: peer.id, fetchedAt: 'x', peer: true, edges: [], packages: [row('Q51', { worker: 'b' })], summary: null, summaryError: null, coordinators: ['x'] });
    return json(404, { error: `fleet ${id} is a peer` });
  }
  if (m[2] === 'packages') return json(200, packagesOf(snap));
  if (m[2] === 'sessions') return json(200, sessions);
  if (m[2] === 'alarms') return json(200, alarms);
  if (m[2] === 'cycles') return json(200, cycles);
  // A drop fleet has no worker detail, config or action route.
  return json(404, { error: `fleet ${id} is a drop fleet` });
}

beforeEach(() => {
  window.history.replaceState(null, '', '#view=board');
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fleetList = [drop];
  snap = {};
  fetchMock = vi.fn(async (path) => routes(path));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const calls = () => fetchMock.mock.calls.map(c => [c[0], (c[1] && c[1].method) || 'GET']);
const posts = () => calls().filter(([, method]) => method !== 'GET');
const workerDetails = () => calls().filter(([p]) => /\/workers\//.test(p));

async function open(view) {
  render(<App />);
  await screen.findByRole('heading', { name: 'Board', level: 2 });
  if (view !== 'Board') {
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: view }));
    await screen.findByRole('heading', { name: view, level: 2 });
  }
}

test('a drop fleet\'s label ends "· drop <host>"; a GitHub peer\'s still ends "· peer"', () => {
  expect(fleetLabel(drop)).toBe('drop-box · acme/far #9 · drop box.example');
  expect(fleetLabel(peer)).toBe('peer-acme-fleet2-5 · acme/fleet2 #5 · peer');
  expect(fleetLabel({ id: 'one', repo: 'acme/host', epic: 1, peer: false })).toBe('one · acme/host #1');
});

test('ageText: minutes under an hour, hours and minutes over it', () => {
  expect(ageText(0)).toBe('0 min');
  expect(ageText(300)).toBe('5 min');
  expect(ageText(3599)).toBe('59 min');
  expect(ageText(3600)).toBe('1 h');
  expect(ageText(2 * 3600 + 7 * 60)).toBe('2 h 7 min');
});

test('the badge reads "snapshot 5 min", and "stale" in the warning color when stale', () => {
  const { container, rerender } = render(<DropBadge snapshot={snapshot()} />);
  const chip = () => container.querySelector('.MuiChip-root');
  expect(chip().textContent).toBe('snapshot 5 min');
  expect(chip().className).not.toContain('MuiChip-colorWarning');
  rerender(<DropBadge snapshot={snapshot({ ageSeconds: 3 * 3600, stale: true })} />);
  expect(chip().textContent).toBe('snapshot 3 h · stale');
  expect(chip().className).toContain('MuiChip-colorWarning');
});

test('a snapshot with no age says so, and is not given one', () => {
  const { container } = render(<DropBadge snapshot={undefined} />);
  expect(container.querySelector('.MuiChip-root').textContent).toBe('snapshot age unknown');
  expect(container.querySelector('.MuiChip-root').className).toContain('MuiChip-colorWarning');
});

test('the shell shows the badge beside a drop fleet, and no action', async () => {
  snap = { ageSeconds: 7200, stale: true };
  await open('Board');
  const bar = screen.getByRole('banner');
  expect((await within(bar).findByText('snapshot 2 h · stale')).closest('.MuiChip-root').className).toContain('MuiChip-colorWarning');
  expect(within(bar).queryAllByRole('button')).toEqual([]);
});

test('Board: a drop fleet reads its sessions, so a card shows its attempt', async () => {
  await open('Board');
  const card = await screen.findByRole('article', { name: 'R61' });
  await within(card).findByText(/attempt 2 · tier default/);
  expect(calls().map(([p]) => p)).toContain(`/api/fleets/${drop.id}/sessions`);
  expect(posts()).toEqual([]);
});

test('Cycles: a drop fleet shows its snapshot\'s charts, with no record list', async () => {
  await open('Cycles');
  const chart = await screen.findByRole('region', { name: 'Counts per cycle' });
  for (const f of within(chart).getAllByRole('figure')) expect(within(f).getAllByTestId('point')).toHaveLength(2);
  expect(screen.queryByRole('list', { name: 'Cycle records' })).toBeNull();
  expect(screen.getByText(/read-only from a snapshot its machine uploads/)).toBeTruthy();
  expect(posts()).toEqual([]);
});

test('Alarms: a drop fleet lists its open alarms, with no Resume', async () => {
  await open('Alarms');
  const table = await screen.findByRole('table', { name: 'Alarms' });
  expect(table.querySelector('[data-code="no-movement"]')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Latch' }).textContent).toContain('Streak: 2');
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  expect(screen.getByText(/read-only from a snapshot its machine uploads/)).toBeTruthy();
  expect(posts()).toEqual([]);
});

test('Workers: a drop fleet lists its workers with their sessions, no Stop, no log; no /workers/:worker read', async () => {
  await open('Workers');
  const g = await screen.findByRole('article', { name: 'worker g' });
  await within(g).findByText(/R61 #61/);
  expect(g.textContent).toContain('attempt 2 · tier default');
  expect(g.textContent).toContain('running');
  expect(g.textContent).toContain('dispatch 2 · default · retry');
  const h = screen.getByRole('article', { name: 'worker h' });
  expect(h.textContent).toContain('R62 #62');
  expect(h.textContent).toContain('session done (pr-opened) after 1h 30m');
  const ext = screen.getByRole('article', { name: 'worker ext' });
  expect(ext.textContent).toContain('R63 #63');
  const main = screen.getByRole('main');
  expect(within(main).queryByRole('button', { name: 'Stop' })).toBeNull();
  expect(within(main).queryByRole('button', { name: 'Show log and worktree' })).toBeNull();
  expect(screen.getByText(/read-only from a snapshot its machine uploads/)).toBeTruthy();
  expect(workerDetails()).toEqual([]);
  expect(posts()).toEqual([]);
});

test('Config: a drop fleet shows the drop note and --drop <dir>, read-only', async () => {
  await open('Config');
  const shown = screen.getByRole('region', { name: `config ${drop.id}` });
  expect(shown.textContent).toContain('read-only from a snapshot its machine uploads: no action runs on it from here.');
  expect(shown.textContent).toContain('--drop');
  expect(shown.textContent).toContain('/srv/drop/box');
  expect(shown.textContent).toContain('box.example');
  // No button but the Merged tile, which only opens the Board.
  expect(within(screen.getByRole('main')).queryAllByRole('button').filter(b => !/^Show \d+ merged$/.test(b.getAttribute('aria-label')))).toEqual([]);
  expect(calls().map(([p]) => p).filter(p => p.endsWith('/config'))).toEqual([]);
});

test('All fleets: a drop fleet\'s group is labeled with its host and carries the badge; a GitHub peer is unchanged', async () => {
  fleetList = [drop, peer];
  await open('Workers');
  // The Fleet picker is an MUI Select (G0.11): its entries are in a list it opens.
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Fleet' }));
  fireEvent.click(within(screen.getByRole('listbox', { name: 'Fleet' })).getByRole('option', { name: 'All fleets' }));
  const dg = await screen.findByRole('region', { name: `fleet ${drop.id}` });
  expect(within(dg).getByRole('heading', { level: 3, name: /drop box\.example/ })).toBeTruthy();
  expect(within(dg).getByText('snapshot 5 min')).toBeTruthy();
  expect(await within(dg).findByRole('article', { name: 'worker g' })).toBeTruthy();
  const pg = screen.getByRole('region', { name: `fleet ${peer.id}` });
  expect(within(pg).getAllByRole('heading', { level: 3 })[0].textContent).toBe(fleetLabel(peer));
  expect(within(pg).queryByText(/snapshot/)).toBeNull();
  expect(within(pg).getByRole('article', { name: 'worker b' })).toBeTruthy();
  // The GitHub peer still answers only its packages.
  expect(calls().map(([p]) => p).filter(p => p.startsWith(`/api/fleets/${peer.id}/`) && !p.endsWith('/packages'))).toEqual([]);
  expect(workerDetails()).toEqual([]);
});
