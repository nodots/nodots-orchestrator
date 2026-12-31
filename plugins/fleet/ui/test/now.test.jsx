import { afterEach, beforeEach, expect, test, vi } from 'vitest';
// act is the library's, not React's: it marks the environment as one that
// supports act for the call, so a timed read logs no warning.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App, { REFRESH_MS } from '../src/App.jsx';
import latchedList from './fixtures/unblock-items-latched.json';

// A0.5: the Now view. One page across all fleets: the Status block, Needs you
// (the items of ui/src/attention.js), Running, and Since you last looked. The
// view makes its own reads, again every REFRESH_MS and after the wizard
// closes; a read that fails is shown, never `Nothing needs you`.
//
// The fleet here has a latch, a parked ask (the N3.4 BLOCKER.md of
// test/fixtures/unblock-items-latched.json), a red PR and a green PR.

const TOKEN = 'a'.repeat(64);
const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const WEB = { id: 'web', peer: false, repo: 'acme/host', epic: 1, color: 'teal', targets: ['acme/api'], workers: { a: 'local' } };
const PEER = { id: 'far', peer: true, repo: 'acme/far', epic: 7, color: 'slate' };
const DROP = { id: 'lab', peer: true, drop: true, repo: 'acme/lab', epic: 9, color: 'gold', host: 'lab.example', at: '2026-12-18T11:55:00.000Z', targets: ['acme/lab'], workers: { z: 'local' } };

const [LATCH, ASK] = latchedList.items;
const inboxItem = (item, fleet, over = {}) => ({ ...item, fleet, readOnly: false, raisedAt: item.since, ...over });

const row = (id, issue, over = {}) => ({
  id, issue, title: `${id} title`, url: `https://tracker.example/acme/host/issues/${issue}`, state: 'OPEN', status: 'cell:queued', worker: 'a',
  problems: [], pr: null, stamp: null, merged: false, session: false, lastActivity: null, alarms: [], package: true, deps: [], depsMerged: true, launchable: false, ...over,
});
const pr = (number, ci, over = {}) => ({
  repo: 'acme/api', number, head: String(number).repeat(20).slice(0, 40), state: 'OPEN', isDraft: false,
  url: `https://example.invalid/acme/api/pull/${number}`, base: 'main', ci, ready: true, ...over,
});
const RED = { state: 'FAILURE', pass: 2, fail: 1, pending: 0 };
const GREEN = { state: 'SUCCESS', pass: 3, fail: 0, pending: 0 };

// What the server answers, by path. A test changes it between reads. A value
// that is a number is that status with an error body.
let server;
function fourItems() {
  return {
    fleets: [WEB],
    closed: {},
    inbox: {
      items: [inboxItem(LATCH, 'web'), inboxItem(ASK, 'web')],
      fleets: [{ id: 'web', count: 2, lock: { held: false }, error: null }],
    },
    activity: { events: [], fleets: [{ id: 'web', count: 0, error: null }] },
    web: {
      packages: { fleet: 'web', fetchedAt: 'x', edges: [], lock: { held: false }, packages: [
        row('N3.4', 4, { status: 'cell:blocked', pr: pr(40, null), lastActivity: { kind: 'pr', text: 'PR #40 opened', at: '2026-12-17T08:30:00.000Z' } }),
        row('P2.3', 6, { status: 'cell:awaiting-review', pr: pr(60, GREEN), lastActivity: { kind: 'pr', text: 'PR #60 opened', at: '2026-12-18T10:00:00.000Z' } }),
        row('P2.2', 5, { status: 'cell:awaiting-review', pr: pr(50, RED), lastActivity: { kind: 'pr', text: 'PR #50 opened', at: '2026-12-18T09:00:00.000Z' } }),
      ] },
      sessions: { latched: LATCH.latch, dispatches: {}, sessions: [
        { id: 'N3.4', issue: 4, worker: 'a', attempt: 1, status: 'parked', outcome: 'parked', alive: false },
      ] },
      config: { file: '/fixture/web.json', raw: {}, loaded: { wipCap: 2, sessionTimeoutMinutes: 120, targets: [{ repo: 'acme/api', defaultBranch: 'main', autoMerge: false }] } },
      blockers: { blockers: [] },
      cycles: { cycles: [{ cycleId: '20261218T080000Z-0001', at: '2026-12-18T08:00:00.000Z', outcome: 'alarm' }] },
    },
  };
}
const quiet = id => ({
  packages: { fleet: id, fetchedAt: 'x', edges: [], lock: { held: false }, packages: [row('Q1', 1, { state: 'CLOSED', status: 'cell:merged', merged: true })] },
  sessions: { latched: null, dispatches: {}, sessions: [] },
  config: { file: `/fixture/${id}.json`, raw: {}, loaded: { wipCap: 2, sessionTimeoutMinutes: 120, targets: [{ repo: 'acme/api', defaultBranch: 'main', autoMerge: false }] } },
  blockers: { blockers: [] },
  cycles: { cycles: [] },
});

