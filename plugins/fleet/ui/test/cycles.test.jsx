import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import Cycles from '../src/views/Cycles.jsx';

const TOKEN = 'c'.repeat(64);

// A record in the shape cycle.js writes to <stateDir>/cycles/<id>.json.
function record(over) {
  return {
    cycleId: 'X', at: '2026-11-24T08:00:00.000Z', dryRun: false, outcome: 'exhaustion',
    movement: [], counts: { open: 7, queued: 4, active: 1, awaitingReview: 1, blocked: 3, merged: 1, live: 1, wipCap: 2, wipFree: 1 },
    alarms: [], launched: [], reaped: [], escalations: [], parked: [], promoted: [], assigned: [], held: [],
    verify: [], review: [], merge: [], sync: null, streak: 0, latched: null,
    ...over,
  };
}

// Newest first, as GET /api/fleets/:id/cycles returns them (src/ui/model.js).
const cycles = [
  record({
    cycleId: '20261128T080000Z-0005', at: '2026-11-28T08:00:00.000Z', outcome: 'alarm', streak: 3,
    counts: { open: 7, queued: 2, active: 3, awaitingReview: 1, blocked: 0, merged: 1, live: 3, wipCap: 3, wipFree: 0 },
    alarms: [{ code: 'latched', detail: 'stop condition fired after 3 cycles without movement' }],
    latched: { at: '2026-11-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' },
  }),
  record({
    cycleId: '20261127T080000Z-0004', at: '2026-11-27T08:00:00.000Z', outcome: 'exhaustion', streak: 2, dryRun: true,
    counts: { open: 7, queued: 3, active: 2, awaitingReview: 1, blocked: 0, merged: 1, live: 2, wipCap: 3, wipFree: 1 },
    launched: [{ id: 'P1.4', issue: 14, worker: 'b', mode: 'fresh', tier: 'default', attempt: 1, branch: 'feat/p1-4' }],
  }),
  record({
    cycleId: '20261126T080000Z-0003', at: '2026-11-26T08:00:00.000Z', outcome: 'alarm', streak: 1, counts: {},
    alarms: [{ code: 'locked', detail: 'another cycle holds the lock' }],
  }),
  record({
    cycleId: '20261125T080000Z-0002', at: '2026-11-25T08:00:00.000Z', outcome: 'movement', streak: 0,
    movement: [{ package: 'P1.1', issue: 11, artifact: { type: 'merged', ref: 'acme/api#101' } }],
  }),
];

