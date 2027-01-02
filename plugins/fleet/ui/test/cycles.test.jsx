import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Cycles, { LINE_OPACITY } from '../src/views/Cycles.jsx';
import { makeTheme } from '../src/theme.js';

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

test('the view is the heading and the five cards: no list, no filter, no record detail', async () => {
  const chart = await view();
  expect(screen.getByRole('heading', { name: 'Cycles', level: 2 })).toBeTruthy();
  expect(within(chart).getAllByRole('figure').map(f => f.getAttribute('aria-label'))).toEqual(SERIES_NAMES);
  expect(screen.queryByRole('list', { name: 'Cycle records' })).toBeNull();
  expect(screen.queryByLabelText('Outcome')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryAllByRole('button')).toEqual([]);
  for (const c of cycles) expect(screen.queryByRole('region', { name: `Cycle ${c.cycleId}` })).toBeNull();
  expect(screen.queryByText(/streak/)).toBeNull();
});

const SERIES_NAMES = ['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued'];
const card = (chart, name) => within(chart).getByRole('figure', { name });
const countOf = c => within(c).getByTestId('count').textContent;
const changeOf = c => within(c).getByTestId('change').textContent;
// A line's points as numbers: [[x, y], ...], in viewBox units.
const linePoints = l => l.getAttribute('points').split(' ').map(p => p.split(',').map(Number));

test('each card shows its label, its newest count and the change over the last cycles', async () => {
  const chart = await view();
  // Oldest first: Merged 1 - 1 1, Awaiting 1 - 1 1, Active 1 - 2 3, Blocked 3 - 0 0, Queued 4 - 3 2.
  const want = {
    Merged: ['1', '→ 0 over the last 3 cycles'],
    'Awaiting review': ['1', '→ 0 over the last 3 cycles'],
    Active: ['3', '↑ +2 over the last 3 cycles'],
    Blocked: ['0', '↓ -3 over the last 3 cycles'],
    Queued: ['2', '↓ -2 over the last 3 cycles'],
  };
  for (const name of SERIES_NAMES) {
    const c = card(chart, name);
    expect(within(c).getByTestId('label').textContent).toBe(name);
    expect([countOf(c), changeOf(c)]).toEqual(want[name]);
  }
});

test('a series no record has a count for shows a dash, never 0, and no change', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ cycles: [record({ counts: {} }), record({ cycleId: 'Y', counts: {} })] }), { status: 200 }));
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  const chart = await screen.findByRole('region', { name: 'Counts per cycle' });
  for (const name of SERIES_NAMES) {
    const c = card(chart, name);
    expect(countOf(c)).toBe('–');
    expect(within(c).queryByTestId('change')).toBeNull();
    expect(within(c).queryAllByTestId('line')).toEqual([]);
    expect(c.textContent).not.toMatch(/0/);
  }
});

test('a record without the count splits the line and is never drawn as 0', async () => {
  const chart = await view();
  // Active oldest first: 1, no count, 2, 3 -> a lone point, then a line of two.
  const lines = within(card(chart, 'Active')).getAllByTestId('line');
  expect(lines).toHaveLength(2);
  const [lone, run] = lines.map(linePoints);
  expect(lone[0]).toEqual(lone[1]); // a lone value is a dot
  expect(run).toHaveLength(2);
  // Own scale, max 3 at the top (y 0), over every record: x 0, 100/3, 200/3, 100.
  expect(run[1][1]).toBe(0);
  expect(run[0][1]).toBeGreaterThan(0);
  expect(run[0][0]).toBeCloseTo(200 / 3, 5);
  expect(run[1][0]).toBe(100);
  expect(lone[0][0]).toBe(0);
  // Queued tops out at its own 4, oldest; no point of the gap's x in any line.
  const queued = within(card(chart, 'Queued')).getAllByTestId('line').flatMap(linePoints);
  expect(queued.map(p => p[1])).toContain(0);
  expect(queued.map(p => p[0])).not.toContain(100 / 3);
  // Blocked: the gap is not drawn at the baseline (y 100) either.
  const blocked = within(card(chart, 'Blocked')).getAllByTestId('line').flatMap(linePoints);
  expect(blocked.map(p => p[0])).not.toContain(100 / 3);
});

