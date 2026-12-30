import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Running from '../src/components/now/Running.jsx';
import twoFleets from './fixtures/now/two-fleets.json';

// The Running block of the Now view (A0.4): one line per live session across
// fleets, then one line per fleet. Its data is passed in; it makes no request.

afterEach(cleanup);

const NOW = Date.parse('2026-12-30T12:00:00.000Z');
const MIN = 60 * 1000;
const ago = minutes => new Date(NOW - minutes * MIN).toISOString();

const fleet = (id, over = {}) => ({ id, peer: false, repo: 'acme/host', epic: 1, color: 'teal', targets: ['acme/web'], workers: { a: 'local', b: 'local' }, ...over });
const row = (id, issue, over = {}) => ({
  id, issue, title: `${id} the title of ${id}`, url: `https://tracker.example/issues/${issue}`, state: 'OPEN', status: 'cell:active', worker: 'a',
  merged: false, pr: null, lastActivity: null, alarms: [], package: true, launchable: false, ...over,
});
const session = (id, issue, over = {}) => ({ id, issue, branch: `feat/${id}`, worker: 'a', attempt: 1, status: 'running', pid: 1, startedAt: ago(30), alive: true, ...over });
const packagesOf = rows => ({ fleet: 'web', packages: rows });
const sessionsOf = list => ({ latched: null, dispatches: {}, sessions: list });
const config = (over = {}) => ({ file: '/fixture/web.json', raw: {}, loaded: { wipCap: 3, sessionTimeoutMinutes: 120, targets: [], ...over } });
const cycle = (over = {}) => ({ cycleId: '20261230T115500Z-ab12', at: ago(5), dryRun: false, outcome: 'movement', latched: null, ...over });

// One fleet, "web", from its rows, sessions, config and newest cycle record.
function one({ f = fleet('web'), rows = [], sessions = [], cfg = config(), last = cycle(), ...props } = {}) {
  return render(
    <Running
      fleets={[f]}
      packages={{ [f.id]: packagesOf(rows) }}
      sessions={{ [f.id]: sessions === null ? null : Array.isArray(sessions) ? sessionsOf(sessions) : sessions }}
      configs={{ [f.id]: cfg }}
      lastCycles={{ [f.id]: last }}
      now={NOW}
      {...props}
    />,
  );
}

const sessionLines = () => within(screen.getByRole('list', { name: 'running workers' })).getAllByRole('listitem');
const fleetLine = id => within(screen.getByRole('list', { name: 'fleets' })).getAllByRole('listitem').find(li => li.getAttribute('data-fleet') === id);

test('one line per live session: the dot and the fleet, the package, the worker, the attempt, the time against the timeout, the last activity', () => {
  one({
    rows: [row('A1', 81, { lastActivity: { kind: 'pr', text: 'PR opened', at: ago(3) } })],
    sessions: [session('A1', 81, { worker: 'b', attempt: 2, startedAt: ago(42) })],
  });
  const [line] = sessionLines();
  expect(line.querySelector('[data-fleet-dot]').getAttribute('data-fleet-dot')).toBe('teal');
  expect(line.textContent).toContain('web');
  expect(line.textContent).toContain('A1 the title of A1');
  expect(line.textContent).toContain('worker b');
  expect(line.textContent).toContain('attempt 2');
  expect(line.textContent).toContain('42 min of 2 h');
  expect(line.textContent).toContain('PR opened');
  expect(within(line).getByText('3 min ago').tagName).toBe('TIME');
});

test('a session past 80% of its timeout is marked; one at 80% or under is not', () => {
  one({
    rows: [row('A1', 81), row('A2', 82), row('A3', 83)],
    sessions: [
      session('A1', 81, { startedAt: ago(97) }),    // past 80% of 120 min
      session('A2', 82, { startedAt: ago(96) }),    // at 80%
      session('A3', 83, { startedAt: ago(121) }),   // past the timeout
    ],
  });
  const marks = Object.fromEntries(sessionLines().map(li => [li.getAttribute('data-package'), li.getAttribute('data-timeout')]));
  expect(marks).toEqual({ A1: 'near', A2: null, A3: 'over' });
  const byPackage = id => sessionLines().find(li => li.getAttribute('data-package') === id);
  expect(byPackage('A1').textContent).toContain('near its timeout');
  expect(byPackage('A2').textContent).not.toContain('timeout');
  expect(byPackage('A3').textContent).toContain('over its timeout');
});

test('a fleet with no live session says "no worker running", and has no session line', () => {
  one({ rows: [row('A1', 81, { status: 'cell:blocked' })], sessions: [session('A1', 81, { status: 'parked', alive: false, endedAt: ago(1) })] });
  expect(screen.queryByRole('list', { name: 'running workers' })).toBe(null);
  expect(fleetLine('web').textContent).toContain('no worker running');
});

test('a line opens the Workers view of its fleet', () => {
  const onOpenWorkers = vi.fn();
  one({ rows: [row('A1', 81)], sessions: [session('A1', 81)], onOpenWorkers });
  fireEvent.click(within(sessionLines()[0]).getByRole('button'));
  expect(onOpenWorkers).toHaveBeenCalledTimes(1);
  expect(onOpenWorkers).toHaveBeenCalledWith('web');
});

test('without onOpenWorkers a line is text, with no button', () => {
  one({ rows: [row('A1', 81)], sessions: [session('A1', 81)] });
  expect(within(sessionLines()[0]).queryByRole('button')).toBe(null);
  expect(sessionLines()[0].getAttribute('aria-label')).toMatch(/^web: A1 the title of A1, worker a, attempt 1, 30 min of 2 h/);
});

