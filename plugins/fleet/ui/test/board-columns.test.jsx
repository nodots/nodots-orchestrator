import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Board, { oldestFirst } from '../src/views/Board.jsx';

// G0.10: the order of the cards in a column, and the card density toggle.

const TOKEN = 'c'.repeat(64);

// Rows in the shape GET /api/fleets/:id/packages returns (src/ui/model.js).
function pkg(over) {
  return {
    id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:queued', worker: 'a',
    phase: null, branch: null, dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: false, deps: [], depsMerged: true, launchable: false,
    ...over,
  };
}
const at = iso => ({ text: 'labeled cell:queued', at: iso });
const PR = { repo: 'acme/web', number: 301, head: '3'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/acme/web/pull/301' };

const sessions = { sessions: [], dispatches: { A: [{ n: 1, tier: 'default' }] } };

beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  vi.stubGlobal('fetch', vi.fn(async (path) => {
    if (path === '/api/fleets/fleet/sessions') return new Response(JSON.stringify(sessions), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, '', '#');
});

const column = name => screen.getByRole('region', { name });
const ids = col => within(column(col)).queryAllByRole('article').map(a => a.getAttribute('aria-label'));
const board = packages => render(<Board fleet={{ id: 'fleet' }} packages={{ fleet: 'fleet', edges: [], packages }} />);

test('oldestFirst: oldest lastActivity.at first; no activity after the rest, by issue number', () => {
  const items = [
    { p: pkg({ id: 'none-30', issue: 30, lastActivity: null }) },
    { p: pkg({ id: 'new', issue: 5, lastActivity: at('2026-11-28T09:00:00Z') }) },
    { p: pkg({ id: 'none-7', issue: 7 }) },
    { p: pkg({ id: 'old', issue: 40, lastActivity: at('2026-11-20T09:00:00Z') }) },
    { p: pkg({ id: 'mid', issue: 9, lastActivity: at('2026-11-25T12:00:00+09:00') }) },
  ];
  const before = items.map(i => i.p.id);
  expect(oldestFirst(items).map(i => i.p.id)).toEqual(['old', 'mid', 'new', 'none-7', 'none-30']);
  // The list given is not reordered.
  expect(items.map(i => i.p.id)).toEqual(before);
});

test('oldestFirst: equal times fall back to the issue number; a time that does not parse counts as no activity', () => {
  const items = [
    { p: pkg({ id: 'bad', issue: 2, lastActivity: at('not a time') }) },
    { p: pkg({ id: 'same-8', issue: 8, lastActivity: at('2026-11-28T09:00:00Z') }) },
    { p: pkg({ id: 'none', issue: 1 }) },
    { p: pkg({ id: 'same-3', issue: 3, lastActivity: at('2026-11-28T09:00:00Z') }) },
  ];
  expect(oldestFirst(items).map(i => i.p.id)).toEqual(['same-3', 'same-8', 'none', 'bad']);
});

test('a column lists its cards oldest activity first, then those with none by issue number', () => {
  board([
    pkg({ id: 'N2', issue: 52 }),
    pkg({ id: 'T3', issue: 10, lastActivity: at('2026-11-28T09:00:00Z') }),
    pkg({ id: 'N1', issue: 51, lastActivity: null }),
    pkg({ id: 'T1', issue: 99, lastActivity: at('2026-11-01T09:00:00Z') }),
    pkg({ id: 'T2', issue: 98, lastActivity: at('2026-11-15T09:00:00Z') }),
    pkg({ id: 'A2', issue: 61, status: 'cell:active', lastActivity: at('2026-11-28T09:00:00Z') }),
    pkg({ id: 'A1', issue: 62, status: 'cell:active', lastActivity: at('2026-11-27T09:00:00Z') }),
  ]);
  expect(ids('Queued')).toEqual(['T1', 'T2', 'T3', 'N1', 'N2']);
  expect(ids('Active')).toEqual(['A1', 'A2']);
});

const full = () => [
  pkg({ id: 'A', issue: 12, title: 'A API layer', status: 'cell:awaiting-review', pr: PR, lastActivity: at('2026-11-28T08:00:00Z'), deps: [{ branch: 'feat/z', id: 'Z', issue: 9, merged: false }] }),
  pkg({ id: 'B', issue: 13, title: 'B Stuck', status: 'cell:blocked', worker: null, lastActivity: at('2026-11-28T08:00:00Z') }),
];
const lines = el => [...el.querySelectorAll('[data-line]')].map(l => l.getAttribute('data-line'));
const density = () => screen.getByRole('group', { name: 'Card density' });

test('cards are detailed by default: the toggle says so and the URL carries no cards parameter', async () => {
  board(full());
  const card = within(column('Awaiting review')).getByRole('article', { name: 'A' });
  await within(card).findByText('worker a · attempt 1 · tier default');
  expect(lines(card)).toEqual(['title', 'head', 'run', 'pr', 'waits', 'activity']);
  expect(within(density()).getByRole('button', { name: 'Detailed' }).getAttribute('aria-pressed')).toBe('true');
  expect(within(density()).getByRole('button', { name: 'Compact' }).getAttribute('aria-pressed')).toBe('false');
  expect(window.location.hash).toBe('');
});

test('the toggle writes cards=compact; compact cards keep title, chips and last activity, and hide the worker and PR lines', async () => {
  board(full());
  const card = within(column('Awaiting review')).getByRole('article', { name: 'A' });
  await within(card).findByText('worker a · attempt 1 · tier default');
  const entries = window.history.length;

  fireEvent.click(within(density()).getByRole('button', { name: 'Compact' }));
  expect(window.location.hash).toBe('#cards=compact');
  // A toggle is written in place: no history entry.
  expect(window.history.length).toBe(entries);
  expect(within(density()).getByRole('button', { name: 'Compact' }).getAttribute('aria-pressed')).toBe('true');
  expect(lines(card)).toEqual(['title', 'head', 'activity']);
  expect(card.querySelector('[data-line="run"]')).toBeNull();
  expect(card.querySelector('[data-line="pr"]')).toBeNull();
  expect(within(card).queryByText(/worker a/)).toBeNull();
  expect(within(card).queryByRole('link', { name: 'acme/web#301' })).toBeNull();
  expect(within(card).getByText('A API layer')).toBeTruthy();
  expect(within(card).getByText('labeled cell:queued')).toBeTruthy();
  // The status chips stay: the blocked chip on a blocked card.
  const blocked = within(column('Blocked')).getByRole('article', { name: 'B' });
  expect(lines(blocked)).toEqual(['title', 'head', 'activity']);
  expect(within(blocked).getByText('blocked')).toBeTruthy();

  fireEvent.click(within(density()).getByRole('button', { name: 'Detailed' }));
  expect(window.location.hash).toBe('');
  expect(lines(card)).toEqual(['title', 'head', 'run', 'pr', 'waits', 'activity']);
  expect(lines(blocked)).toEqual(['title', 'head', 'decision', 'activity']);
});

test('cards=compact in the URL opens the Board compact; another value is detailed', () => {
  window.history.replaceState(null, '', '#cards=compact&merged=1');
  const { unmount } = board(full());
  expect(lines(within(column('Awaiting review')).getByRole('article', { name: 'A' }))).toEqual(['title', 'head', 'activity']);
  // Clicking the pressed button changes nothing: one of the two is always on.
  fireEvent.click(within(density()).getByRole('button', { name: 'Compact' }));
  expect(window.location.hash).toBe('#cards=compact&merged=1');
  unmount();

  window.history.replaceState(null, '', '#cards=tiny');
  board(full());
  expect(within(density()).getByRole('button', { name: 'Detailed' }).getAttribute('aria-pressed')).toBe('true');
  expect(lines(within(column('Awaiting review')).getByRole('article', { name: 'A' }))).toContain('pr');
});

test('each column keeps its header outside the part that scrolls', () => {
  board(full());
  for (const name of ['Backlog', 'Blocked', 'Queued', 'Active', 'Awaiting review']) {
    const scroller = column(name).querySelector('[data-column-scroll]');
    expect(scroller, name).not.toBeNull();
    expect(scroller.contains(within(column(name)).getByRole('heading', { level: 3 })), name).toBe(false);
    for (const article of within(column(name)).queryAllByRole('article')) expect(scroller.contains(article)).toBe(true);
  }
});
