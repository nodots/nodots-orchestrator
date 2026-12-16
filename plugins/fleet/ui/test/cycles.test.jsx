import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
    // Present and empty: no section.
    sync: { status: 0, changes: [], failedWrites: 0 },
    assignHeld: [],
  }),
  record({
    cycleId: '20261127T080000Z-0004', at: '2026-11-27T08:00:00.000Z', outcome: 'exhaustion', streak: 2, dryRun: true,
    counts: { open: 7, queued: 3, active: 2, awaitingReview: 1, blocked: 0, merged: 1, live: 2, wipCap: 3, wipFree: 1 },
    launched: [{ id: 'P1.4', issue: 14, worker: 'b', mode: 'fresh', tier: 'default', attempt: 1, branch: 'feat/p1-4' }],
    reaped: [{ id: 'P1.2', issue: 12, attempt: 1, outcome: 'pr', detail: 'PR acme/api#102 opened' }],
    escalations: [{ package: 'P1.3', n: 2, from: 'default', to: 'strongest', reason: 'review-failed' }],
    verify: [{ target: 'acme/web', pr: 201, action: 'posted', detail: 'run 81' }],
    review: [{ target: 'acme/web', pr: 201, action: 'requested' }],
    merge: [
      { target: 'acme/api', pr: 101, action: 'would-merge' },
      { target: 'acme/web', pr: 202, action: 'refused', detail: 'draft' },
    ],
    ready: [{ target: 'acme/web', pr: 201, ready: true, state: 'ready', change: 'none' }, { target: 'acme/web', pr: 203, ready: false, state: 'draft', change: 'none' }],
    parked: [{ id: 'P1.6', issue: 16, detail: 'BLOCKER.md: needs a decision' }],
    held: [{ id: 'P1.9', number: 19, why: 'label-foreign-actor' }],
    promoted: [{ id: 'P1.7', number: 17 }],
    assigned: [{ number: 17, worker: 'c' }],
    assignHeld: [{ number: 18, action: 'hold', worker: 'a', why: 'worker a is at its cap' }],
    sync: { status: 0, changes: [{ number: 17, from: null, to: 'cell:queued' }], failedWrites: 0 },
    lab: [{ note: 'a section this view has no title for' }],
    note: 'a scalar field this view has no title for',
  }),
  record({
    cycleId: '20261126T080000Z-0003', at: '2026-11-26T08:00:00.000Z', outcome: 'alarm', streak: 1, counts: {},
    alarms: [{ code: 'locked', detail: 'another cycle holds the lock' }],
    // No entry is ready: no section.
    ready: [{ target: 'acme/web', pr: 203, ready: false, state: 'draft', change: 'none' }],
  }),
  record({
    cycleId: '20261125T080000Z-0002', at: '2026-11-25T08:00:00.000Z', outcome: 'movement', streak: 0,
    movement: [{ package: 'P1.1', issue: 11, artifact: { type: 'merged', ref: 'acme/api#101' } }],
  }),
];

const sections = detail => within(detail).queryAllByRole('region').map(r => r.getAttribute('aria-label'));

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
  return screen.findByRole('list', { name: 'Cycle records' });
}

const rows = list => within(list).getAllByRole('button').map(b => b.getAttribute('aria-label'));

test('the list shows every record newest first, with outcome and streak', async () => {
  const list = await view();
  expect(rows(list)).toEqual(cycles.map(c => c.cycleId));
  const first = within(list).getByRole('button', { name: '20261128T080000Z-0005' });
  expect(first.textContent).toContain('alarm');
  expect(first.textContent).toContain('streak 3');
  expect(within(list).getByRole('button', { name: '20261125T080000Z-0002' }).textContent).toContain('movement');
});

test('the chart has one point per cycle record in each of five series, each on its own scale', async () => {
  await view();
  const chart = screen.getByRole('region', { name: 'Counts per cycle' });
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
  // The chart does not follow the filter.
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'movement' } });
  for (const f of within(chart).getAllByRole('figure')) expect(within(f).getAllByTestId('point')).toHaveLength(cycles.length);
});

test('every chart SVG is drawn at the full width of its figure and keeps its viewBox', async () => {
  await view();
  const chart = screen.getByRole('region', { name: 'Counts per cycle' });
  const svgs = within(chart).getAllByRole('figure').map(f => f.querySelector('svg'));
  expect(svgs).toHaveLength(5);
  for (const svg of svgs) {
    expect(svg.getAttribute('width')).toBe('100%');
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+ \d+$/);
  }
});

