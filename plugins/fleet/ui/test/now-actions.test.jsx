import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App, { REFRESH_MS } from '../src/App.jsx';

// A1.3: the buttons on the items of Needs you. A merge item has Merge, the
// recommended one, and Open PR; a ci-red item Send back to worker, recommended,
// and Rerun failed checks; a stalled item Run cycle and Open worker; an unread
// BLOCKER.md Open worker and no Run cycle. Each goes through a confirm dialog;
// after a run the packages are read with refresh=1. A peer's or a drop fleet's
// item, and a Gitea PR's, has links and no button.

const TOKEN = 'b'.repeat(64);
const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const WEB = { id: 'web', peer: false, repo: 'acme/host', epic: 1, color: 'teal', targets: ['acme/api'], workers: { a: 'local' } };
const PEER = { id: 'far', peer: true, repo: 'acme/far', epic: 7, color: 'slate' };
const DROP = { id: 'lab', peer: true, drop: true, repo: 'acme/lab', epic: 9, color: 'gold', host: 'lab.example', at: '2026-12-18T11:55:00.000Z', targets: ['acme/lab'], workers: { z: 'local' } };

const row = (id, issue, over = {}) => ({
  id, issue, title: `${id} title`, url: `https://tracker.example/acme/host/issues/${issue}`, state: 'OPEN', status: 'cell:awaiting-review', worker: 'a',
  problems: [], pr: null, stamp: null, merged: false, session: false, lastActivity: { kind: 'pr', text: 'opened', at: '2026-12-18T09:00:00.000Z' },
  alarms: [], package: true, deps: [], depsMerged: true, launchable: false, ...over,
});
const HEAD_60 = '6'.repeat(40);
const HEAD_50 = '5'.repeat(40);
const pr = (number, head, ci, over = {}) => ({
  repo: 'acme/api', number, head, state: 'OPEN', isDraft: false, url: `https://example.invalid/acme/api/pull/${number}`, base: 'main', ci, ready: true, ...over,
});
const RED = { state: 'FAILURE', pass: 2, fail: 1, pending: 0 };
const GREEN = { state: 'SUCCESS', pass: 3, fail: 0, pending: 0 };

const config = (forges = undefined) => ({ file: '/fixture/web.json', raw: forges ? { forges } : {}, loaded: { wipCap: 2, sessionTimeoutMinutes: 120, targets: [{ repo: 'acme/api', defaultBranch: 'main', autoMerge: false }] } });
const fleetAnswers = (rows, sessions = [], extra = {}) => ({
  packages: { fleet: 'web', fetchedAt: 'x', edges: [], lock: { held: false }, packages: rows },
  sessions: { latched: null, dispatches: {}, sessions },
  config: config(),
  blockers: { blockers: [] },
  cycles: { cycles: [] },
  ...extra,
});
const closedSession = (id, issue, attempt = 1) => ({ id, issue, worker: 'a', attempt, status: 'closed', outcome: 'failed', alive: false });

let server;
function base(rows, sessions, extra) {
  return {
    fleets: [WEB],
    inbox: { items: [], fleets: [{ id: 'web', count: 0, lock: { held: false }, error: null }] },
    activity: { events: [], fleets: [{ id: 'web', count: 0, error: null }] },
    web: fleetAnswers(rows, sessions, extra),
    // What a POST to an action answers, by action name: a function of the body.
    post: {},
  };
}

const json = (status, body) => new Response(JSON.stringify(body), { status });
const answer = v => (v === undefined ? json(404, { error: 'not found' }) : json(200, v));
function routes(url, init) {
  const path = url.split('?')[0];
  if (init && init.method === 'POST') {
    const m = /^\/api\/fleets\/([^/]+)\/actions\/([^/]+)$/.exec(path);
    const handler = m && server.post[m[2]];
    return handler ? handler(JSON.parse(init.body), m[1]) : json(404, { error: 'no route' });
  }
  if (path === '/api/fleets') return json(200, { fleets: server.fleets });
  if (path === '/api/fleet-status') return json(200, { fleets: Object.fromEntries(server.fleets.map(f => [f.id, { closed: false, error: null }])) });
  if (path === '/api/inbox') return answer(server.inbox);
  if (path === '/api/activity') return answer(server.activity);
  const m = /^\/api\/fleets\/([^/]+)\/(packages|sessions|config|blockers|cycles)$/.exec(path);
  if (m) return answer(server[m[1]] && server[m[1]][m[2]]);
  return json(404, { error: 'not found' });
}
const ran = (exit = 0, more = {}) => ({ args: ['gh'], exit, signal: null, timedOut: false, truncated: false, report: null, stdoutTail: 'done\n', stderrTail: '', ...more });

