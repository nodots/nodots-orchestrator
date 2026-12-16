import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Board from '../src/views/Board.jsx';
import Cycles from '../src/views/Cycles.jsx';

// B0.9: the selections inside a view live in the URL fragment with B0.8's
// module (src/urlState.js): the Cycles outcome filter (outcome) and selected
// record (cycle), and the Board's Not a package toggle (other=1). In All
// fleets, Cycles neither reads nor writes cycle or outcome.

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
const rows = list => within(list).getAllByRole('button').map(b => b.getAttribute('aria-label'));
const selectedRow = list => within(list).getAllByRole('button').filter(b => b.classList.contains('Mui-selected')).map(b => b.getAttribute('aria-label'));

async function oneFleet() {
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  return screen.findByRole('list', { name: 'Cycle records' });
}

test('Cycles: outcome and cycle in the URL open that filter and that record', async () => {
  setHash('#view=cycles&outcome=alarm&cycle=20261126T080000Z-0003');
  const list = await oneFleet();
  expect(screen.getByLabelText('Outcome').value).toBe('alarm');
  expect(rows(list)).toEqual(['20261128T080000Z-0005', '20261126T080000Z-0003']);
  expect(selectedRow(list)).toEqual(['20261126T080000Z-0003']);
  expect(screen.getByRole('region', { name: 'Cycle 20261126T080000Z-0003' })).toBeTruthy();
});

test('Cycles: a cycle not in the records and an unknown outcome fall back to the newest record and all, with no error', async () => {
  setHash('#view=cycles&outcome=nonsense&cycle=20200101T000000Z-9999');
  const errors = vi.spyOn(console, 'error');
  const warnings = vi.spyOn(console, 'warn');
  const list = await oneFleet();
  expect(screen.getByLabelText('Outcome').value).toBe('all');
  expect(rows(list)).toEqual(cycles.map(c => c.cycleId));
  expect(selectedRow(list)).toEqual(['20261128T080000Z-0005']);
  expect(screen.getByRole('region', { name: 'Cycle 20261128T080000Z-0005' })).toBeTruthy();
  expect(errors).not.toHaveBeenCalled();
  expect(warnings).not.toHaveBeenCalled();
  errors.mockRestore();
  warnings.mockRestore();
});

test('Cycles: picking an outcome and a record writes outcome and cycle in place; all removes outcome', async () => {
  setHash('#view=cycles&fleet=fleet');
  const start = window.history.length;
  const list = await oneFleet();
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'alarm' } });
  expect(params()).toEqual({ view: 'cycles', fleet: 'fleet', outcome: 'alarm' });
  fireEvent.click(within(list).getByRole('button', { name: '20261126T080000Z-0003' }));
  expect(params()).toEqual({ view: 'cycles', fleet: 'fleet', outcome: 'alarm', cycle: '20261126T080000Z-0003' });
  expect(selectedRow(list)).toEqual(['20261126T080000Z-0003']);
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'all' } });
  expect(params()).toEqual({ view: 'cycles', fleet: 'fleet', cycle: '20261126T080000Z-0003' });
  // replaceState: no new history entries.
  expect(window.history.length).toBe(start);
});

test('Cycles in All fleets: changing a filter or a record writes no cycle or outcome, and the URL\'s are not read', async () => {
  setHash('#view=cycles&fleet=*&outcome=movement&cycle=20261126T080000Z-0003');
  const all = ['one', 'two'].map(id => ({ fleet: { id, peer: false, repo: 'acme/host', epic: 1 }, status: 'ok', data: { packages: [] } }));
  render(<Cycles all={all} />);
  const lists = await screen.findAllByRole('list', { name: 'Cycle records' });
  expect(lists).toHaveLength(2);
  // Not read: each fleet shows all records, the newest selected.
  for (const list of lists) {
    expect(rows(list)).toEqual(cycles.map(c => c.cycleId));
    expect(selectedRow(list)).toEqual(['20261128T080000Z-0005']);
  }
  const group = screen.getByRole('region', { name: 'fleet one' });
  fireEvent.change(within(group).getByLabelText('Outcome'), { target: { value: 'alarm' } });
  fireEvent.click(within(group).getByRole('button', { name: '20261126T080000Z-0003' }));
  // Written nowhere: the hash is as it was.
  expect(params()).toEqual({ view: 'cycles', fleet: '*', outcome: 'movement', cycle: '20261126T080000Z-0003' });
  // The selection still works in the group, and only there.
  expect(within(group).getByLabelText('Outcome').value).toBe('alarm');
  expect(selectedRow(lists[0])).toEqual(['20261126T080000Z-0003']);
  expect(selectedRow(lists[1])).toEqual(['20261128T080000Z-0005']);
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