test('each card has one point per record, oldest first, and a no-count record says so', async () => {
  const chart = await view();
  const names = f => within(f).getAllByTestId('point').map(p => p.querySelector('title').textContent);
  expect(names(card(chart, 'Blocked'))).toEqual(['20261125T080000Z-0002: 3', '20261126T080000Z-0003: no count', '20261127T080000Z-0004: 0', '20261128T080000Z-0005: 0']);
  expect(names(card(chart, 'Active'))).toEqual(['20261125T080000Z-0002: 1', '20261126T080000Z-0003: no count', '20261127T080000Z-0004: 2', '20261128T080000Z-0005: 3']);
});

test('a card draws only the line: no axis text, no dates, no point markers', async () => {
  const chart = await view();
  for (const f of within(chart).getAllByRole('figure')) {
    const svg = f.querySelector('svg');
    expect(svg.getAttribute('preserveAspectRatio')).toBe('none');
    expect(svg.querySelectorAll('text, circle, [data-testid="baseline"], [data-testid="y-max"]')).toHaveLength(0);
    expect(f.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    for (const l of within(f).queryAllByTestId('line')) {
      expect(l.getAttribute('stroke-width')).toBe('2');
      expect(l.getAttribute('vector-effect')).toBe('non-scaling-stroke');
    }
  }
});

test('the readout is empty until the card is hovered or focused', async () => {
  const chart = await view();
  expect(within(card(chart, 'Active')).queryByTestId('readout')).toBeNull();
  expect(within(card(chart, 'Active')).queryByTestId('marker')).toBeNull();
});

// jsdom has no layout: give the card a box 216 px wide, so the line spans x 8..208.
function boxed(c) {
  c.getBoundingClientRect = () => ({ left: 0, top: 0, right: 216, bottom: 120, width: 216, height: 120, x: 0, y: 0 });
}

test('hovering a card marks the nearest record and shows its count, cycle and time', async () => {
  const chart = await view();
  const c = card(chart, 'Active');
  boxed(c);
  fireEvent.mouseMove(c, { clientX: 208, clientY: 60 });
  expect(within(c).getByTestId('readout').textContent).toBe('3 · 20261128T080000Z-0005 · 2026-11-28 08:00 UTC');
  expect(within(c).getByTestId('marker')).toBeTruthy();
  fireEvent.mouseMove(c, { clientX: 8, clientY: 60 });
  expect(within(c).getByTestId('readout').textContent).toBe('1 · 20261125T080000Z-0002 · 2026-11-25 08:00 UTC');
  // Nearest: x 8 + 200/3 = 74.7 is the gap record; 70 is nearest to it.
  fireEvent.mouseMove(c, { clientX: 70, clientY: 60 });
  expect(within(c).getByTestId('readout').textContent).toBe('no count · 20261126T080000Z-0003 · 2026-11-26 08:00 UTC');
  expect(within(c).queryByTestId('marker')).toBeNull(); // nothing to mark at a gap
  fireEvent.mouseLeave(c);
  expect(within(c).queryByTestId('readout')).toBeNull();
});

test('keyboard focus shows the newest record, the arrow keys step, blur clears', async () => {
  const chart = await view();
  const c = card(chart, 'Active');
  expect(c.getAttribute('tabindex')).toBe('0');
  fireEvent.focus(c);
  expect(within(c).getByTestId('readout').textContent).toBe('3 · 20261128T080000Z-0005 · 2026-11-28 08:00 UTC');
  fireEvent.keyDown(c, { key: 'ArrowLeft' });
  expect(within(c).getByTestId('readout').textContent).toBe('2 · 20261127T080000Z-0004 · 2026-11-27 08:00 UTC');
  fireEvent.keyDown(c, { key: 'ArrowLeft' });
  expect(within(c).getByTestId('readout').textContent).toBe('no count · 20261126T080000Z-0003 · 2026-11-26 08:00 UTC');
  fireEvent.keyDown(c, { key: 'Home' });
  expect(within(c).getByTestId('readout').textContent).toMatch(/^1 · 20261125/);
  fireEvent.keyDown(c, { key: 'ArrowLeft' }); // at the oldest: stays
  expect(within(c).getByTestId('readout').textContent).toMatch(/^1 · 20261125/);
  fireEvent.keyDown(c, { key: 'End' });
  expect(within(c).getByTestId('readout').textContent).toMatch(/^3 · 20261128/);
  fireEvent.blur(c);
  expect(within(c).queryByTestId('readout')).toBeNull();
});

// n records, newest first: Queued is i, so oldest 0 and newest n-1; merged is constant.
const many = n => Array.from({ length: n }, (_, k) => {
  const i = n - 1 - k;
  return record({ cycleId: `c${String(i).padStart(3, '0')}`, at: new Date(Date.UTC(2026, 10, 1) + i * 3600_000).toISOString(), counts: { queued: i, merged: 5, active: 0, awaitingReview: 0, blocked: 0 } });
});
async function viewOf(list) {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ cycles: list }), { status: 200 }));
  render(<Cycles fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
  return screen.findByRole('region', { name: 'Counts per cycle' });
}