let fetchMock;
const posts = () => fetchMock.mock.calls.filter(([, init]) => init && init.method === 'POST');
const inboxReads = () => fetchMock.mock.calls.map(c => c[0]).filter(p => p === '/api/inbox');
const packageReads = () => fetchMock.mock.calls.map(c => c[0]).filter(p => /^\/api\/fleets\/web\/packages/.test(p));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => 'visible');
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async (url, init) => routes(url, init));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

const open = () => {
  window.history.replaceState(null, '', '#view=now');
  return render(<App />);
};
const needs = async count => {
  const region = await screen.findByRole('region', { name: /^Needs you/ });
  await within(region).findByRole('heading', { name: `Needs you (${count})` });
  return region;
};
const item = (region, kind) => within(region).getAllByRole('listitem').find(li => li.getAttribute('data-kind') === kind);
// The text of the buttons of an item's actions group, in order.
const names = el => [...within(el).getByRole('group', { name: /^Actions of / }).children].map(b => b.textContent);
const dialog = () => screen.findByRole('dialog');
const dialogGone = () => vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

const redAndGreen = () => base(
  [
    row('P2.3', 6, { pr: pr(60, HEAD_60, GREEN), stamp: { suite: 'wf_1', sha: HEAD_60, current: true } }),
    row('P2.2', 5, { pr: pr(50, HEAD_50, RED) }),
  ],
  [closedSession('P2.2', 5)],
);

