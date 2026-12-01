import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Alarms from '../src/views/Alarms.jsx';

const TOKEN = 'c'.repeat(64);

// Responses in the shapes src/ui/model.js returns.
const alarms = {
  newest: 'C3',
  open: [
    { code: 'unlaunchable', issue: 18, firstSeen: 'C1', lastSeen: 'C3', detail: 'SCOPE.json block is not valid JSON' },
    { code: 'escalation-cap', issue: 13, firstSeen: 'C2', lastSeen: 'C3', detail: 'P1.3 has been re-dispatched 2 time(s)' },
    { code: 'latched', issue: null, firstSeen: 'C3', lastSeen: 'C3', detail: 'stop condition fired' },
    { code: 'brand-new-code', issue: null, firstSeen: 'C3', lastSeen: 'C3', detail: 'something new' },
  ],
  resolved: [
    { code: 'pulls-failed', issue: null, firstSeen: 'C1', lastSeen: 'C1', detail: 'gh pr list: HTTP 502' },
  ],
};
const cycles = {
  cycles: [
    { cycleId: 'C3', alarms: [{ code: 'unlaunchable', issue: 18 }, { code: 'escalation-cap', issue: 13 }, { code: 'latched' }, { code: 'brand-new-code' }] },
    { cycleId: 'C2', alarms: [{ code: 'unlaunchable', issue: 18 }, { code: 'escalation-cap', issue: 13 }] },
    { cycleId: 'C1', alarms: [{ code: 'unlaunchable', issue: 18 }, { code: 'pulls-failed' }] },
  ],
};
const latchedSessions = {
  streak: 3,
  latched: { at: '2026-11-28T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' },
  sessions: [{ issue: 16, id: 'P1.6', status: 'parked', worker: 'b' }, { issue: 12, id: 'P1.2', status: 'running' }],
  dispatches: {},
};
const packages = { packages: [{ id: 'P1.3', issue: 13 }, { id: 'P1.8', issue: 18 }] };

let responses;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  responses = { alarms, cycles, sessions: latchedSessions };
  vi.stubGlobal('fetch', vi.fn(async (path) => {
    const m = /^\/api\/fleets\/fleet\/(alarms|cycles|sessions)$/.exec(path);
    if (m && responses[m[1]] instanceof Error) return new Response(JSON.stringify({ error: responses[m[1]].message }), { status: 500 });
    if (m) return new Response(JSON.stringify(responses[m[1]]), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const view = () => render(<Alarms fleet={{ id: 'fleet' }} packages={packages} />);
const codes = () => within(screen.getByRole('table', { name: 'Alarms' })).queryAllByRole('row').slice(1).map(r => r.getAttribute('data-code'));

test('the latch, with its reason, and the streak', async () => {
  view();
  const latch = await screen.findByRole('region', { name: 'Latch' });
  expect(latch.textContent).toContain('Latched');
  expect(latch.textContent).toContain('3 consecutive cycles without movement');
  expect(latch.textContent).toContain('2026-11-28T08:00:00.000Z');
  expect(latch.textContent).toContain('Streak: 3');
});

test('an unlatched fleet says so', async () => {
  responses.sessions = { ...latchedSessions, streak: 1, latched: null };
  view();
  const latch = await screen.findByRole('region', { name: 'Latch' });
  expect(latch.textContent).toContain('Not latched');
  expect(latch.textContent).toContain('Streak: 1');
});

test('open and resolved tabs list the alarms of each', async () => {
  view();
  await screen.findByRole('table', { name: 'Alarms' });
  expect(codes()).toEqual(['unlaunchable', 'escalation-cap', 'latched', 'brand-new-code']);
  expect(screen.getByRole('tab', { name: 'Open (4)' })).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Resolved (1)' }));
  expect(codes()).toEqual(['pulls-failed']);
});

test('rows name the package and the cycles open', async () => {
  view();
  await screen.findByRole('table', { name: 'Alarms' });
  const row = code => within(screen.getByRole('table', { name: 'Alarms' })).getAllByRole('row').find(r => r.getAttribute('data-code') === code);
  expect(row('unlaunchable').textContent).toContain('P1.8 (#18)');
  expect(row('unlaunchable').textContent).toContain('3');
  expect(row('latched').textContent).toContain('fleet');
});

test('the kind filter', async () => {
  view();
  await screen.findByRole('table', { name: 'Alarms' });
  const filter = screen.getByLabelText('Kind');
  fireEvent.change(filter, { target: { value: 'halt' } });
  expect(codes()).toEqual(['latched']);
  fireEvent.change(filter, { target: { value: 'decision' } });
  expect(codes()).toEqual(['escalation-cap']);
  expect(screen.getByRole('region', { name: 'Parked' }).textContent).toContain('P1.6 (#16)');
  fireEvent.change(filter, { target: { value: 'fix' } });
  expect(codes()).toEqual(['unlaunchable', 'brand-new-code']);
  expect(screen.queryByRole('region', { name: 'Parked' })).toBeNull();
});

test('the detail panel: meaning, what to do, detail and cycles open', async () => {
  view();
  await screen.findByRole('table', { name: 'Alarms' });
  fireEvent.click(screen.getByRole('button', { name: 'escalation-cap #13' }));
  const panel = screen.getByRole('region', { name: 'Alarm detail' });
  expect(panel.textContent).toContain('needs a decision');
  expect(panel.textContent).toContain('failed maxEscalations times');
  expect(panel.textContent).toContain('Read its log under <stateDir>/logs/');
  expect(panel.textContent).toContain('P1.3 has been re-dispatched 2 time(s)');
  expect(panel.textContent).toContain('C2');
  expect(panel.textContent).toContain('2 cycles');
});

test('a code with no table entry says so, not a guessed meaning', async () => {
  view();
  await screen.findByRole('table', { name: 'Alarms' });
  fireEvent.click(screen.getByRole('button', { name: 'brand-new-code' }));
  const panel = screen.getByRole('region', { name: 'Alarm detail' });
  expect(panel.textContent).toContain('No entry for brand-new-code');
  expect(panel.textContent).toContain('something new');
});

test('a failed read shows its error', async () => {
  responses.alarms = new Error('cycle record x is not JSON');
  view();
  expect((await screen.findByRole('alert')).textContent).toContain('cycle record x is not JSON');
});
