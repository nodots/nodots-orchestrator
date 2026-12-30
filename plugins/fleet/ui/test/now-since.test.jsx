import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Since, { SEEN_KEY, SHOWN, seenWindow, useSeen } from '../src/components/now/Since.jsx';
import { localTime } from '../src/time.js';

// The Since block of the Now view (A0.4): the events of GET /api/activity
// (A0.3) counted by kind, then listed, since the operator last pressed Mark as
// seen. Its data is passed in; it makes no request.

const NOW = Date.parse('2026-12-30T12:00:00.000Z');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ago = minutes => new Date(NOW - minutes * MIN).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const fleet = (id, over = {}) => ({ id, peer: false, repo: 'acme/host', epic: 1, color: 'teal', targets: ['acme/web'], workers: { a: 'local' }, ...over });
const FLEETS = [fleet('web'), fleet('api', { color: 'purple' })];
const event = (kind, minutes, over = {}) => ({ at: ago(minutes), fleet: 'web', kind, issue: 81, package: 'A1', text: `A1 ${kind}`, ref: null, ...over });
const row = (id, issue, url) => ({ id, issue, title: `${id} title`, url, state: 'OPEN', status: 'cell:active', package: true });
const PACKAGES = { web: { fleet: 'web', packages: [row('A1', 81, 'https://tracker.example/acme/host/issues/81')] }, api: { fleet: 'api', packages: [] } };

const show = (events, props = {}) => render(<Since events={events} fleets={FLEETS} packages={PACKAGES} since={NOW - DAY} marked={false} now={NOW} onMarkSeen={() => {}} {...props} />);
const lines = () => within(screen.getByRole('list', { name: 'events' })).getAllByRole('listitem');

// The view's part: the window from useSeen, given to the block.
function Page({ events = [] }) {
  const seen = useSeen();
  return (
    <>
      <output data-testid="since">{new Date(seen.since).toISOString()}</output>
      <Since events={events.filter(e => Date.parse(e.at) >= seen.since)} fleets={FLEETS} packages={PACKAGES} since={seen.since} marked={seen.marked} kept={seen.kept} now={Date.now()} onMarkSeen={seen.markSeen} />
    </>
  );
}
const sinceOf = () => screen.getByTestId('since').textContent;

test('the events grouped by kind with counts, then the events, newest first', () => {
  show([
    event('launched', 50), event('merged', 5), event('failed', 30, { text: 'A1 failed: timeout; escalated from sonnet to opus (escalation 1)' }),
    event('merged', 10), event('launched', 40), event('merged', 20), event('launched', 45), event('merged', 15),
  ]);
  expect(screen.getByTestId('since-summary').textContent).toBe(`4 merged · 3 launched · 1 failed since ${localTime(NOW - DAY)} (the last 24 hours)`);
  expect(lines().map(li => within(li).getByRole('time').textContent)).toEqual(['5 min ago', '10 min ago', '15 min ago', '20 min ago', '30 min ago', '40 min ago', '45 min ago', '50 min ago']);
  expect(lines()[4].textContent).toContain('A1 failed: timeout; escalated from sonnet to opus (escalation 1)');
});

test('every kind of A0.3 is counted in words, and a kind this page does not know by its name', () => {
  show([event('pr', 1), event('pr', 2), event('answered', 3), event('latched', 4, { issue: null, package: null }), event('reviewed', 5), event('merged', 6)]);
  expect(screen.getByTestId('since-summary').textContent).toMatch(/^1 merged · 2 PRs opened · 1 answered · 1 latched · 1 reviewed since /);
});

test(`${SHOWN} events are shown and the rest are behind a button`, () => {
  expect(SHOWN).toBe(10);
  show(Array.from({ length: 13 }, (_, i) => event('merged', i + 1, { issue: 100 + i, package: `P${i}`, text: `P${i} merged` })));
  expect(lines().length).toBe(10);
  expect(lines()[9].textContent).toContain('P9 merged');
  fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
  expect(lines().length).toBe(13);
  expect(lines()[12].textContent).toContain('P12 merged');
  expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBe(null);
});

test('with no mark kept, the window starts 24 hours ago, and opening the page does not move it', () => {
  render(<Page />);
  expect(sinceOf()).toBe(new Date(NOW - DAY).toISOString());
  expect(localStorage.getItem(SEEN_KEY)).toBe(null);
  cleanup();
  vi.setSystemTime(NOW + 60 * MIN);
  render(<Page />);
  expect(sinceOf()).toBe(new Date(NOW + 60 * MIN - DAY).toISOString());
  expect(localStorage.getItem(SEEN_KEY)).toBe(null);
});

test('Mark as seen moves the window, and a reload keeps it', () => {
  const events = [event('merged', 5)];
  render(<Page events={events} />);
  expect(lines().length).toBe(1);
  vi.setSystemTime(NOW + 2 * MIN);
  fireEvent.click(screen.getByRole('button', { name: 'Mark as seen' }));
  const marked = new Date(NOW + 2 * MIN).toISOString();
  expect(sinceOf()).toBe(marked);
  expect(localStorage.getItem(SEEN_KEY)).toBe(marked);
  expect(screen.getByTestId('since-summary').textContent).toBe(`Nothing changed since ${localTime(marked)}`);
  // A reload: the page is built again, an hour later.
  cleanup();
  vi.setSystemTime(NOW + 60 * MIN);
  render(<Page events={events} />);
  expect(sinceOf()).toBe(marked);
  expect(screen.getByTestId('since-summary').textContent).toBe(`Nothing changed since ${localTime(marked)}`);
});

