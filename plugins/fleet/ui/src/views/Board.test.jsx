import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { localTime } from '../time.js';
import Board, { blockedDecision } from './Board.jsx';

const TOKEN = 'b'.repeat(64);

// Rows in the shape GET /api/fleets/:id/packages returns (src/ui/model.js).
function pkg(over) {
  return {
    id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:queued', worker: null,
    phase: null, branch: null, dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: false, deps: [], depsMerged: true, launchable: false,
    ...over,
  };
}

const packages = {
  fleet: 'fleet',
  fetchedAt: '2026-11-28T08:00:00.000Z',
  edges: [],
  packages: [
    pkg({
      id: 'P1.1', issue: 11, title: 'P1.1 Base schema', state: 'CLOSED', status: 'cell:merged', worker: 'a', merged: true,
      pr: { repo: 'acme/api', number: 101, head: '1'.repeat(40), state: 'MERGED', isDraft: false, url: 'https://example.invalid/acme/api/pull/101' },
      stamp: { suite: 'api-ci-412', sha: '1'.repeat(40), current: true },
    }),
    pkg({
      id: 'P1.2', issue: 12, title: 'P1.2 API layer', status: 'cell:active', worker: 'a', session: true,
      deps: [{ branch: 'feat/p1-1', id: 'P1.1', issue: 11, merged: true }],
    }),
    pkg({
      id: 'P1.3', issue: 13, title: 'P1.3 Web client', status: 'cell:awaiting-review', worker: 'b',
      pr: { repo: 'acme/web', number: 201, head: '2'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/acme/web/pull/201' },
      stamp: { suite: 'web-ci-9', sha: '0'.repeat(40), current: false },
    }),
    pkg({
      id: 'P1.5', issue: 15, title: 'P1.5 Reports', status: 'cell:queued', worker: 'a', depsMerged: false,
      deps: [{ branch: 'feat/p1-2', id: 'P1.2', issue: 12, merged: false }],
    }),
    pkg({ id: 'P1.7', issue: 17, title: 'P1.7 Dashboard', status: 'cell:queued', worker: null }),
    pkg({
      id: 'P1.8', issue: 18, title: 'P1.8 Release', status: 'cell:blocked', worker: null,
      pr: { repo: 'acme/web', number: 202, head: '8'.repeat(40), state: 'OPEN', isDraft: true, url: 'javascript:alert(1)' },
    }),
    pkg({ id: 'P1.9', issue: 19, title: 'P1.9 Broken scope', status: 'cell:queued', worker: 'a', depsMerged: false, problems: ['SCOPE.json block is not JSON'] }),
    pkg({ id: 'Z1', issue: 40, title: 'Z1 Unlabeled', status: null, worker: 'a' }),
    pkg({ id: 'Z2', issue: 41, title: 'Z2 Odd label', status: 'cell:sideways', worker: 'a' }),
  ],
};

const sessions = {
  sessions: [],
  dispatches: {
    'P1.1': [{ n: 1, tier: 'default' }],
    'P1.2': [{ n: 1, tier: 'default' }],
    'P1.3': [{ n: 1, tier: 'default' }, { n: 2, tier: 'strongest' }],
  },
};

let fetchMock;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (path) => {
    if (path === '/api/fleets/fleet/sessions') return new Response(JSON.stringify(sessions), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, '', '#');
});

const column = name => screen.getByRole('region', { name });
const card = (col, id) => within(column(col)).getByRole('article', { name: id });
const ids = col => within(column(col)).queryAllByRole('article').map(a => a.getAttribute('aria-label'));
// The Merged section starts collapsed; merged=1 in the URL fragment opens it.
const openMerged = () => window.history.replaceState(null, '', '#merged=1');