let fetchMock;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (path) => {
    if (path === '/api/fleets/fleet/cycles') return new Response(JSON.stringify({ cycles }), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

async function view() {
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  return screen.findByRole('region', { name: 'Counts per cycle' });
}

test('the view is the heading and the five charts: no list, no filter, no record detail', async () => {
  const chart = await view();
  expect(screen.getByRole('heading', { name: 'Cycles', level: 2 })).toBeTruthy();
  expect(within(chart).getAllByRole('figure').map(f => f.getAttribute('aria-label'))).toEqual(['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued']);
  expect(screen.queryByRole('list', { name: 'Cycle records' })).toBeNull();
  expect(screen.queryByLabelText('Outcome')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryAllByRole('button')).toEqual([]);
  for (const c of cycles) expect(screen.queryByRole('region', { name: `Cycle ${c.cycleId}` })).toBeNull();
  expect(screen.queryByText(/streak/)).toBeNull();
});

test('the chart has one point per cycle record in each of five series, each on its own scale', async () => {
  const chart = await view();
  const figures = within(chart).getAllByRole('figure');
  expect(figures.map(f => f.getAttribute('aria-label'))).toEqual(['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued']);
  for (const f of figures) expect(within(f).getAllByTestId('point')).toHaveLength(cycles.length);
  // Own scale: each series' axis tops out at its own maximum, and its maximum is drawn at the top.
  expect(within(figures[2]).getByTestId('y-max').textContent).toBe('3');
  expect(within(figures[3]).getByTestId('y-max').textContent).toBe('3');
  expect(within(figures[4]).getByTestId('y-max').textContent).toBe('4');
  expect(within(figures[0]).getByTestId('y-max').textContent).toBe('1');
  const cy = (f, i) => Number(within(f).getAllByTestId('mark')[i].getAttribute('cy'));
  const top = cy(figures[4], 0); // Queued 4, oldest record, at its own maximum
  expect(cy(figures[2], 3)).toBe(top); // Active 3, newest, at its own maximum
  expect(cy(figures[0], 3)).toBe(top); // Merged 1, newest, at its own maximum
  expect(cy(figures[4], 3)).toBeGreaterThan(top); // Queued 2 of 4
  // Blocked plots counts.blocked, oldest first; the record with no counts is a hollow marker, not a zero.
  const blocked = within(figures[3]).getAllByTestId('point').map(p => p.querySelector('title').textContent);
  expect(blocked).toEqual(['20261125T080000Z-0002: 3', '20261126T080000Z-0003: no count', '20261127T080000Z-0004: 0', '20261128T080000Z-0005: 0']);
  const blockedBaseline = Number(within(figures[3]).getByTestId('baseline').getAttribute('y1'));
  expect(cy(figures[3], 1)).toBeGreaterThan(blockedBaseline);
  expect(cy(figures[3], 0)).toBeLessThan(blockedBaseline);
  // The no-count marker sits below the axis, where no value can be.
  const baseline = Number(within(figures[2]).getByTestId('baseline').getAttribute('y1'));
  expect(cy(figures[2], 1)).toBeGreaterThan(baseline);
  expect(cy(figures[2], 0)).toBeLessThan(baseline);
  // Oldest to newest, left to right; a record with no count is a point marked as such, never a zero.
  const active = within(figures[2]).getAllByTestId('point').map(p => p.querySelector('title').textContent);
  expect(active).toEqual(['20261125T080000Z-0002: 1', '20261126T080000Z-0003: no count', '20261127T080000Z-0004: 2', '20261128T080000Z-0005: 3']);
});

test('every chart SVG is drawn at the full width of its figure and keeps its viewBox', async () => {
  const chart = await view();
  const svgs = within(chart).getAllByRole('figure').map(f => f.querySelector('svg'));
  expect(svgs).toHaveLength(5);
  for (const svg of svgs) {
    expect(svg.getAttribute('width')).toBe('100%');
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+ \d+$/);
  }
});

test('a cycles read that fails shows its error and no chart', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'cycle record x is not JSON' }), { status: 500 }));
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  expect(await screen.findByText('GET /api/fleets/fleet/cycles: 500 cycle record x is not JSON')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Counts per cycle' })).toBeNull();
  expect(screen.queryAllByRole('figure')).toEqual([]);
});

test('a fleet with no cycle records says so, with no chart', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ cycles: [] }), { status: 200 }));
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  expect(await screen.findByText('no cycle records yet')).toBeTruthy();
  expect(screen.queryAllByRole('figure')).toEqual([]);
});

// All fleets (A1.5): one set of charts, each point the sum over fleets.
const entry = (id, over = {}) => ({ fleet: { id, peer: false, repo: 'acme/host', epic: 1 }, status: 'ok', data: { packages: [] }, ...over });
const rec = (cycleId, at, counts) => record({ cycleId, at, counts: { open: 0, ...counts } });
// Newest first, per fleet. Time order: one-1, two-1, one-2, two-2.
const byFleet = {
  one: [
    rec('one-2', '2026-12-02T08:00:00.000Z', { queued: 5, active: 1, merged: 2, awaitingReview: 0, blocked: 0 }),
    rec('one-1', '2026-12-01T08:00:00.000Z', { queued: 4, active: 2, merged: 1, awaitingReview: 0, blocked: 0 }),
  ],
  two: [
    rec('two-2', '2026-12-03T08:00:00.000Z', { queued: 7, active: 1, merged: 3, awaitingReview: 0, blocked: 0 }),
    rec('two-1', '2026-12-01T12:00:00.000Z', { queued: 10, active: 3, merged: 0, awaitingReview: 0, blocked: 0 }),
  ],
};
const titles = fig => within(fig).getAllByTestId('point').map(p => p.querySelector('title').textContent);