test('storage that throws gives the 24-hour window and no error', () => {
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('The operation is insecure.', 'SecurityError'); });
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('The operation is insecure.', 'SecurityError'); });
  render(<Page events={[event('merged', 5)]} />);
  expect(read).toHaveBeenCalled();
  expect(sinceOf()).toBe(new Date(NOW - DAY).toISOString());
  expect(screen.queryByRole('alert')).toBe(null);
  // Pressed, the window moves on this page, and the page says it is not kept.
  vi.setSystemTime(NOW + 2 * MIN);
  fireEvent.click(screen.getByRole('button', { name: 'Mark as seen' }));
  expect(write).toHaveBeenCalled();
  expect(sinceOf()).toBe(new Date(NOW + 2 * MIN).toISOString());
  expect(screen.getByText('This browser did not keep the mark: a reload shows the last 24 hours.')).toBeTruthy();
  // A reload: 24 hours again.
  cleanup();
  render(<Page />);
  expect(sinceOf()).toBe(new Date(NOW + 2 * MIN - DAY).toISOString());
});

test('no localStorage at all gives the 24-hour window and no error', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
  expect(seenWindow(NOW)).toEqual({ since: NOW - DAY, marked: false });
});

test('a kept mark that is not a time, or is ahead of now, gives the 24-hour window', () => {
  localStorage.setItem(SEEN_KEY, 'yesterday');
  expect(seenWindow(NOW)).toEqual({ since: NOW - DAY, marked: false });
  localStorage.setItem(SEEN_KEY, new Date(NOW + 5 * MIN).toISOString());
  expect(seenWindow(NOW)).toEqual({ since: NOW - DAY, marked: false });
  localStorage.setItem(SEEN_KEY, ago(90));
  expect(seenWindow(NOW)).toEqual({ since: NOW - 90 * MIN, marked: true });
});

test('no event gives "Nothing changed since <time>"', () => {
  show([], { since: NOW - 90 * MIN, marked: true });
  expect(screen.getByTestId('since-summary').textContent).toBe(`Nothing changed since ${localTime(NOW - 90 * MIN)}`);
  expect(screen.queryByRole('list', { name: 'events' })).toBe(null);
  expect(screen.getByRole('button', { name: 'Mark as seen' })).toBeTruthy();
});

test('a fleet whose events were not read is said, and "Nothing changed" is only of the fleets that were', () => {
  show([], { since: NOW - 90 * MIN, marked: true, reads: [{ id: 'web', count: 0, error: null }, { id: 'api', count: 0, error: 'cycle record /s/cycles/x.json is not JSON' }] });
  expect(screen.getByRole('alert').textContent).toBe('api: not read: cycle record /s/cycles/x.json is not JSON');
  expect(screen.getByTestId('since-summary').textContent).toBe(`Nothing changed since ${localTime(NOW - 90 * MIN)} in the fleets that were read`);
});

test("an event's issue links to its tracker; a tracker URL that is not http(s) is text, not a link", () => {
  const packages = {
    web: { fleet: 'web', packages: [row('A1', 81, 'https://tracker.example/acme/host/issues/81'), row('A2', 82, 'javascript:alert(1)'), row('A3', 83, null)] },
    api: { error: 'GET /api/fleets/api/packages: 502' },
  };
  show([event('merged', 1), event('merged', 2, { issue: 82, package: 'A2', text: 'A2 merged' }), event('merged', 3, { issue: 83, package: 'A3', text: 'A3 merged' }), event('merged', 4, { fleet: 'api', issue: 91, package: 'B1', text: 'B1 merged' })], { packages });
  const [linked, unsafe, none, unread] = lines();
  const link = within(linked).getByRole('link', { name: 'issue 81' });
  expect(link.getAttribute('href')).toBe('https://tracker.example/acme/host/issues/81');
  expect(link.getAttribute('rel')).toBe('noreferrer');
  for (const li of [unsafe, none, unread]) expect(within(li).queryByRole('link')).toBe(null);
  expect(unsafe.textContent).toContain('issue 82');
  expect(document.querySelector('[href^="javascript"]')).toBe(null);
});

test('each line has an accessible name, and the fleet dot and name come first', () => {
  show([event('merged', 5, { fleet: 'api', text: 'B1 merged: PR merged', issue: null, package: 'B1' }), event('latched', 200, { issue: null, package: null, text: 'latched: 3 consecutive cycles without movement' })]);
  expect(lines().map(li => li.getAttribute('aria-label'))).toEqual(['api: B1 merged: PR merged, 5 min ago', 'web: latched: 3 consecutive cycles without movement, 3 h ago']);
  expect(lines()[0].firstElementChild.getAttribute('data-fleet-dot')).toBe('purple');
  expect(lines()[0].textContent.startsWith('api')).toBe(true);
});

test('an event whose time does not parse is listed last, with no time', () => {
  show([event('merged', 5), event('launched', 0, { at: 'not a time', text: 'A1 launched on feat/a1' })]);
  expect(lines()[1].getAttribute('aria-label')).toBe('web: A1 launched on feat/a1');
  expect(within(lines()[1]).queryByRole('time')).toBe(null);
});