test('the five columns, in order, Backlog then Blocked; Merged is a section under them, not a column', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  const names = screen.getAllByRole('region').map(r => r.getAttribute('aria-label'));
  expect(names).toEqual(['Backlog', 'Blocked', 'Queued', 'Active', 'Awaiting review', 'Merged']);
  expect(screen.queryByRole('region', { name: 'No column' })).toBeNull();
  expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent))
    .toEqual(['Backlog (1)', 'Blocked (3)', 'Queued (2)', 'Active (1)', 'Awaiting review (1)']);
});

test('each package sits in the column of its place; Blocked holds cell:blocked and faults, Active none of them', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(ids('Blocked')).toEqual(['P1.8', 'P1.9', 'Z2']);
  expect(ids('Queued')).toEqual(['P1.5', 'P1.7']);
  expect(ids('Active')).toEqual(['P1.2']);
  expect(ids('Awaiting review')).toEqual(['P1.3']);
  expect(within(card('Blocked', 'P1.8')).getByText('blocked')).toBeTruthy();
  expect(within(card('Active', 'P1.2')).queryByText('blocked')).toBeNull();
});

test('a package with no cell: label is in Backlog, never dropped; an unknown label is in Blocked, named', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(ids('Backlog')).toEqual(['Z1']);
  // The chip names it; so does the card's decision line (G0.8, test/blocked-card.test.jsx).
  expect(faultChips(card('Blocked', 'Z2'))).toEqual(['unknown label cell:sideways']);
});

