import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Board from '../src/views/Board.jsx';
import Cycles from '../src/views/Cycles.jsx';

// B0.9: the selections inside a view live in the URL fragment with B0.8's
// module (src/urlState.js): the Board's Not a package toggle (other=1). The
// Cycles view (A1.4) has no selection: an old link with outcome or cycle in it
// opens the charts, and the view writes neither.

const TOKEN = 'd'.repeat(64);

function record(cycleId, outcome) {
  return { cycleId, at: `${cycleId.slice(0, 4)}-11-28T08:00:00.000Z`, dryRun: false, outcome, counts: {}, streak: 0, latched: null };
}

// Newest first, as GET /api/fleets/:id/cycles returns them.
const cycles = [
  record('20261128T080000Z-0005', 'alarm'),
  record('20261127T080000Z-0004', 'exhaustion'),
  record('20261126T080000Z-0003', 'alarm'),
  record('20261125T080000Z-0002', 'movement'),
];

const row = (over) => ({
  id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:queued', worker: null, problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false, ...over,
});
const packages = {
  fleet: 'fleet', fetchedAt: 'x', edges: [],
  packages: [row({ id: 'P1', issue: 1 }), row({ id: 'N1', issue: 9, title: 'A question', status: null, package: false })],
};

beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  vi.stubGlobal('fetch', vi.fn(async (path) => {
    if (/^\/api\/fleets\/[^/]+\/cycles$/.test(path)) return new Response(JSON.stringify({ cycles }), { status: 200 });
    if (/^\/api\/fleets\/[^/]+\/sessions$/.test(path)) return new Response(JSON.stringify({ sessions: [], dispatches: {} }), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const params = () => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));
const setHash = hash => window.history.replaceState(null, '', hash);

async function oneFleet() {
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  return screen.findByRole('region', { name: 'Counts per cycle' });
}

test('Cycles: an old link with outcome and cycle opens the charts, with no error and no list, filter or detail', async () => {
  setHash('#view=cycles&outcome=alarm&cycle=20261126T080000Z-0003');
  const errors = vi.spyOn(console, 'error');
  const warnings = vi.spyOn(console, 'warn');
  const chart = await oneFleet();
  expect(within(chart).getAllByRole('figure')).toHaveLength(5);
  // The charts do not follow the old link's filter: every record is a point.
  for (const f of within(chart).getAllByRole('figure')) expect(within(f).getAllByTestId('point')).toHaveLength(cycles.length);
  expect(screen.queryByLabelText('Outcome')).toBeNull();
  expect(screen.queryByRole('list', { name: 'Cycle records' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Cycle 20261126T080000Z-0003' })).toBeNull();
  // Read-only: the view writes nothing to the URL.
  expect(params()).toEqual({ view: 'cycles', outcome: 'alarm', cycle: '20261126T080000Z-0003' });
  expect(errors).not.toHaveBeenCalled();
  expect(warnings).not.toHaveBeenCalled();
  errors.mockRestore();
  warnings.mockRestore();
});

test('Cycles in All fleets: the URL\'s outcome and cycle are not read, and one set of charts covers the fleets', async () => {
  setHash('#view=cycles&fleet=*&outcome=movement&cycle=20261126T080000Z-0003');
  const all = ['one', 'two'].map(id => ({ fleet: { id, peer: false, repo: 'acme/host', epic: 1 }, status: 'ok', data: { packages: [] } }));
  render(<Cycles all={all} />);
  const charts = await screen.findAllByRole('region', { name: 'Counts per cycle' });
  expect(charts).toHaveLength(1);
  // Both fleets return the same cycle ids: two fleets, two points each.
  for (const f of within(charts[0]).getAllByRole('figure')) expect(within(f).getAllByTestId('point')).toHaveLength(cycles.length * 2);
  expect(screen.queryByLabelText('Outcome')).toBeNull();
  expect(screen.queryAllByRole('list', { name: 'Cycle records' })).toEqual([]);
  expect(params()).toEqual({ view: 'cycles', fleet: '*', outcome: 'movement', cycle: '20261126T080000Z-0003' });
});

test('Board: other=1 in the URL shows Not a package; the toggle writes and removes other in place', () => {
  setHash('#view=board&other=1');
  const start = window.history.length;
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(within(screen.getByRole('region', { name: 'Not a package' })).getByRole('article', { name: 'N1' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide Not a package (1)' }));
  expect(screen.queryByRole('region', { name: 'Not a package' })).toBeNull();
  expect(params()).toEqual({ view: 'board' });
  fireEvent.click(screen.getByRole('button', { name: 'Show Not a package (1)' }));
  expect(screen.getByRole('region', { name: 'Not a package' })).toBeTruthy();
  expect(params()).toEqual({ view: 'board', other: '1' });
  expect(window.history.length).toBe(start);
});

test('Board: with no other in the URL, Not a package is collapsed', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(screen.getByRole('button', { name: 'Show Not a package (1)' }).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('region', { name: 'Not a package' })).toBeNull();
});