test('the newest record is selected; its detail shows counts and only its non-empty sections', async () => {
  await view();
  const detail = screen.getByRole('region', { name: 'Cycle 20261128T080000Z-0005' });
  expect(sections(detail)).toEqual(['Counts', 'Alarms', 'Latched']);
  const counts = within(detail).getByRole('region', { name: 'Counts' });
  expect(counts.textContent).toBe('Countsopen 7 · queued 2 · active 3 · awaiting-review 1 · blocked 0 · merged 1 · live sessions 3 · WIP free 0/3');
  expect(within(detail).getByRole('region', { name: 'Alarms' }).textContent).toContain('latched: stop condition fired after 3 cycles without movement');
  expect(within(detail).getByRole('region', { name: 'Latched' }).textContent).toContain('3 consecutive cycles without movement');
});

test('a record carrying every section shows each one, and one with no title is shown by its key', async () => {
  const list = await view();
  fireEvent.click(within(list).getByRole('button', { name: '20261127T080000Z-0004' }));
  const detail = screen.getByRole('region', { name: 'Cycle 20261127T080000Z-0004' });
  expect(detail.textContent).toContain('dry run');
  expect(sections(detail)).toEqual([
    'Counts', 'Launched', 'Reaped', 'Escalations', 'Verify', 'Review', 'Merged', 'Not merged',
    'Ready for review', 'Parked (coordinator decision needed)', 'Held', 'Promoted to cell:queued', 'Assigned', 'Not assigned',
    'Labels derived', 'lab', 'note',
  ]);
  const text = name => within(detail).getByRole('region', { name }).textContent;
  expect(text('Launched')).toContain('P1.4 (#14) → worker:b fresh tier=default attempt=1 on feat/p1-4');
  expect(text('Reaped')).toContain('P1.2 (#12) attempt 1: pr — PR acme/api#102 opened');
  expect(text('Escalations')).toContain('P1.3 n=2 default->strongest reason=review-failed');
  expect(text('Merged')).toContain('acme/api#101: would-merge');
  expect(text('Not merged')).toContain('acme/web#202: refused — draft');
  expect(text('Ready for review')).toContain('acme/web#201');
  expect(text('Ready for review')).not.toContain('#203');
  expect(text('Held')).toContain('P1.9 (#19): label-foreign-actor');
  expect(text('Assigned')).toContain('#17→worker:c');
  expect(text('Labels derived')).toContain('#17 none→cell:queued');
  expect(text('Not assigned')).toContain('#18 worker:a: hold — worker a is at its cap');
  expect(text('lab')).toContain('a section this view has no title for');
  expect(text('note')).toContain('a scalar field this view has no title for');
});

test('a record with no counts says so', async () => {
  const list = await view();
  fireEvent.click(within(list).getByRole('button', { name: '20261126T080000Z-0003' }));
  const detail = screen.getByRole('region', { name: 'Cycle 20261126T080000Z-0003' });
  expect(within(detail).getByRole('region', { name: 'Counts' }).textContent).toContain('no counts in this record');
  expect(sections(detail)).toEqual(['Counts', 'Alarms']);
});

test('the outcome filter narrows the list and the detail follows it', async () => {
  const list = await view();
  const filter = screen.getByLabelText('Outcome');
  expect([...filter.querySelectorAll('option')].map(o => o.value)).toEqual(['all', 'alarm', 'exhaustion', 'movement']);
  fireEvent.change(filter, { target: { value: 'alarm' } });
  expect(rows(list)).toEqual(['20261128T080000Z-0005', '20261126T080000Z-0003']);
  fireEvent.change(filter, { target: { value: 'movement' } });
  expect(rows(list)).toEqual(['20261125T080000Z-0002']);
  const detail = screen.getByRole('region', { name: 'Cycle 20261125T080000Z-0002' });
  expect(sections(detail)).toEqual(['Movement', 'Counts']);
  expect(within(detail).getByRole('region', { name: 'Movement' }).textContent).toContain('P1.1 (#11): merged acme/api#101');
});

test('a cycles read that fails is shown', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'cycle record x is not JSON' }), { status: 500 }));
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  expect(await screen.findByText('GET /api/fleets/fleet/cycles: 500 cycle record x is not JSON')).toBeTruthy();
});

test('a fleet with no cycle records says so', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ cycles: [] }), { status: 200 }));
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  expect(await screen.findByText('no cycle records yet')).toBeTruthy();
});