test('an open launch-* or unlaunchable alarm puts a package in Blocked, the chip naming it; another alarm does not', () => {
  const data = { ...packages, packages: [
    pkg({ id: 'L1', issue: 90, status: 'cell:queued', worker: 'a', alarms: [{ code: 'launch-trust', detail: 'folder not trusted' }] }),
    pkg({ id: 'L2', issue: 91, status: 'cell:active', worker: 'a', alarms: [{ code: 'unlaunchable', detail: 'x' }] }),
    pkg({ id: 'L3', issue: 92, status: 'cell:active', worker: 'a', alarms: [{ code: 'stale-session', detail: 'x' }] }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  expect(ids('Blocked')).toEqual(['L1', 'L2']);
  expect(ids('Active')).toEqual(['L3']);
  expect(faultChips(card('Blocked', 'L1'))).toEqual(['alarm launch-trust']);
  // A known label other than cell:blocked is shown, so the operator sees where it was.
  expect(within(card('Blocked', 'L1')).getByText('cell:queued')).toBeTruthy();
});

const PR = { repo: 'acme/web', number: 301, head: '3'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/acme/web/pull/301' };
const chips = el => [...el.querySelectorAll('.MuiChip-root')];
const faultChips = el => [...el.querySelectorAll('.MuiChip-colorWarning')].map(c => c.textContent);

test('ordinary backlog carries no fault chip; each fault is in Blocked with one chip naming its reason', () => {
  const data = { ...packages, packages: [
    pkg({ id: 'B1', issue: 70, status: null, package: true, depsMerged: false, deps: [{ branch: 'feat/p1-2', id: 'P1.2', issue: 12, merged: false }] }),
    pkg({ id: 'B2', issue: 71, status: null, package: true, problems: ['SCOPE.json block is not JSON'] }),
    pkg({ id: 'B3', issue: 72, status: 'cell:sideways', package: true }),
    pkg({ id: 'B4', issue: 73, status: null, package: true, pr: PR }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  expect(ids('Backlog')).toEqual(['B1']);
  expect(ids('Blocked')).toEqual(['B2', 'B3', 'B4']);
  expect(chips(card('Backlog', 'B1'))).toEqual([]);
  expect(within(card('Backlog', 'B1')).getByText('waits on P1.2')).toBeTruthy();
  expect(faultChips(card('Blocked', 'B2'))).toEqual(['SCOPE.json: SCOPE.json block is not JSON']);
  expect(faultChips(card('Blocked', 'B3'))).toEqual(['unknown label cell:sideways']);
  expect(chips(card('Blocked', 'B3'))).toHaveLength(1);
  expect(faultChips(card('Blocked', 'B4'))).toEqual(['PR #301 has no cell: label']);
});

test('a queued package with SCOPE.json problems is in Blocked, keeps its waits-on text and shows its label', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(faultChips(card('Blocked', 'P1.9'))).toEqual(['SCOPE.json: SCOPE.json block is not JSON']);
  expect(within(card('Blocked', 'P1.9')).getByText('cell:queued')).toBeTruthy();
  expect(within(card('Blocked', 'P1.9')).getByText('waits on SCOPE.json: SCOPE.json block is not JSON')).toBeTruthy();
});

test('a closed issue that did not merge is not listed; a closed merged package is under Merged', () => {
  const data = { ...packages, packages: [
    pkg({ id: 'C1', issue: 50, state: 'CLOSED', status: 'cell:queued' }),
    pkg({ id: 'C2', issue: 51, state: 'CLOSED', status: null, package: false }),
    pkg({ id: 'C3', issue: 52, state: 'CLOSED', status: 'cell:awaiting-review', merged: true }),
  ] };
  openMerged();
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  expect(screen.queryByRole('article', { name: 'C1' })).toBeNull();
  expect(screen.queryByRole('article', { name: 'C2' })).toBeNull();
  expect(card('Merged', 'C3')).toBeTruthy();
  expect(within(column('Backlog')).queryAllByRole('article')).toEqual([]);
});

test('an open issue that is not a package is under Not a package, collapsed, never dropped', () => {
  const data = { ...packages, packages: [
    pkg({ id: 'N1', issue: 60, status: null, package: false }),
    pkg({ id: 'Z1', issue: 40, status: null, package: true }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  expect(within(column('Backlog')).queryAllByRole('article').map(a => a.getAttribute('aria-label'))).toEqual(['Z1']);
  const toggle = screen.getByRole('button', { name: 'Show Not a package (1)' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('region', { name: 'Not a package' })).toBeNull();
  fireEvent.click(toggle);
  expect(card('Not a package', 'N1')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Hide Not a package (1)' }).getAttribute('aria-expanded')).toBe('true');
});

test('Merged is collapsed; its toggle opens it, writes merged=1, and a reload keeps it open', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  const toggle = within(column('Merged')).getByRole('button', { name: 'Show Merged (1)' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(ids('Merged')).toEqual([]);
  fireEvent.click(toggle);
  expect(ids('Merged')).toEqual(['P1.1']);
  expect(window.location.hash).toContain('merged=1');
  const hide = within(column('Merged')).getByRole('button', { name: 'Hide Merged (1)' });
  expect(hide.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(hide.getAttribute('aria-controls'))).toBeTruthy();
  cleanup();
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(ids('Merged')).toEqual(['P1.1']);
});

const line = (el, name) => el.querySelector(`[data-line="${name}"]`);

test('a card shows id, issue, title, worker, PR and stamp', async () => {
  openMerged();
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  const c = within(card('Merged', 'P1.1'));
  expect(c.getByText('P1.1')).toBeTruthy();
  expect(c.getByText('#11')).toBeTruthy();
  expect(c.getByText('P1.1 Base schema')).toBeTruthy();
  expect(await c.findByText('worker a · attempt 1 · tier default')).toBeTruthy();
  const link = c.getByRole('link', { name: 'acme/api#101' });
  expect(link.getAttribute('href')).toBe('https://example.invalid/acme/api/pull/101');
  expect(c.getByText('stamp api-ci-412 @ 1111111 (current)')).toBeTruthy();

  const r = within(card('Awaiting review', 'P1.3'));
  expect(r.getByText('stamp web-ci-9 @ 0000000 (stale)')).toBeTruthy();
});

// G0.9: the names of a card's lines, in the order they are in the card.
const lines = el => [...el.querySelectorAll('[data-line]')].map(l => l.getAttribute('data-line'));

test('a card is compact: the title is line 1; id, issue and chips on line 2; worker, attempt and tier on one line; PR and stamp on one line', async () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  const el = card('Awaiting review', 'P1.3');
  expect(lines(el)).toEqual(['title', 'head', 'run', 'pr', 'waits']);
  // The title is the first thing in the card, before the id.
  expect(line(el, 'title')).toBe(el.querySelector('.MuiCardContent-root').firstElementChild);
  expect(el.textContent.startsWith('P1.3 Web clientP1.3#13')).toBe(true);
  expect(line(el, 'head').textContent).toBe('P1.3#13');
  expect(line(el, 'title').textContent).toBe('P1.3 Web client');
  expect(line(el, 'title').getAttribute('title')).toBe('P1.3 Web client');
  expect(await within(el).findByText('worker b · attempt 2 · tier strongest')).toBeTruthy();
  expect(line(el, 'run').textContent).toBe('worker b · attempt 2 · tier strongest');
  expect(line(el, 'pr').textContent).toBe('acme/web#201 · stamp web-ci-9 @ 0000000 (stale)');
  expect(line(el, 'pr').getAttribute('title')).toBe('acme/web#201 · stamp web-ci-9 @ 0000000 (stale)');
  expect(within(line(el, 'pr')).getByRole('link', { name: 'acme/web#201' })).toBeTruthy();

  const blocked = card('Blocked', 'P1.8');
  expect(line(blocked, 'head').textContent).toBe('P1.8#18blocked');
  expect(line(blocked, 'pr').textContent).toBe('acme/web#202 (draft) · no stamp');

  // In Blocked the fault chip is on line 2, with the id and issue, and the
  // decision comes after it.
  const odd = card('Blocked', 'Z2');
  expect(line(odd, 'head').textContent).toBe('Z2#41unknown label cell:sideways');
  expect(lines(odd).slice(0, 3)).toEqual(['title', 'head', 'decision']);
});

test('G0.9: a card with no worker and no PR has neither line, and prints no empty fact', async () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  // The sessions read has answered: P1.3's attempt is shown.
  await within(card('Awaiting review', 'P1.3')).findByText('worker b · attempt 2 · tier strongest');
  const el = card('Queued', 'P1.7');
  expect(line(el, 'run')).toBeNull();
  expect(line(el, 'pr')).toBeNull();
  expect(lines(el)).toEqual(['title', 'head', 'waits']);
  for (const empty of ['no worker', 'no PR', 'no stamp', 'not dispatched']) expect(el.textContent).not.toContain(empty);

  // A worker and no PR: the worker line, and no PR line (the stamp goes with it).
  const active = card('Active', 'P1.2');
  expect(line(active, 'run').textContent).toBe('worker a · attempt 1 · tier default');
  expect(line(active, 'pr')).toBeNull();
  expect(active.textContent).not.toContain('no PR');
  expect(active.textContent).not.toContain('no stamp');

  // A worker never dispatched keeps its line; a PR with no stamp keeps its own.
  expect(line(card('Queued', 'P1.5'), 'run').textContent).toBe('worker a · not dispatched');
  expect(line(card('Blocked', 'P1.8'), 'run')).toBeNull();
  expect(line(card('Blocked', 'P1.8'), 'pr').textContent).toBe('acme/web#202 (draft) · no stamp');
});

test('G0.9: a package dispatched and since left with no worker keeps its attempt, without "no worker"', async () => {
  const data = { ...packages, packages: [
    pkg({ id: 'P1.3', issue: 13, title: 'P1.3 Web client', status: 'cell:queued', worker: null }),
    pkg({ id: 'N1', issue: 61, status: 'cell:queued', worker: null }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  const el = card('Queued', 'P1.3');
  expect(await within(el).findByText('attempt 2 · tier strongest')).toBeTruthy();
  expect(line(el, 'run').textContent).toBe('attempt 2 · tier strongest');
  expect(line(card('Queued', 'N1'), 'run')).toBeNull();
});

test('G0.9: with no worker, a sessions read still loading or failed shows no worker line', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(line(card('Queued', 'P1.7'), 'run')).toBeNull();
  expect(await screen.findByText('session expired: open the URL fleet-ui printed')).toBeTruthy();
  expect(line(card('Queued', 'P1.7'), 'run')).toBeNull();
  expect(line(card('Queued', 'P1.5'), 'run').textContent).toBe('worker a · attempt unknown');
});

const NOW = '2026-11-28T12:00:00.000Z';
const activity = (text, at) => ({ kind: 'label', text, at });

test('G0.9: last activity is one line: its text and relative time, the local time in title and a <time dateTime>', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  const data = { ...packages, packages: [
    pkg({ id: 'A1', issue: 81, status: 'cell:active', worker: 'a', lastActivity: activity('labeled cell:active', '2026-11-28T09:00:00Z') }),
    pkg({ id: 'A2', issue: 82, status: 'cell:active', worker: 'a', lastActivity: activity('comment by dana', '2026-11-26T11:59:00Z') }),
    pkg({ id: 'A3', issue: 83, status: 'cell:active', worker: 'a', lastActivity: activity('PR #7 opened', '2026-11-28T11:59:30Z') }),
    pkg({ id: 'A4', issue: 84, status: 'cell:active', worker: 'a', lastActivity: activity('PR #8 opened', '2026-11-28T11:55:00Z') }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  const a1 = card('Active', 'A1');
  expect(a1.querySelectorAll('[data-line="activity"]')).toHaveLength(1);
  expect(line(a1, 'activity').textContent).toBe('labeled cell:active · 3 h ago');
  expect(lines(a1)).toEqual(['title', 'head', 'run', 'activity']);
  const time = line(a1, 'activity').querySelector('time');
  expect(time.textContent).toBe('3 h ago');
  expect(time.getAttribute('datetime')).toBe('2026-11-28T09:00:00Z');
  // The local text is time.js localTime's, in the runtime's locale and zone
  // (test/time.test.js fixes both).
  const local = localTime('2026-11-28T09:00:00Z');
  expect(local).toMatch(/2026/);
  expect(time.getAttribute('title')).toBe(local);
  expect(line(a1, 'activity').getAttribute('title')).toBe(`labeled cell:active · ${local}`);

  expect(line(card('Active', 'A2'), 'activity').textContent).toBe('comment by dana · 2 d ago');
  expect(line(card('Active', 'A3'), 'activity').textContent).toBe('PR #7 opened · just now');
  expect(line(card('Active', 'A4'), 'activity').textContent).toBe('PR #8 opened · 5 min ago');
});

test('G0.9: a null last activity, or a row with none, shows nothing', () => {
  const data = { ...packages, packages: [
    pkg({ id: 'A1', issue: 81, status: 'cell:active', worker: 'a', lastActivity: null }),
    pkg({ id: 'A2', issue: 82, status: 'cell:active', worker: 'a' }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  for (const id of ['A1', 'A2']) {
    expect(line(card('Active', id), 'activity')).toBeNull();
    expect(card('Active', id).querySelector('time')).toBeNull();
  }
});

test('G0.9: a last activity whose time does not parse shows its text and no time', () => {
  const data = { ...packages, packages: [
    pkg({ id: 'A1', issue: 81, status: 'cell:active', worker: 'a', lastActivity: activity('labeled cell:active', 'not a time') }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  const el = line(card('Active', 'A1'), 'activity');
  expect(el.textContent).toBe('labeled cell:active');
  expect(el.querySelector('time')).toBeNull();
});

test('G0.9: the relative time updates each minute', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
  const data = { ...packages, packages: [
    pkg({ id: 'A1', issue: 81, status: 'cell:active', worker: 'a', lastActivity: activity('PR #7 opened', '2026-11-28T11:59:30Z') }),
    pkg({ id: 'A2', issue: 82, status: 'cell:active', worker: 'a', lastActivity: activity('PR #8 opened', '2026-11-28T11:02:00Z') }),
  ] };
  const { unmount } = render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  const text = id => line(card('Active', id), 'activity').textContent;
  expect(text('A1')).toBe('PR #7 opened · just now');
  expect(text('A2')).toBe('PR #8 opened · 58 min ago');
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(text('A1')).toBe('PR #7 opened · 1 min ago');
  expect(text('A2')).toBe('PR #8 opened · 59 min ago');
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(text('A1')).toBe('PR #7 opened · 2 min ago');
  expect(text('A2')).toBe('PR #8 opened · 1 h ago');
  // The Board's clock is one interval, cleared when the Board unmounts.
  expect(vi.getTimerCount()).toBe(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('three waits-on entries show on one line; the details toggle lists all three, and aria-expanded follows', () => {
  const problems = [
    'allowedPaths is missing; a lane needs at least one allowed path to be enforceable',
    'forbiddenPaths entry "src/**" overlaps allowedPaths entry "src/views/Board.jsx"',
  ];
  const data = { ...packages, packages: [
    pkg({ id: 'W1', issue: 80, status: 'cell:queued', worker: 'a', problems, deps: [{ branch: 'feat/p1-2', id: 'P1.2', issue: 12, merged: false }] }),
  ] };
  render(<Board fleet={{ id: 'fleet' }} packages={data} />);
  const el = card('Blocked', 'W1');
  const entries = [`SCOPE.json: ${problems[0]}`, `SCOPE.json: ${problems[1]}`, 'P1.2'];
  expect(line(el, 'waits').textContent).toBe(`waits on ${entries.join(', ')}details`);
  expect(within(el).queryByRole('list')).toBeNull();

  const toggle = within(el).getByRole('button', { name: 'details' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const list = within(el).getByRole('list');
  expect(toggle.getAttribute('aria-controls')).toBe(list.id);
  expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(entries);

  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(within(el).queryByRole('list')).toBeNull();
});

test('a PR url that is not http(s) is not a link', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  const c = within(card('Blocked', 'P1.8'));
  expect(c.queryByRole('link')).toBeNull();
  expect(c.getByText('acme/web#202 (draft)')).toBeTruthy();
});

test('tier and attempt come from the newest dispatch', async () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(await within(card('Awaiting review', 'P1.3')).findByText('worker b · attempt 2 · tier strongest')).toBeTruthy();
  expect(within(card('Active', 'P1.2')).getByText('worker a · attempt 1 · tier default')).toBeTruthy();
  expect(line(card('Queued', 'P1.7'), 'run')).toBeNull();
  // One sessions read and (G0.8) one unblock read for the fleet, whatever the number of cards.
  expect(fetchMock.mock.calls.map(c => c[0]).sort()).toEqual(['/api/fleets/fleet/sessions', '/api/fleets/fleet/unblock']);
});

test('a card says what it waits on', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(within(card('Queued', 'P1.5')).getByText('waits on P1.2')).toBeTruthy();
  expect(within(card('Queued', 'P1.7')).getByText('waits on a worker: label')).toBeTruthy();
  expect(within(card('Blocked', 'P1.9')).getByText('waits on SCOPE.json: SCOPE.json block is not JSON')).toBeTruthy();
  expect(within(card('Awaiting review', 'P1.3')).getByText('waits on review')).toBeTruthy();
  expect(within(card('Active', 'P1.2')).queryByText(/^waits on/)).toBeNull();
});

// J0.11: J0.6 made every queued alarm an unblock item, a launch-trust alarm
// among them. The item is in the shape `fleet unblock list --json` gives it
// (src/unblock.js alarmItems): the P1.5 card of e2e/gate-gv0.spec.js.
const TRUST_DETAIL = './api is not a trusted workspace, so the worker\'s permissions.allow rules would be ignored';
const trustAlarm = { code: 'launch-trust', detail: TRUST_DETAIL };
const trustItem = {
  id: 'alarm:launch-trust#15', source: 'alarm', decisionId: 'P1.5 launch-trust', issue: 15, package: 'P1.5', title: 'P1.5 Reports',
  url: null, gate: false, since: null, alarm: { code: 'launch-trust', detail: TRUST_DETAIL, firstSeen: null }, class: null, question: TRUST_DETAIL,
};
const askItem = {
  id: 'ask:P1.5-a', source: 'blocker', decisionId: 'P1.5-a', issue: 15, package: 'P1.5', title: 'P1.5 Reports', question: 'How does P1.5 proceed?',
};
const listOf = (...items) => ({ status: 'ok', data: { items } });
const untrusted = pkg({ id: 'P1.5', issue: 15, title: 'P1.5 Reports', status: 'cell:queued', worker: 'a', alarms: [trustAlarm] });

test('J0.11: a package with a launch-trust alarm and its unblock item waits on trust, not on the item', () => {
  expect(blockedDecision(untrusted, listOf(trustItem))).toEqual({ kind: 'trust', text: TRUST_DETAIL, alarm: trustAlarm });
  // Another alarm's item for the same package does not hide the trust alarm either.
  const cap = { ...trustItem, id: 'alarm:escalation-cap#15', decisionId: 'P1.5 escalation-cap', alarm: { code: 'escalation-cap', detail: 'x', firstSeen: null }, question: 'x' };
  expect(blockedDecision(untrusted, listOf(cap, trustItem)).kind).toBe('trust');
});

test('J0.11: a BLOCKER.md ask comes before a launch-trust alarm', () => {
  expect(blockedDecision(untrusted, listOf(trustItem, askItem))).toEqual({ kind: 'ask', text: 'How does P1.5 proceed?', item: askItem });
});

test('J0.11: with no launch-trust alarm, an alarm item is still the ask; another launch alarm comes after it', () => {
  const cap = { ...trustItem, id: 'alarm:escalation-cap#15', decisionId: 'P1.5 escalation-cap', alarm: { code: 'escalation-cap', detail: 'cap reached', firstSeen: null }, question: 'cap reached' };
  const failed = pkg({ id: 'P1.5', issue: 15, status: 'cell:queued', worker: 'a', alarms: [{ code: 'launch-failed', detail: 'spawn failed' }] });
  expect(blockedDecision(failed, listOf(cap))).toEqual({ kind: 'ask', text: 'cap reached', item: cap });
  expect(blockedDecision(pkg({ id: 'P1.5', issue: 15, status: 'cell:blocked' }), listOf(cap))).toMatchObject({ kind: 'ask', item: cap });
});

test('J0.11: the Blocked card of a package with a launch-trust alarm and its item links to the Trust page, with no Decide', async () => {
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/fleets/fleet/sessions') return new Response(JSON.stringify(sessions), { status: 200 });
    if (path === '/api/fleets/fleet/unblock') return new Response(JSON.stringify({ fleet: 'fleet', readOnly: false, items: [trustItem], lock: { held: false } }), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  render(<Board fleet={{ id: 'fleet' }} packages={{ ...packages, packages: [untrusted] }} />);
  const el = card('Blocked', 'P1.5');
  await vi.waitFor(() => expect(fetchMock.mock.calls.map(c => c[0])).toContain('/api/fleets/fleet/unblock'));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(line(el, 'decision').getAttribute('data-kind')).toBe('trust');
  expect(within(el).getByRole('link', { name: 'Fix P1.5: accept workspace trust' })).toBeTruthy();
  expect(within(el).queryByRole('button', { name: /^Decide/ })).toBeNull();
});

test('a sessions read that fails is shown, and the cards still render', async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
  openMerged();
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(await screen.findByText('session expired: open the URL fleet-ui printed')).toBeTruthy();
  expect(card('Merged', 'P1.1')).toBeTruthy();
  expect(within(card('Merged', 'P1.1')).getByText('worker a · attempt unknown')).toBeTruthy();
});
