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