const json = (status, body) => new Response(JSON.stringify(body), { status });
const answer = v => (typeof v === 'number' ? json(v, { error: 'tracker down' }) : v === undefined ? json(404, { error: 'not found' }) : json(200, v));
function routes(url) {
  const path = url.split('?')[0];
  if (path === '/api/fleets') return json(200, { fleets: server.fleets });
  if (path === '/api/fleet-status') return json(200, { fleets: Object.fromEntries(server.fleets.map(f => [f.id, { closed: server.closed[f.id] === true, error: null }])) });
  if (path === '/api/inbox') return answer(server.inbox);
  if (path === '/api/activity') return answer(server.activity);
  const m = /^\/api\/fleets\/([^/]+)\/(packages|sessions|config|blockers|cycles|unblock)$/.exec(path);
  if (m) return answer(server[m[1]] && server[m[1]][m[2]]);
  return json(404, { error: 'not found' });
}

let fetchMock;
let visibility;
let errors;
const paths = () => fetchMock.mock.calls.map(c => c[0]);
const calls = path => paths().filter(p => p.split('?')[0] === path).length;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  server = fourItems();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async url => routes(url));
  vi.stubGlobal('fetch', fetchMock);
  errors = vi.spyOn(console, 'error');
});
afterEach(() => {
  // The page is taken down whatever the test logged, so no test meets another's.
  const logged = errors.mock.calls.map(c => c.map(String).join(' '));
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  expect(logged).toEqual([]);
});

const tick = () => act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
const open = (hash = '#view=now') => {
  window.history.replaceState(null, '', hash);
  return render(<App />);
};
const needs = () => screen.findByRole('region', { name: /^Needs you/ });
const items = region => within(within(region).getByRole('list', { name: 'needs you' })).getAllByRole('listitem').filter(li => li.hasAttribute('data-kind'));
const item = (region, kind) => items(region).find(li => li.getAttribute('data-kind') === kind);
const pickedFleet = () => screen.getByRole('combobox', { name: 'Fleet' }).nextElementSibling.value;

test('a latch, a parked ask, a red PR and a green PR are four items in that order, the recommended option first', async () => {
  open();
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  expect(items(region).map(li => li.getAttribute('data-kind'))).toEqual(['latched', 'decide', 'ci-red', 'merge']);
  expect(items(region).map(li => li.getAttribute('data-fleet'))).toEqual(['web', 'web', 'web', 'web']);

  // The ask: its package, its question, and its options, the recommended one first and marked.
  const ask = item(region, 'decide');
  expect(within(ask).getByText('How does N3.4 proceed?')).toBeTruthy();
  expect(within(ask).getByText(/N3\.4/, { selector: '[data-part="package"]' })).toBeTruthy();
  const options = within(within(ask).getByRole('group', { name: 'Options of N3.4-a' })).getAllByRole('button');
  expect(options).toHaveLength(4);
  expect(options[0].textContent).toMatch(/^\(b\) split N3\.4 now .* \(recommended\)$/);
  expect(options.slice(1).map(o => o.textContent.slice(0, 3))).toEqual(['(a)', '(c)', 'Kee']);
  expect(options.slice(1).some(o => /recommended/.test(o.textContent))).toBe(false);
  // Its age, from when it was raised.
  expect(within(ask).getByText('1 d ago')).toBeTruthy();

  // The two PRs link to the forge.
  expect(within(item(region, 'ci-red')).getByRole('link', { name: 'PR #50' }).getAttribute('href')).toBe('https://example.invalid/acme/api/pull/50');
  expect(within(item(region, 'ci-red')).getByText(/1 check failed/)).toBeTruthy();
  expect(within(item(region, 'merge')).getByRole('link', { name: 'PR #60' }).getAttribute('href')).toBe('https://example.invalid/acme/api/pull/60');
  expect(screen.queryByText('Nothing needs you')).toBeNull();
});