test('each line has an accessible name', () => {
  one({
    rows: [row('A1', 81, { lastActivity: { kind: 'pr', text: 'PR opened', at: ago(3) } }), row('A2', 82, { status: 'cell:queued', launchable: true })],
    sessions: [session('A1', 81, { startedAt: ago(100) })],
    onOpenWorkers: () => {},
  });
  expect(screen.getByRole('button', { name: 'web: A1 the title of A1, worker a, attempt 1, 1 h 40 min of 2 h, near its timeout, last activity: PR opened, 3 min ago' })).toBeTruthy();
  expect(screen.getByRole('listitem', { name: 'web: 1 worker running, 1 launchable, 2 slots free, last cycle 5 min ago: movement' })).toBeTruthy();
});

test('under the session lines, one line per fleet: the time since its last cycle and its outcome', () => {
  one({ last: cycle({ at: ago(125), outcome: 'exhaustion' }) });
  const line = fleetLine('web');
  expect(line.textContent).toContain('last cycle 2 h ago: exhaustion');
  expect(within(line).getByText('2 h ago').getAttribute('datetime')).toBe(ago(125));
});

test('a fleet with a free worker slot and a launchable package says so', () => {
  one({
    rows: [row('A1', 81), row('A2', 82), row('A3', 83, { status: 'cell:queued', launchable: true }), row('A4', 84, { status: 'cell:queued', launchable: true })],
    sessions: [session('A1', 81), session('A2', 82, { worker: 'b' })],
  });
  expect(fleetLine('web').textContent).toContain('2 launchable, 1 slot free');
});

test('no free slot, or nothing launchable: nothing is said of slots', () => {
  one({
    rows: [row('A1', 81), row('A2', 82, { status: 'cell:queued', launchable: true })],
    sessions: [session('A1', 81)],
    cfg: config({ wipCap: 1 }),
  });
  expect(fleetLine('web').textContent).not.toMatch(/launchable|slot/);
  cleanup();
  one({ rows: [row('A1', 81)], sessions: [session('A1', 81)] });
  expect(fleetLine('web').textContent).not.toMatch(/launchable|slot/);
});

test('a null config leaves out the slots and the timeout', () => {
  one({
    rows: [row('A1', 81), row('A2', 82, { status: 'cell:queued', launchable: true })],
    sessions: [session('A1', 81, { startedAt: ago(500) })],
    cfg: null,
  });
  const [line] = sessionLines();
  expect(line.textContent).toContain('8 h 20 min');
  // The row's title has an " of " of its own.
  expect(line.textContent).not.toMatch(/8 h 20 min of|timeout/);
  expect(line.hasAttribute('data-timeout')).toBe(false);
  expect(fleetLine('web').textContent).not.toMatch(/launchable|slot/);
});

test('a null cycle record leaves out the last cycle', () => {
  one({ last: null });
  expect(fleetLine('web').textContent).toBe('webno worker running');
});

test("a peer fleet's line says its workers run on its own machine, and never \"no worker running\"", () => {
  one({ f: fleet('peer-acme-host-9', { peer: true, workers: {} }), rows: [row('B1', 91)], sessions: null, cfg: null, last: null });
  const line = fleetLine('peer-acme-host-9');
  expect(line.textContent).toContain('its workers run on its own machine');
  expect(line.textContent).not.toContain('no worker running');
});

test('a sessions read that failed is said, never "no worker running"', () => {
  one({ sessions: { error: 'GET /api/fleets/web/sessions: 502 state.json is not JSON' } });
  const line = fleetLine('web');
  expect(line.textContent).toContain('workers not read: GET /api/fleets/web/sessions: 502 state.json is not JSON');
  expect(line.textContent).not.toContain('no worker running');
});

test('sessions that are not known for a fleet of this machine are said not to be known', () => {
  one({ sessions: null });
  expect(fleetLine('web').textContent).toContain('workers not known');
  expect(fleetLine('web').textContent).not.toContain('no worker running');
});

test('a session whose start does not parse shows no time, and is not marked', () => {
  one({ rows: [row('A1', 81)], sessions: [session('A1', 81, { startedAt: 'not a time' })] });
  const [line] = sessionLines();
  expect(line.textContent).toContain('start time unknown');
  expect(line.hasAttribute('data-timeout')).toBe(false);
});

test('a session whose package has no row is named by its id', () => {
  one({ rows: [], sessions: [session('A9', 89)] });
  expect(sessionLines()[0].getAttribute('aria-label')).toMatch(/^web: A9, worker a/);
});

test('two fleets and a peer at 2026-12-30 12:00Z: the lines in the order of the fleets, oldest session first', () => {
  render(
    <Running
      fleets={twoFleets.fleets}
      packages={twoFleets.packages}
      sessions={twoFleets.sessions}
      configs={twoFleets.configs}
      lastCycles={twoFleets.lastCycles}
      now={Date.parse(twoFleets.now)}
      onOpenWorkers={() => {}}
    />,
  );
  expect(sessionLines().map(li => `${li.getAttribute('data-fleet')} ${li.getAttribute('data-package')} ${li.getAttribute('data-timeout')}`)).toEqual([
    'web A2 near',
    'web A1 null',
    'api B1 null',
  ]);
  const lines = within(screen.getByRole('list', { name: 'fleets' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
  expect(lines).toEqual([
    'web: 2 workers running, 1 launchable, 1 slot free, last cycle 4 min ago: movement',
    'api: 1 worker running, last cycle 1 h ago: alarm',
    'idle: no worker running, last cycle 3 h ago: exhaustion',
    'peer-acme-host-7: its workers run on its own machine',
  ]);
});