test('All fleets: one set of charts, each point the sum of each fleet\'s newest counts at that time', async () => {
  fetchMock.mockImplementation(async (path) => {
    const m = /^\/api\/fleets\/([^/]+)\/cycles$/.exec(path);
    return m && byFleet[m[1]] ? new Response(JSON.stringify({ cycles: byFleet[m[1]] }), { status: 200 }) : new Response('{}', { status: 404 });
  });
  render(<Cycles all={[entry('one'), entry('two')]} />);
  const chart = await screen.findByRole('region', { name: 'Counts per cycle' });
  expect(screen.getAllByRole('region', { name: 'Counts per cycle' })).toHaveLength(1);
  const figs = within(chart).getAllByRole('figure');
  expect(figs.map(f => f.getAttribute('aria-label'))).toEqual(['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued']);
  // one-1 alone; two joins at two-1; one-2 replaces one-1; two-2 replaces two-1.
  expect(titles(figs[4])).toEqual(['one one-1, total: 4', 'two two-1, total: 14', 'one one-2, total: 15', 'two two-2, total: 12']);
  expect(titles(figs[2])).toEqual(['one one-1, total: 2', 'two two-1, total: 5', 'one one-2, total: 4', 'two two-2, total: 2']);
  expect(titles(figs[0])).toEqual(['one one-1, total: 1', 'two two-1, total: 1', 'one one-2, total: 2', 'two two-2, total: 5']);
  expect(screen.getByTestId('charts-scope').textContent).toBe('Total over one, two.');
});

test('All fleets: one fleet\'s read fails; its error is shown and the charts cover the other', async () => {
  fetchMock.mockImplementation(async (path) => (path === '/api/fleets/one/cycles'
    ? new Response(JSON.stringify({ cycles: byFleet.one }), { status: 200 })
    : new Response(JSON.stringify({ error: 'cycle record x is not JSON' }), { status: 500 })));
  render(<Cycles all={[entry('one'), entry('two')]} />);
  expect(await screen.findByText('fleet two: GET /api/fleets/two/cycles: 500 cycle record x is not JSON')).toBeTruthy();
  const chart = screen.getByRole('region', { name: 'Counts per cycle' });
  expect(titles(within(chart).getByRole('figure', { name: 'Queued' }))).toEqual(['one one-1, total: 4', 'one one-2, total: 5']);
  expect(screen.getByTestId('charts-scope').textContent).toBe('Total over one. Left out: two (unreadable).');
});

test('All fleets: two fleets with the same cycle id are two points', async () => {
  const same = id => [rec('C-1', id === 'one' ? '2026-12-01T08:00:00.000Z' : '2026-12-01T09:00:00.000Z', { queued: id === 'one' ? 1 : 2, active: 0, merged: 0, awaitingReview: 0, blocked: 0 })];
  fetchMock.mockImplementation(async path => new Response(JSON.stringify({ cycles: same(/fleets\/(\w+)\//.exec(path)[1]) }), { status: 200 }));
  render(<Cycles all={[entry('one'), entry('two')]} />);
  const chart = await screen.findByRole('region', { name: 'Counts per cycle' });
  expect(titles(within(chart).getByRole('figure', { name: 'Queued' }))).toEqual(['one C-1, total: 1', 'two C-1, total: 3']);
});

test('All fleets: a record with no count adds nothing, never 0; a peer is named and not read', async () => {
  fetchMock.mockImplementation(async (path) => {
    const m = /^\/api\/fleets\/([^/]+)\/cycles$/.exec(path);
    if (m[1] === 'one') return new Response(JSON.stringify({ cycles: [record({ cycleId: 'n', at: '2026-12-02T00:00:00.000Z', counts: {} })] }), { status: 200 });
    return new Response(JSON.stringify({ cycles: byFleet.two }), { status: 200 });
  });
  const peer = entry('gh', { fleet: { id: 'gh', peer: true, repo: 'acme/x', epic: 2 } });
  render(<Cycles all={[entry('one'), entry('two'), peer]} />);
  const chart = await screen.findByRole('region', { name: 'Counts per cycle' });
  expect(titles(within(chart).getByRole('figure', { name: 'Queued' }))).toEqual(['two two-1, total: 10', 'one n, total: 10', 'two two-2, total: 7']);
  expect(fetchMock.mock.calls.map(c => c[0])).not.toContain('/api/fleets/gh/cycles');
  expect(screen.getByText(/has no cycle records here, so it is not in the charts: gh/)).toBeTruthy();
  expect(screen.getByTestId('charts-scope').textContent).toBe('Total over one, two. Left out: gh (a peer).');
});