test('#view=now with no fleet is All fleets, with the Status block first, no summary tiles, and the count in the page title', async () => {
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  expect(pickedFleet()).toBe('*');
  expect(screen.queryByRole('group', { name: 'Packages' })).toBeNull();
  expect(document.title).toBe('(4) Nodots Agent Fleet');

  const status = screen.getByRole('region', { name: 'status of fleet web' });
  expect(within(status).getByText('Stopped: 3 consecutive cycles without movement')).toBeTruthy();
  const main = screen.getByRole('main');
  const order = ['Status', /^Needs you/, 'Running', 'Since you last looked'].map(name => within(main).getByRole('region', { name }));
  for (let i = 1; i < order.length; i += 1) {
    expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(within(order[2]).getByRole('list', { name: 'fleets' })).toBeTruthy();
  expect(within(order[3]).getByTestId('since-summary').textContent).toMatch(/^Nothing changed since /);
});

test('leaving Now gives the page its plain title back', async () => {
  open();
  await within(await needs()).findByRole('heading', { name: 'Needs you (4)' });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Cycles' }));
  await screen.findByRole('heading', { name: 'Cycles', level: 2 });
  expect(document.title).toBe('Nodots Agent Fleet');
});

test('A0.8: a URL with no view opens Now on All fleets, and reads the inbox; #view=board opens the Board and reads none', async () => {
  open('');
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
  await within(await needs()).findByRole('heading', { name: 'Needs you (4)' });
  expect(pickedFleet()).toBe('*');
  expect(calls('/api/inbox')).toBeGreaterThan(0);
  expect(document.title).toBe('(4) Nodots Agent Fleet');
  cleanup();
  const reads = calls('/api/inbox');
  open('#view=board');
  expect(await screen.findByRole('heading', { name: 'Board', level: 2 })).toBeTruthy();
  expect(pickedFleet()).toBe('web');
  expect(calls('/api/inbox')).toBe(reads);
  expect(document.title).toBe('Nodots Agent Fleet');
});

test('A0.8: an unknown view opens Now', async () => {
  open('#view=nope');
  expect(await screen.findByRole('heading', { name: 'Now', level: 2 })).toBeTruthy();
});

test('choosing an option opens the wizard at that item with that option; it stays open across a refresh; closing reads again and the item leaves', async () => {
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  fireEvent.click(within(item(region, 'decide')).getByRole('button', { name: /^\(c\) relaunch on a branch/ }));

  const wizard = await screen.findByRole('dialog', { name: 'Unblock fleet' });
  expect(within(wizard).getByRole('tab', { name: 'N3.4-a' }).getAttribute('aria-selected')).toBe('true');
  expect(within(wizard).getByRole('radio', { name: /^\(c\) relaunch on a branch/ }).checked).toBe(true);
  // Preview, note and apply are the wizard's.
  expect(within(wizard).getByRole('button', { name: 'Preview' }).disabled).toBe(false);
  expect(within(wizard).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
  fireEvent.change(within(wizard).getByRole('textbox', { name: 'Note' }), { target: { value: 'stack it' } });

  // A timed read while the wizard is open: the wizard and what was typed stay.
  const before = calls('/api/inbox');
  server.inbox = { ...server.inbox, items: [inboxItem(LATCH, 'web')] };
  await tick();
  expect(calls('/api/inbox')).toBe(before + 1);
  const still = screen.getByRole('dialog', { name: 'Unblock fleet' });
  expect(within(still).getByRole('tab', { name: 'N3.4-a' }).getAttribute('aria-selected')).toBe('true');
  expect(within(still).getByRole('radio', { name: /^\(c\) relaunch on a branch/ }).checked).toBe(true);
  expect(within(still).getByRole('textbox', { name: 'Note' }).value).toBe('stack it');

  // Closing reads again, with no reload of the page.
  const atClose = calls('/api/inbox');
  fireEvent.click(within(still).getByRole('button', { name: 'Close' }));
  await vi.waitFor(() => expect(calls('/api/inbox')).toBe(atClose + 1));
  await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Unblock fleet' })).toBeNull());
  // N3.4 is no longer an ask; its PR has no checks known and it is not awaiting review, so it needs nobody.
  await within(region).findByRole('heading', { name: 'Needs you (3)' });
  expect(items(region).map(li => li.getAttribute('data-kind'))).toEqual(['latched', 'ci-red', 'merge']);
  expect(document.title).toBe('(3) Nodots Agent Fleet');
});

test('the latch opens the wizard at the latch', async () => {
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  const latch = item(region, 'latched');
  expect(within(latch).getByText(/3 consecutive cycles without movement/)).toBeTruthy();
  fireEvent.click(within(latch).getByRole('button', { name: 'Open the unblock wizard' }));
  const wizard = await screen.findByRole('dialog', { name: 'Unblock fleet' });
  expect(within(wizard).getByRole('tab', { name: 'latched' }).getAttribute('aria-selected')).toBe('true');
  expect(within(wizard).getByRole('radio', { name: 'Resume (recommended)' }).checked).toBe(true);
});

test('with a GitHub peer and a drop fleet, Now reads only what each has, and can still say Nothing needs you', async () => {
  server = {
    fleets: [WEB, PEER, DROP],
    closed: {},
    inbox: { items: [], fleets: ['web', 'far', 'lab'].map(id => ({ id, count: 0, lock: null, error: null })) },
    activity: { events: [], fleets: ['web', 'far', 'lab'].map(id => ({ id, count: 0, error: null })) },
    web: quiet('web'),
    // A peer answers its packages alone; a drop fleet its sessions and cycles too.
    far: { packages: quiet('far').packages },
    lab: { packages: quiet('lab').packages, sessions: quiet('lab').sessions, cycles: quiet('lab').cycles },
  };
  open();
  const region = await needs();
  expect(await within(region).findByText('Nothing needs you')).toBeTruthy();
  expect(within(region).getByRole('heading', { name: 'Needs you (0)' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.title).toBe('Nodots Agent Fleet');

  const asked = (id, read) => calls(`/api/fleets/${id}/${read}`) > 0;
  expect(['packages', 'sessions', 'config', 'blockers', 'cycles'].map(r => asked('web', r))).toEqual([true, true, true, true, true]);
  expect(['packages', 'sessions', 'config', 'blockers', 'cycles'].map(r => asked('far', r))).toEqual([true, false, false, false, false]);
  expect(['packages', 'sessions', 'config', 'blockers', 'cycles'].map(r => asked('lab', r))).toEqual([true, true, false, false, true]);
  expect(paths().filter(p => p.startsWith('/api/fleets/web/cycles'))).toEqual(expect.arrayContaining(['/api/fleets/web/cycles?limit=1']));
  // The peer is on the page: its status and its line in Running.
  expect(screen.getByRole('region', { name: 'status of fleet far' })).toBeTruthy();
});

test('a failed inbox read shows the fleet and the error, never Nothing needs you', async () => {
  server = { ...fourItems(), inbox: 502, web: quiet('web') };
  open();
  const region = await needs();
  const alert = await within(region).findByRole('alert');
  expect(alert.textContent).toContain('web');
  expect(alert.textContent).toContain('GET /api/inbox: 502 tracker down');
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  expect(within(region).queryByRole('heading', { name: 'Needs you (0)' })).toBeNull();
  expect(document.title).toBe('Nodots Agent Fleet');
});

test('a failed read of one fleet shows that fleet and the error, and the other fleet\'s items', async () => {
  const base = fourItems();
  server = {
    ...base,
    fleets: [WEB, { ...WEB, id: 'api', epic: 2 }],
    inbox: { items: base.inbox.items, fleets: [...base.inbox.fleets, { id: 'api', count: 0, lock: null, error: null }] },
    api: { ...quiet('api'), sessions: 502 },
  };
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  const alert = within(region).getByRole('alert');
  expect(alert.textContent).toContain('api');
  expect(alert.textContent).toContain('sessions: GET /api/fleets/api/sessions: 502 tracker down');
  expect(screen.queryByText('Nothing needs you')).toBeNull();
});

test('a timed read that fails keeps the last data and says so; the next good read clears it', async () => {
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  expect(screen.queryByRole('alert')).toBeNull();

  server.inbox = 502;
  await tick();
  expect(within(region).getByRole('heading', { name: 'Needs you (4)' })).toBeTruthy();
  expect(items(region)).toHaveLength(4);
  const stale = screen.getByRole('alert');
  expect(stale.textContent).toMatch(/^Not read again: inbox: GET \/api\/inbox: 502 tracker down\. Shown as read /);

  server.inbox = fourItems().inbox;
  await tick();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(items(region)).toHaveLength(4);
});

test('a timed read that fails after an empty list does not say Nothing needs you', async () => {
  server = { ...fourItems(), inbox: { items: [], fleets: [{ id: 'web', count: 0, lock: null, error: null }] }, web: quiet('web') };
  open();
  const region = await needs();
  expect(await within(region).findByText('Nothing needs you')).toBeTruthy();
  server.web = { ...server.web, packages: 502 };
  await tick();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/^Not read again: web packages: GET \/api\/fleets\/web\/packages: 502 tracker down\. Shown as read /);
});

test('no read is made while the page is hidden; one is made when it is visible again', async () => {
  open();
  await within(await needs()).findByRole('heading', { name: 'Needs you (4)' });
  const before = calls('/api/inbox');
  visibility = 'hidden';
  await tick();
  expect(calls('/api/inbox')).toBe(before);
  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await vi.waitFor(() => expect(calls('/api/inbox')).toBe(before + 1));
});

test('a read-only item shows its options as text, and the machine it is decided on', async () => {
  const alarm = {
    id: 'alarm:escalation-cap#5', source: 'alarm', decisionId: 'R2 escalation-cap', issue: 5, package: 'R2', title: 'R2 rate limiter', url: null, gate: false,
    since: '2026-12-18T08:00:00.000Z', alarm: { code: 'escalation-cap', detail: 'R2 has been re-dispatched 2 time(s). Holding.', firstSeen: 'C8' },
    question: 'R2 has been re-dispatched 2 time(s). Holding.', optionsParsed: true, recommended: 'recut',
    options: [{ key: 'raise', label: 'Raise maxEscalations from 2 to 3', steps: [] }, { key: 'recut', label: 'Re-cut it as a new package', steps: [] }, { key: 'hold', label: 'Hold', steps: [], hold: true }],
  };
  server = {
    fleets: [DROP],
    closed: {},
    inbox: { items: [inboxItem(alarm, 'lab', { readOnly: true })], fleets: [{ id: 'lab', count: 1, lock: null, error: null }] },
    activity: { events: [], fleets: [{ id: 'lab', count: 0, error: null }] },
    lab: {
      packages: { fleet: 'lab', fetchedAt: 'x', peer: true, drop: true, edges: [], packages: [row('R2', 5, { status: 'cell:active' })], snapshot: { host: 'lab.example', at: DROP.at, ageSeconds: 300, stale: false } },
      sessions: { latched: null, dispatches: {}, sessions: [] },
      cycles: { cycles: [] },
    },
  };
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (1)' });
  const it = item(region, 'decide');
  expect(within(it).queryByRole('button')).toBeNull();
  expect(within(within(it).getByRole('list', { name: 'Options of R2 escalation-cap' })).getAllByRole('listitem').map(li => li.textContent)).toEqual([
    'Re-cut it as a new package (recommended)', 'Raise maxEscalations from 2 to 3', 'Hold',
  ]);
  expect(within(it).getByText('Decided on lab.example, the machine this fleet runs on.')).toBeTruthy();
});

test('an unread BLOCKER.md shows the text of the file; a stalled package opens the Workers view of its fleet', async () => {
  server = {
    ...fourItems(),
    inbox: { items: [], fleets: [{ id: 'web', count: 0, lock: null, error: null }] },
    web: {
      ...quiet('web'),
      packages: { fleet: 'web', fetchedAt: 'x', edges: [], packages: [
        row('W1', 14, { status: 'cell:active', lastActivity: { kind: 'label', text: 'labeled cell:active', at: '2026-12-18T11:00:00.000Z' } }),
        row('W2', 15, { status: 'cell:active', lastActivity: { kind: 'label', text: 'labeled cell:active', at: '2026-12-18T10:00:00.000Z' } }),
      ] },
      sessions: { latched: null, dispatches: {}, sessions: [
        { id: 'W1', issue: 14, worker: 'a', attempt: 1, status: 'closed', outcome: 'failed', alive: false },
        { id: 'W2', issue: 15, worker: 'a', attempt: 1, status: 'closed', outcome: 'failed', alive: false },
      ] },
      blockers: { blockers: [{ issue: 14, package: 'W1', path: '/fixture/worktrees/web-w1/BLOCKER.md', recognized: false, text: '# BLOCKER: W1\n\nThe label types are not in the schema yet.\n' }] },
    },
  };
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (2)' });
  expect(items(region).map(li => li.getAttribute('data-kind'))).toEqual(['blocker-unread', 'stalled']);
  expect(within(item(region, 'blocker-unread')).getByLabelText('BLOCKER.md of W1').textContent).toBe('# BLOCKER: W1\n\nThe label types are not in the schema yet.\n');

  fireEvent.click(within(item(region, 'stalled')).getByRole('button', { name: 'Open the Workers view of web' }));
  expect(await screen.findByRole('heading', { name: 'Workers', level: 2 })).toBeTruthy();
  expect(Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)))).toEqual({ view: 'workers', fleet: 'web' });
});