test('one record: its counts, no change, no line to compare', async () => {
  const chart = await viewOf(many(1));
  const c = card(chart, 'Merged');
  expect(countOf(c)).toBe('5');
  expect(within(c).queryByTestId('change')).toBeNull();
  expect(within(c).getAllByTestId('point')).toHaveLength(1);
  fireEvent.focus(c);
  expect(within(c).getByTestId('readout').textContent).toMatch(/^5 · c000 · /);
});

test('two records: the change is over the last 1 cycle', async () => {
  const chart = await viewOf(many(2));
  const c = card(chart, 'Queued');
  expect(countOf(c)).toBe('1');
  expect(changeOf(c)).toBe('↑ +1 over the last 1 cycle');
  expect(within(c).getAllByTestId('line')).toHaveLength(1);
  expect(changeOf(card(chart, 'Merged'))).toBe('→ 0 over the last 1 cycle');
});

test('a fleet with 100 records: 100 points, the change over the last 10, hover finds the nearest', async () => {
  const chart = await viewOf(many(100));
  const c = card(chart, 'Queued');
  expect(within(c).getAllByTestId('point')).toHaveLength(100);
  expect(countOf(c)).toBe('99');
  expect(changeOf(c)).toBe('↑ +10 over the last 10 cycles');
  expect(linePoints(within(c).getByTestId('line'))).toHaveLength(100);
  boxed(c);
  fireEvent.mouseMove(c, { clientX: 68, clientY: 60 }); // 8 + 0.3 * 200: record 30 of 0..99 is at 0.303
  expect(within(c).getByTestId('readout').textContent).toMatch(/^30 · c030 · /);
  fireEvent.focus(c);
  fireEvent.keyDown(c, { key: 'Home' });
  expect(within(c).getByTestId('readout').textContent).toMatch(/^0 · c000 · /);
});

// WCAG contrast of the card's text over its line, worst case: the line's color
// at its opacity over the card's paper, in both modes.
const channels = c => {
  const m = /^#([0-9a-f]{6})$/i.exec(c.length === 4 ? `#${[...c.slice(1)].map(h => h + h).join('')}` : c);
  if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  const r = /^rgba?\(([^)]+)\)$/.exec(c);
  if (!r) throw new Error(`unreadable color ${c}`);
  const [R, G, B, A = 1] = r[1].split(',').map(Number);
  return [R, G, B, A];
};
const over = ([r, g, b, a], bg) => [r, g, b].map((v, i) => v * a + bg[i] * (1 - a));
const lum = rgb => {
  const [R, G, B] = rgb.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
};
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test.each(['light', 'dark'])('text over the line has contrast of at least 4.5:1 in %s mode', mode => {
  const { palette } = makeTheme(mode);
  const paper = channels(palette.background.paper).slice(0, 3);
  const bg = over([...channels(palette.primary.main).slice(0, 3), LINE_OPACITY], paper);
  for (const fg of [palette.text.primary, palette.text.secondary]) {
    const [r, g, b, a] = channels(fg);
    expect(ratio(over([r, g, b, a], bg), bg)).toBeGreaterThanOrEqual(4.5);
  }
});

test('the line is drawn at reduced opacity in the theme\'s primary color', async () => {
  const chart = await view();
  const l = within(card(chart, 'Active')).getAllByTestId('line')[1];
  expect(Number(l.getAttribute('stroke-opacity'))).toBe(LINE_OPACITY);
  expect(LINE_OPACITY).toBeLessThan(1);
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