test('a merge item has Merge, the recommended one, first and then Open PR; the dialog names the PR, head, checks and stamp', async () => {
  server = redAndGreen();
  open();
  const region = await needs(2);
  const merge = item(region, 'merge');
  const buttons = within(within(merge).getByRole('group', { name: 'Actions of P2.3' })).getAllByRole('button');
  expect(buttons.map(b => b.textContent)).toEqual(['Merge']);
  expect(within(merge).getByRole('link', { name: 'Open PR' }).getAttribute('href')).toBe('https://example.invalid/acme/api/pull/60');
  // Merge is first in its group, Open PR follows it.
  const group = within(merge).getByRole('group', { name: 'Actions of P2.3' });
  expect(group.firstElementChild.textContent).toBe('Merge');
  expect(group.lastElementChild.textContent).toBe('Open PR');

  fireEvent.click(buttons[0]);
  const d = await dialog();
  expect(within(d).getByText(/^Merge acme\/api#60 on fleet web\?/)).toBeTruthy();
  const facts = within(d).getByLabelText('Pull request');
  expect(facts.textContent).toContain('acme/api#60');
  expect(facts.textContent).toContain(HEAD_60);
  expect(facts.textContent).toContain('SUCCESS (3 pass, 0 fail, 0 pending)');
  expect(facts.textContent).toContain('VERIFIED stamp current (wf_1)');
});

test('a ci-red item has Send back to worker, recommended, first, and Rerun failed checks; Send back is disabled with no note', async () => {
  server = redAndGreen();
  open();
  const region = await needs(2);
  const red = item(region, 'ci-red');
  expect(names(red)).toEqual(['Send back to worker', 'Rerun failed checks']);
  // The link to the PR stays.
  expect(within(red).getByRole('link', { name: 'PR #50' })).toBeTruthy();

  fireEvent.click(within(red).getByRole('button', { name: 'Send back to worker' }));
  const d = await dialog();
  const submit = within(d).getByRole('button', { name: 'Send back' });
  expect(submit.disabled).toBe(true);
  fireEvent.change(within(d).getByRole('textbox', { name: /Note/ }), { target: { value: '   ' } });
  expect(within(d).getByRole('button', { name: 'Send back' }).disabled).toBe(true);
  fireEvent.change(within(d).getByRole('textbox', { name: /Note/ }), { target: { value: 'fix the flaky import' } });
  expect(within(d).getByRole('button', { name: 'Send back' }).disabled).toBe(false);
  expect(posts()).toHaveLength(0);
});

test('a stalled item has Run cycle and Open worker; an unread BLOCKER.md has Open worker and no Run cycle', async () => {
  server = base(
    [
      row('W1', 14, { status: 'cell:active', lastActivity: { kind: 'label', text: 'labeled', at: '2026-12-18T11:00:00.000Z' } }),
      row('W2', 15, { status: 'cell:active', lastActivity: { kind: 'label', text: 'labeled', at: '2026-12-18T10:00:00.000Z' } }),
    ],
    [closedSession('W1', 14), closedSession('W2', 15)],
    { blockers: { blockers: [{ issue: 14, package: 'W1', path: '/fixture/BLOCKER.md', recognized: false, text: '# BLOCKER: W1\n' }] } },
  );
  open();
  const region = await needs(2);
  expect(names(item(region, 'stalled'))).toEqual(['Run cycle', 'Open worker']);
  expect(names(item(region, 'blocker-unread'))).toEqual(['Open worker']);
});

test('Merge sends the issue and the head seen, reads the packages fresh when the dialog closes, and the item leaves', async () => {
  server = redAndGreen();
  server.post.merge = () => json(200, ran(0, { stdoutTail: 'merged\n' }));
  open();
  const region = await needs(2);
  fireEvent.click(within(item(region, 'merge')).getByRole('button', { name: 'Merge' }));
  const d = await dialog();
  // The shell reads the packages on its own timer; only the Now view reads the inbox.
  const before = inboxReads().length;
  fireEvent.click(within(d).getByRole('button', { name: 'Merge' }));
  await within(d).findByRole('region', { name: 'Result' });
  expect(posts().map(([path, init]) => [path, JSON.parse(init.body)])).toEqual([['/api/fleets/web/actions/merge', { issue: 6, head: HEAD_60 }]]);
  // The dialog stays up with its result: nothing is read until it is closed, timer included.
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
  expect(inboxReads()).toHaveLength(before);
  expect(screen.getByRole('dialog')).toBeTruthy();

  server.web.packages = { ...server.web.packages, packages: [row('P2.3', 6, { state: 'CLOSED', status: 'cell:merged', merged: true, pr: pr(60, HEAD_60, GREEN, { state: 'MERGED' }) }), server.web.packages.packages[1]] };
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  await vi.waitFor(() => expect(packageReads().at(-1)).toBe('/api/fleets/web/packages?refresh=1'));
  await within(region).findByRole('heading', { name: 'Needs you (1)' });
  expect(item(region, 'merge')).toBeUndefined();
});

test('a head that moved: the dialog shows the server reason, nothing merged, and the item is read again', async () => {
  server = redAndGreen();
  const reason = `acme/api#60 is at ${'7'.repeat(7)}, not ${'6'.repeat(7)}; it moved since you looked, so nothing was done`;
  server.post.merge = () => json(409, { error: reason });
  open();
  const region = await needs(2);
  fireEvent.click(within(item(region, 'merge')).getByRole('button', { name: 'Merge' }));
  const d = await dialog();
  fireEvent.click(within(d).getByRole('button', { name: 'Merge' }));
  expect((await within(d).findByRole('alert')).textContent).toContain(reason);
  expect(posts()).toHaveLength(1);

  // The PR is now at another head: the item is read again and offers that head.
  const moved = '7'.repeat(40);
  server.web.packages = { ...server.web.packages, packages: [row('P2.3', 6, { pr: pr(60, moved, { state: 'PENDING', pass: 2, fail: 0, pending: 1 }) }), server.web.packages.packages[1]] };
  fireEvent.click(within(d).getByRole('button', { name: 'Close' }));
  await vi.waitFor(() => expect(packageReads().at(-1)).toBe('/api/fleets/web/packages?refresh=1'));
  await within(region).findByRole('heading', { name: 'Needs you (1)' });
  expect(item(region, 'merge')).toBeUndefined();
});

test('Send back posts the note at the head seen; the item then says it was sent back until its head changes', async () => {
  server = redAndGreen();
  server.post['send-back'] = () => json(200, ran(0, { stdoutTail: 'commented on acme/api#50; P2.2 goes back to its worker at the next cycle, which this does not start' }));
  open();
  const region = await needs(2);
  fireEvent.click(within(item(region, 'ci-red')).getByRole('button', { name: 'Send back to worker' }));
  const d = await dialog();
  fireEvent.change(within(d).getByRole('textbox', { name: /Note/ }), { target: { value: 'fix the flaky import' } });
  fireEvent.click(within(d).getByRole('button', { name: 'Send back' }));
  await within(d).findByRole('region', { name: 'Result' });
  expect(JSON.parse(posts()[0][1].body)).toEqual({ issue: 5, head: HEAD_50, note: 'fix the flaky import' });
  fireEvent.click(within(d).getByRole('button', { name: 'Close' }));

  await vi.waitFor(() => expect(within(item(region, 'ci-red')).getByText('sent back, waits for the next cycle')).toBeTruthy());
  expect(within(item(region, 'ci-red')).queryByRole('button')).toBeNull();
  expect(within(item(region, 'ci-red')).getByRole('link', { name: 'PR #50' })).toBeTruthy();

  // A new head: the item offers its buttons again.
  const next = '4'.repeat(40);
  server.web.packages = { ...server.web.packages, packages: [server.web.packages.packages[0], row('P2.2', 5, { pr: pr(50, next, RED) })] };
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
  await vi.waitFor(() => expect(within(item(region, 'ci-red')).getByRole('button', { name: 'Send back to worker' })).toBeTruthy());
  expect(within(item(region, 'ci-red')).queryByText('sent back, waits for the next cycle')).toBeNull();
});

test('a send back stays sent back across reads until a new session starts', async () => {
  server = redAndGreen();
  server.post['send-back'] = () => json(200, ran(0));
  open();
  const region = await needs(2);
  fireEvent.click(within(item(region, 'ci-red')).getByRole('button', { name: 'Send back to worker' }));
  const d = await dialog();
  fireEvent.change(within(d).getByRole('textbox', { name: /Note/ }), { target: { value: 'again' } });
  fireEvent.click(within(d).getByRole('button', { name: 'Send back' }));
  await within(d).findByRole('region', { name: 'Result' });
  fireEvent.click(within(d).getByRole('button', { name: 'Close' }));
  await vi.waitFor(() => expect(within(item(region, 'ci-red')).getByText('sent back, waits for the next cycle')).toBeTruthy());
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
  expect(within(item(region, 'ci-red')).getByText('sent back, waits for the next cycle')).toBeTruthy();

  // The cycle launched the worker again and it stopped: a second attempt, same head.
  server.web.sessions = { ...server.web.sessions, sessions: [closedSession('P2.2', 5, 2)] };
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
  await vi.waitFor(() => expect(within(item(region, 'ci-red')).getByRole('button', { name: 'Send back to worker' })).toBeTruthy());
});

test('Rerun failed checks sends the issue and head and shows the result', async () => {
  server = redAndGreen();
  server.post['rerun-checks'] = () => json(200, ran(0, { stdoutTail: 'ci (run 9): rerun requested' }));
  open();
  const region = await needs(2);
  fireEvent.click(within(item(region, 'ci-red')).getByRole('button', { name: 'Rerun failed checks' }));
  const d = await dialog();
  fireEvent.click(within(d).getByRole('button', { name: 'Rerun failed checks' }));
  const result = await within(d).findByRole('region', { name: 'Result' });
  expect(result.textContent).toContain('ci (run 9): rerun requested');
  expect(posts().map(([path, init]) => [path, JSON.parse(init.body)])).toEqual([['/api/fleets/web/actions/rerun-checks', { issue: 5, head: HEAD_50 }]]);
});

test('a drop fleet\'s and a peer\'s items have links and no button; so does a PR on Gitea', async () => {
  const mine = redAndGreen();
  const gitea = row('G1', 8, { pr: pr(80, '8'.repeat(40), GREEN, { repo: 'acme/gitea-api', url: 'https://gitea.example/acme/gitea-api/pulls/80' }) });
  server = {
    ...mine,
    fleets: [WEB, PEER, DROP],
    inbox: { items: [], fleets: ['web', 'far', 'lab'].map(id => ({ id, count: 0, lock: null, error: null })) },
    activity: { events: [], fleets: ['web', 'far', 'lab'].map(id => ({ id, count: 0, error: null })) },
    web: {
      ...mine.web,
      packages: { ...mine.web.packages, packages: [gitea] },
      sessions: { latched: null, dispatches: {}, sessions: [] },
      config: { ...config({ 'acme/gitea-api': { type: 'gitea', url: 'https://gitea.example' } }), loaded: { wipCap: 2, sessionTimeoutMinutes: 120, targets: [{ repo: 'acme/gitea-api', defaultBranch: 'main', autoMerge: false }] } },
    },
    far: { packages: { fleet: 'far', fetchedAt: 'x', edges: [], packages: [row('F1', 1, { pr: pr(10, 'a'.repeat(40), GREEN) })] } },
    lab: {
      packages: { fleet: 'lab', fetchedAt: 'x', edges: [], packages: [row('L1', 2, { pr: pr(20, 'b'.repeat(40), RED) })] },
      sessions: { latched: null, dispatches: {}, sessions: [closedSession('L1', 2)] },
      cycles: { cycles: [] },
    },
  };
  open();
  const region = await screen.findByRole('region', { name: /^Needs you/ });
  await vi.waitFor(() => expect(within(region).getAllByRole('listitem').filter(li => li.hasAttribute('data-kind')).length).toBeGreaterThan(0));
  const all = within(region).getAllByRole('listitem').filter(li => li.hasAttribute('data-kind'));
  expect(all.map(li => li.getAttribute('data-fleet')).sort()).toEqual(['lab', 'web']);
  for (const li of all) {
    expect(within(li).queryAllByRole('button')).toEqual([]);
    expect(within(li).getAllByRole('link').some(a => /^PR #/.test(a.textContent))).toBe(true);
  }
});