test('a closed fleet is left out unless Show closed fleets is on', async () => {
  const base = fourItems();
  server = { ...base, fleets: [WEB, { ...WEB, id: 'old', epic: 3 }], closed: { old: true }, old: quiet('old') };
  open();
  await within(await needs()).findByRole('heading', { name: 'Needs you (4)' });
  expect(screen.queryByRole('region', { name: 'status of fleet old' })).toBeNull();
  expect(calls('/api/fleets/old/sessions')).toBe(0);

  server.inbox = { items: base.inbox.items, fleets: [...base.inbox.fleets, { id: 'old', count: 0, lock: null, error: null }] };
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed fleets (1)' }));
  expect(await screen.findByRole('region', { name: 'status of fleet old' })).toBeTruthy();
  expect(calls('/api/fleets/old/sessions')).toBeGreaterThan(0);
});

test('with one fleet picked, Now shows that fleet alone', async () => {
  const base = fourItems();
  server = {
    ...base,
    fleets: [WEB, { ...WEB, id: 'api', epic: 2 }],
    inbox: { items: base.inbox.items, fleets: [...base.inbox.fleets, { id: 'api', count: 0, lock: null, error: null }] },
    api: quiet('api'),
  };
  open('#view=now&fleet=api');
  const region = await needs();
  expect(await within(region).findByText('Nothing needs you')).toBeTruthy();
  expect(pickedFleet()).toBe('api');
  expect(screen.queryByRole('region', { name: 'status of fleet web' })).toBeNull();
  expect(calls('/api/fleets/web/sessions')).toBe(0);
});

test('the Status block\'s "for you" line moves to that fleet in Needs you', async () => {
  open();
  const region = await needs();
  await within(region).findByRole('heading', { name: 'Needs you (4)' });
  const first = items(region)[0];
  first.scrollIntoView = vi.fn();
  fireEvent.click(within(screen.getByRole('region', { name: 'status of fleet web' })).getByRole('button', { name: '4 for you' }));
  expect(first.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(first);
});
