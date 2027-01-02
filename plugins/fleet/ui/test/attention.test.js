import { expect, test } from 'vitest';
import { attention, KINDS } from '../src/attention.js';
import five from './fixtures/attention/five-cases.json';

// What needs the operator (A0.2): each rule of ui/src/attention.js, from the
// GET /api/inbox answer and the package rows. No React, no request.

const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const ago = minutes => new Date(NOW - minutes * 60000).toISOString();

const fleet = (over = {}) => ({ id: 'f', peer: false, repo: 'acme/host', epic: 1, targets: ['acme/web'], workers: { a: 'local', x: 'external' }, ...over });
const config = (target = {}) => ({
  file: '/fixture/f.json', raw: {},
  loaded: { workers: { a: { mode: 'local' }, x: { mode: 'external' } }, targets: [{ repo: 'acme/web', defaultBranch: 'main', autoMerge: false, ...target }] },
});
const PASS = { state: 'SUCCESS', pass: 5, fail: 0, pending: 0 };
const RED = { state: 'FAILURE', pass: 4, fail: 1, pending: 0 };
const RUN = { state: 'PENDING', pass: 1, fail: 0, pending: 4 };
const pr = (ci, over = {}) => ({
  repo: 'acme/web', number: 9, head: 'a'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/pr/9',
  base: 'main', ci, ready: true, ...over,
});
const STAMP = { suite: 's', sha: 'a'.repeat(40), current: true };
// A row in the shape GET /api/fleets/:id/packages returns (src/ui/model.js, A0.1).
const row = (over = {}) => ({
  id: 'P1', issue: 1, title: 'P1 title', url: 'https://github.com/acme/host/issues/1', state: 'OPEN', status: 'cell:awaiting-review',
  worker: 'a', branch: 'feat/p1', problems: [], pr: null, stamp: STAMP, merged: false, session: false,
  lastActivity: { kind: 'pr', text: 'PR #9 opened', at: ago(600) }, alarms: [], package: true, deps: [], depsMerged: true, launchable: false, ...over,
});
const session = (over = {}) => ({ id: 'P1', issue: 1, worker: 'a', status: 'closed', outcome: 'pr', pid: 1, alive: false, ...over });
// An inbox item as GET /api/inbox lists it (src/ui/routes/inbox.js).
const inboxItem = (over = {}) => ({
  id: 'ask:P1-a', source: 'blocker', decisionId: 'P1-a', issue: 1, package: 'P1', title: 'P1 title', url: 'https://github.com/acme/host/issues/1',
  gate: false, since: ago(300), question: 'Which of the two?', options: [], fleet: 'f', readOnly: false, raisedAt: ago(300), ...over,
});
const LATCH = inboxItem({ id: 'latched', source: 'latch', decisionId: 'latched', issue: null, package: null, title: null, url: null, question: 'The fleet is latched.', raisedAt: ago(10) });

// One local fleet `f`, every read answered: its rows, inbox items, session
// records (live) and BLOCKER.md entries (files). over replaces a whole input.
function one({ rows = [], items = [], live = [], files = [], target = {}, ...over } = {}) {
  return {
    fleets: [fleet()],
    inbox: { items, fleets: [{ id: 'f', count: items.length, lock: null, error: null }] },
    packages: { f: { fleet: 'f', packages: rows, edges: [] } },
    sessions: { f: { sessions: live } },
    configs: { f: config(target) },
    blockers: { f: { blockers: files } },
    now: NOW,
    ...over,
  };
}
const kinds = input => attention(input).items.map(i => i.kind);
const ITEM_KEYS = ['fleet', 'issue', 'item', 'key', 'kind', 'level', 'package', 'pr', 'readOnly', 'reason', 'title'];

test('the kinds, in order', () => {
  expect(KINDS).toEqual(['latched', 'decide', 'blocker-unread', 'ci-red', 'merge', 'checks-unknown', 'stalled']);
});

test('each row of the table in #559 gives an item that names its action, and a PR in CI gives none', () => {
  const { items, unread } = attention({ ...five, now: Date.parse(five.now) });
  expect(unread).toEqual([]);
  expect(items.map(i => [i.kind, i.package])).toEqual([
    ['latched', null],
    ['decide', 'W1.1'],
    ['blocker-unread', 'W1.4'],
    ['ci-red', 'W1.3'],
    ['merge', 'W1.2'],
  ]);
  for (const i of items) {
    expect(Object.keys(i).sort()).toEqual(ITEM_KEYS);
    expect(i.fleet).toBe('web');
    expect(i.readOnly).toBe(false);
    expect(typeof i.reason).toBe('string');
    expect(i.reason.length).toBeGreaterThan(0);
  }
  expect(new Set(items.map(i => i.key)).size).toBe(items.length);
  const by = Object.fromEntries(items.map(i => [i.kind, i]));
  // The inbox items are carried unchanged, for the unblock wizard.
  expect(by.latched.item).toBe(five.inbox.items[0]);
  expect(by.latched.reason).toMatch(/latched/);
  expect(by.decide.item).toBe(five.inbox.items[1]);
  expect(by.decide.reason).toBe('W1.1 is open without agent-ready.');
  expect(by['blocker-unread']).toMatchObject({ issue: 14, title: 'W1.4 label types', item: null, pr: null });
  expect(by['blocker-unread'].reason).toMatch(/BLOCKER\.md/);
  expect(by['blocker-unread'].reason).toContain('/fixture/worktrees/web-w1-4/BLOCKER.md');
  expect(by['ci-red']).toMatchObject({ issue: 13, item: null, pr: { repo: 'acme/web', number: 43 } });
  expect(by['ci-red'].reason).toMatch(/1 check failed/);
  expect(by.merge).toMatchObject({ issue: 12, item: null, pr: { repo: 'acme/web', number: 42 } });
  expect(by.merge.reason).toMatch(/checks pass/);
});

test('latched: the inbox item of source latch', () => {
  const [i] = attention(one({ items: [LATCH] })).items;
  expect(i).toMatchObject({ key: 'f/latched', fleet: 'f', kind: 'latched', level: 'error', issue: null, package: null, pr: null, readOnly: false, reason: 'The fleet is latched.' });
  expect(i.item).toBe(LATCH);
});

test('decide: every other inbox item, the item unchanged; several of one package stay separate', () => {
  const a = inboxItem();
  const b = inboxItem({ id: 'ask:P1-b', decisionId: 'P1-b', raisedAt: ago(200) });
  const alarm = inboxItem({ id: 'alarm:escalation-cap', source: 'alarm', issue: null, package: null, title: null, raisedAt: ago(100) });
  const { items } = attention(one({ items: [a, b, alarm], rows: [row({ status: 'cell:blocked' })] }));
  expect(items.map(i => [i.kind, i.key])).toEqual([['decide', 'f/ask:P1-a'], ['decide', 'f/ask:P1-b'], ['decide', 'f/alarm:escalation-cap']]);
  expect(items[0].item).toBe(a);
  expect(items[1].item).toBe(b);
  expect(items[0]).toMatchObject({ level: 'warning', issue: 1, package: 'P1', title: 'P1 title', reason: 'Which of the two?' });
});

test('blocker-unread: a BLOCKER.md fleet does not recognize; a recognized one gives none', () => {
  const rows = [row({ status: 'cell:active', lastActivity: { kind: 'label', text: 'x', at: ago(5) } })];
  const unread = { issue: 1, package: 'P1', path: '/w/BLOCKER.md', recognized: false, text: 'no header' };
  const [i, ...rest] = attention(one({ rows, files: [unread] })).items;
  expect(rest).toEqual([]);
  expect(i).toMatchObject({ key: 'f/blocker-unread:1', kind: 'blocker-unread', level: 'warning', issue: 1, package: 'P1', title: 'P1 title', item: null });
  expect(kinds(one({ rows, files: [{ ...unread, recognized: true }] }))).toEqual([]);
});

test('blocker-unread: none for a merged package, open issue or closed; kept for an open unmerged one and for no row', () => {
  const unread = { issue: 1, package: 'P1', path: '/w/BLOCKER.md', recognized: false, text: 'no header' };
  const files = [unread];
  expect(kinds(one({ rows: [row({ state: 'OPEN', merged: true })], files }))).toEqual([]);
  expect(kinds(one({ rows: [row({ state: 'OPEN', status: 'cell:merged' })], files }))).toEqual([]);
  expect(kinds(one({ rows: [row({ state: 'CLOSED' })], files }))).toEqual([]);
  expect(kinds(one({ rows: [row({ state: 'OPEN', merged: false })], files }))).toEqual(['blocker-unread']);
  expect(kinds(one({ rows: [], files }))).toEqual(['blocker-unread']);
});

test('ci-red: an open ready PR with a failed check and no live session', () => {
  const rows = [row({ pr: pr(RED) })];
  const [i] = attention(one({ rows, live: [session()] })).items;
  expect(i).toMatchObject({ key: 'f/ci-red:1', kind: 'ci-red', level: 'warning', issue: 1, package: 'P1', title: 'P1 title', item: null, readOnly: false });
  expect(i.pr).toBe(rows[0].pr);
  // Its worker is on it: nobody else is needed yet.
  expect(kinds(one({ rows, live: [session({ status: 'running', alive: true })] }))).toEqual([]);
  // A check that failed while others still run is red already.
  expect(kinds(one({ rows: [row({ pr: pr({ state: 'PENDING', pass: 1, fail: 1, pending: 2 }) })] }))).toEqual(['ci-red']);
});

test('merge: an open ready PR, all green, on the target\'s base branch, with no live session', () => {
  const rows = [row({ pr: pr(PASS) })];
  const [i] = attention(one({ rows })).items;
  expect(i).toMatchObject({ key: 'f/merge:1', kind: 'merge', level: 'info', issue: 1, reason: 'checks pass' });
  expect(i.pr).toBe(rows[0].pr);
  expect(kinds(one({ rows, live: [session({ status: 'running', alive: true })] }))).toEqual([]);
  // A review by a person or a lab comes first.
  expect(kinds(one({ rows: [row({ pr: pr(PASS), status: 'cell:awaiting-reviewer' })] }))).toEqual([]);
  expect(kinds(one({ rows: [row({ pr: pr(PASS), status: 'cell:awaiting-lab' })] }))).toEqual([]);
  // SUCCESS with a check still to run is not all green.
  expect(kinds(one({ rows: [row({ pr: pr({ state: 'SUCCESS', pass: 4, fail: 0, pending: 1 }) })] }))).toEqual([]);
  // The base is the integration branch when the target names one.
  expect(kinds(one({ rows: [row({ pr: pr(PASS, { base: 'integration' }) })], target: { integrationBranch: 'integration' } }))).toEqual(['merge']);
  expect(kinds(one({ rows, target: { integrationBranch: 'integration' } }))).toEqual([]);
});

test('merge: a PR whose stamp is absent or stale is still listed, and the reason says so', () => {
  const absent = attention(one({ rows: [row({ pr: pr(PASS), stamp: null })] })).items;
  expect(absent.map(i => i.kind)).toEqual(['merge']);
  expect(absent[0].reason).toBe('checks pass; no VERIFIED stamp');
  const stale = attention(one({ rows: [row({ pr: pr(PASS), stamp: { suite: 's', sha: 'b'.repeat(40), current: false } })] })).items;
  expect(stale.map(i => i.kind)).toEqual(['merge']);
  expect(stale[0].reason).toBe('checks pass; the VERIFIED stamp names an older commit');
});

test('merge on a target with autoMerge: left out for 60 minutes, then listed as not merged by the cycle', () => {
  const target = { integrationBranch: 'integration', autoMerge: true };
  const at = minutes => [row({ pr: pr(PASS, { base: 'integration' }), lastActivity: { kind: 'pr', text: 'x', at: ago(minutes) } })];
  expect(kinds(one({ rows: at(59), target }))).toEqual([]);
  const late = attention(one({ rows: at(61), target })).items;
  expect(late.map(i => i.kind)).toEqual(['merge']);
  expect(late[0].reason).toBe('the cycle has not merged it');
  // Without autoMerge a person merges it, however new it is.
  expect(kinds(one({ rows: at(1), target: { integrationBranch: 'integration' } }))).toEqual(['merge']);
});

test('checks-unknown: an open ready PR with ci null in cell:awaiting-review is a link', () => {
  const rows = [row({ pr: pr(null) })];
  const [i] = attention(one({ rows })).items;
  expect(i).toMatchObject({ key: 'f/checks-unknown:1', kind: 'checks-unknown', level: 'info', reason: 'checks not known here' });
  expect(i.pr.url).toBe('https://example.invalid/pr/9');
  expect(kinds(one({ rows, live: [session({ status: 'running', alive: true })] }))).toEqual([]);
  expect(kinds(one({ rows: [row({ pr: pr(null), status: 'cell:awaiting-reviewer' })] }))).toEqual([]);
});

test('stalled: cell:active, no open ready PR, a local worker, no live session, quiet for over 30 minutes', () => {
  const active = (minutes, over = {}) => [row({ status: 'cell:active', lastActivity: { kind: 'label', text: 'x', at: ago(minutes) }, ...over })];
  const [i] = attention(one({ rows: active(31), live: [session({ outcome: 'failed' })] })).items;
  expect(i).toMatchObject({ key: 'f/stalled:1', kind: 'stalled', level: 'warning', issue: 1, package: 'P1', pr: null, item: null });
  expect(kinds(one({ rows: active(29) }))).toEqual([]);
  expect(kinds(one({ rows: active(31), live: [session({ status: 'running', alive: true })] }))).toEqual([]);
  // A [WIP] PR is not a ready one: the package is still stalled.
  expect(kinds(one({ rows: active(31, { pr: pr(RUN, { ready: false }) }) }))).toEqual(['stalled']);
  // When it last moved is not known: not known to be stalled.
  expect(kinds(one({ rows: active(31, { lastActivity: null }) }))).toEqual([]);
});

test('a package that is parked and has a red PR gives one item, decide', () => {
  const ask = inboxItem();
  const { items } = attention(one({ items: [ask], rows: [row({ status: 'cell:blocked', pr: pr(RED) })], live: [session({ status: 'parked' })] }));
  expect(items.map(i => i.kind)).toEqual(['decide']);
  expect(items[0].item).toBe(ask);
});

test('a package with a red PR and no session gives ci-red and not stalled', () => {
  expect(kinds(one({ rows: [row({ status: 'cell:active', pr: pr(RED), lastActivity: { kind: 'pr', text: 'x', at: ago(600) } })] }))).toEqual(['ci-red']);
});

test('one kind per package: an unread BLOCKER.md comes before its red PR', () => {
  const b = { issue: 1, package: 'P1', path: '/w/BLOCKER.md', recognized: false, text: 'x' };
  expect(kinds(one({ rows: [row({ status: 'cell:active', pr: pr(RED) })], files: [b] }))).toEqual(['blocker-unread']);
});

test('order: a latch before a decision; of two decisions the older first, one with no time last', () => {
  const young = inboxItem({ id: 'ask:young', issue: 2, raisedAt: ago(10) });
  const old = inboxItem({ id: 'ask:old', issue: 3, raisedAt: ago(500) });
  const none = inboxItem({ id: 'held:4', source: 'held', issue: 4, raisedAt: null });
  const { items } = attention(one({ items: [none, young, old, LATCH] }));
  expect(items.map(i => i.key)).toEqual(['f/latched', 'f/ask:old', 'f/ask:young', 'f/held:4']);
});

test('order: the kinds in their order across fleets; inside a kind the oldest last activity first', () => {
  const input = one({
    fleets: [fleet(), fleet({ id: 'g' })],
    rows: [
      row({ id: 'P1', issue: 1, pr: pr(PASS), lastActivity: { kind: 'pr', text: 'x', at: ago(100) } }),
      row({ id: 'P2', issue: 2, pr: pr(PASS, { number: 10 }), lastActivity: null }),
      row({ id: 'P3', issue: 3, pr: pr(RED, { number: 11 }), lastActivity: { kind: 'pr', text: 'x', at: ago(50) } }),
    ],
  });
  input.inbox.fleets.push({ id: 'g', count: 1, lock: null, error: null });
  input.inbox.items.push(inboxItem({ fleet: 'g', id: 'ask:G1-a', issue: 7 }));
  input.packages.g = { fleet: 'g', edges: [], packages: [
    row({ id: 'G2', issue: 8, pr: pr(PASS, { number: 20 }), lastActivity: { kind: 'pr', text: 'x', at: ago(900) } }),
    row({ id: 'G3', issue: 9, pr: pr(RED, { number: 21 }), lastActivity: { kind: 'pr', text: 'x', at: ago(20) } }),
  ] };
  input.sessions.g = { sessions: [] };
  input.configs.g = config();
  input.blockers.g = { blockers: [] };
  expect(attention(input).items.map(i => `${i.fleet}/${i.kind}/${i.package}`)).toEqual([
    'g/decide/P1', 'f/ci-red/P3', 'g/ci-red/G3', 'g/merge/G2', 'f/merge/P1', 'f/merge/P2',
  ]);
});

test('no item: a running check', () => {
  expect(attention(one({ rows: [row({ pr: pr(RUN) })] }))).toEqual({ items: [], unread: [] });
});

test('no item: a draft, a [WIP] PR and a closed PR', () => {
  expect(kinds(one({ rows: [row({ pr: pr(RED, { isDraft: true, ready: false }) })] }))).toEqual([]);
  expect(kinds(one({ rows: [row({ pr: pr(PASS, { isDraft: true, ready: false }) })] }))).toEqual([]);
  expect(kinds(one({ rows: [row({ pr: pr(PASS, { ready: false }) })] }))).toEqual([]);
  expect(kinds(one({ rows: [row({ pr: pr(RED, { state: 'CLOSED' }) })] }))).toEqual([]);
  // A row from before A0.1 has neither ci nor ready, and stays valid.
  const old = pr(PASS);
  delete old.ci;
  delete old.ready;
  expect(kinds(one({ rows: [row({ pr: old })] }))).toEqual([]);
});

test('no item: an external worker\'s package', () => {
  const rows = [row({ status: 'cell:active', worker: 'x', lastActivity: { kind: 'label', text: 'x', at: ago(600) } })];
  expect(kinds(one({ rows }))).toEqual([]);
  expect(kinds(one({ rows: [{ ...rows[0], worker: null }] }))).toEqual([]);
});

test('no item: a held package whose dependencies are open; one whose dependencies merged is a decision', () => {
  const held = inboxItem({ id: 'held:1', source: 'held', raisedAt: null, question: 'P1 is open without agent-ready.' });
  expect(kinds(one({ items: [held], rows: [row({ status: null, depsMerged: false })] }))).toEqual([]);
  expect(kinds(one({ items: [held], rows: [row({ status: null, depsMerged: true })] }))).toEqual(['decide']);
  // Only a held item is dropped that way: a decision on a waiting package stays.
  expect(kinds(one({ items: [inboxItem()], rows: [row({ status: null, depsMerged: false })] }))).toEqual(['decide']);
});

test('no item: a session in retry', () => {
  const rows = [row({ status: 'cell:active', lastActivity: { kind: 'label', text: 'x', at: ago(600) } })];
  expect(kinds(one({ rows, live: [session({ status: 'retry', outcome: null, retry: { why: 'wip-cap' } })] }))).toEqual([]);
});

test('no item: a PR retargeted to another base', () => {
  expect(kinds(one({ rows: [row({ pr: pr(PASS, { base: 'release/1.x' }) })] }))).toEqual([]);
  // A target the config does not list has no known base.
  expect(kinds(one({ rows: [row({ pr: pr(PASS, { repo: 'acme/other' }) })] }))).toEqual([]);
});

test('no item: a closed fleet, and what the inbox holds for a fleet that is not in fleets', () => {
  const input = one({ items: [LATCH, inboxItem()], rows: [row({ pr: pr(RED) })], fleets: [] });
  expect(attention(input)).toEqual({ items: [], unread: [] });
  const other = one({ items: [inboxItem({ fleet: 'gone', id: 'ask:gone' })] });
  expect(attention(other)).toEqual({ items: [], unread: [] });
});

test('no item: a closed package, whatever its PR says', () => {
  expect(kinds(one({ rows: [row({ state: 'CLOSED', merged: true, pr: pr(RED) })] }))).toEqual([]);
});

test('sessions null (a GitHub peer): no ci-red, blocker-unread or stalled item, and no unread entry', () => {
  const peer = { id: 'peer-acme-host-1', peer: true, repo: 'acme/host', epic: 1 };
  const rows = [
    row({ id: 'P1', issue: 1, pr: pr(RED) }),
    row({ id: 'P2', issue: 2, status: 'cell:active', lastActivity: { kind: 'label', text: 'x', at: ago(600) } }),
  ];
  const input = {
    fleets: [peer],
    inbox: { items: [], fleets: [{ id: peer.id, count: 0, lock: null, error: null }] },
    packages: { [peer.id]: { fleet: peer.id, peer: true, packages: rows, edges: [] } },
    sessions: { [peer.id]: null },
    configs: { [peer.id]: null },
    blockers: { [peer.id]: null },
    now: NOW,
  };
  expect(attention(input)).toEqual({ items: [], unread: [] });
  // The same with no sessions, configs or blockers read for any fleet.
  expect(attention({ ...input, sessions: null, configs: null, blockers: null })).toEqual({ items: [], unread: [] });
  // A blockers answer is not used without the sessions it is read from.
  const local = one({ rows: [rows[1]], files: [{ issue: 2, package: 'P2', path: '/w/BLOCKER.md', recognized: false, text: 'x' }], sessions: { f: null } });
  expect(attention(local)).toEqual({ items: [], unread: [] });
  // A peer's PR with checks not known here is still a link, read-only.
  const link = attention({ ...input, packages: { [peer.id]: { packages: [row({ pr: pr(null) })] } } }).items;
  expect(link.map(i => [i.kind, i.readOnly])).toEqual([['checks-unknown', true]]);
});

test('a peer\'s inbox items keep their readOnly', () => {
  const guide = inboxItem({ readOnly: true });
  expect(attention(one({ items: [guide] })).items[0].readOnly).toBe(true);
});

test('a failed read is in unread, and its fleet gives no items', () => {
  const rows = [row({ pr: pr(RED) })];
  const failedInbox = one({ rows });
  failedInbox.inbox.fleets[0].error = 'issue list for acme/host failed: HTTP 502';
  expect(attention(failedInbox)).toEqual({ items: [], unread: [{ fleet: 'f', error: 'inbox: issue list for acme/host failed: HTTP 502' }] });

  for (const read of ['packages', 'sessions', 'configs', 'blockers']) {
    const input = one({ rows, items: [LATCH], [read]: { f: { error: 'GET /api/x: 502 bad gateway' } } });
    expect(attention(input), read).toEqual({ items: [], unread: [{ fleet: 'f', error: `${read}: GET /api/x: 502 bad gateway` }] });
  }
  // The whole inbox request failed: every fleet is unread.
  expect(attention(one({ rows, inbox: { error: 'GET /api/inbox: 500' } }))).toEqual({ items: [], unread: [{ fleet: 'f', error: 'inbox: GET /api/inbox: 500' }] });
  // Two failed reads of one fleet are one entry.
  const two = one({ rows, packages: { f: { error: 'A' } }, sessions: { f: { error: 'B' } } });
  expect(attention(two).unread).toEqual([{ fleet: 'f', error: 'packages: A; sessions: B' }]);
});

test('a read that is missing is unread, never "nothing needs you"', () => {
  expect(attention(one({ packages: {} })).unread).toEqual([{ fleet: 'f', error: 'packages: not read' }]);
  expect(attention(one({ sessions: {} })).unread).toEqual([{ fleet: 'f', error: 'sessions: not read' }]);
  const noEntry = one();
  noEntry.inbox.fleets = [];
  expect(attention(noEntry).unread).toEqual([{ fleet: 'f', error: 'inbox: not read' }]);
  expect(attention(one({ inbox: undefined })).unread).toEqual([{ fleet: 'f', error: 'inbox: not read' }]);
});

test('one fleet\'s failed read leaves the other fleets\' items', () => {
  const input = one({ fleets: [fleet(), fleet({ id: 'g' })], rows: [row({ pr: pr(RED) })] });
  input.inbox.fleets.push({ id: 'g', count: 0, lock: null, error: 'boom' });
  // g's other reads are answered, and it has a red PR of its own: not listed.
  input.packages.g = { fleet: 'g', edges: [], packages: [row({ pr: pr(RED) })] };
  input.sessions.g = { sessions: [] };
  input.configs.g = config();
  input.blockers.g = { blockers: [] };
  expect(attention(input)).toMatchObject({ items: [{ fleet: 'f', kind: 'ci-red' }], unread: [{ fleet: 'g', error: 'inbox: boom' }] });
});

test('now must be a time in milliseconds', () => {
  expect(() => attention(one({ now: undefined }))).toThrow(/now/);
  expect(() => attention(one({ now: '2026-12-27' }))).toThrow(/now/);
});

// UW.3 (#625): a finished fleet's latch. A local fleet's inbox item carries
// `complete` from the server (src/unblock.js latchItem). A peer's comes from a
// snapshot that knows no packages, so the rows decide: every row merged, and the
// item says the fleet is finished with Stay latched recommended, in the
// server's own words (test/fixtures/unblock-items-finished.json is latchItem's output).
test('a peer whose every package is merged: the latch is finished, Stay latched recommended, the server\'s question', async () => {
  const { default: finished } = await import('./fixtures/unblock-items-finished.json');
  const server = finished.items[0];
  const bare = { ...server, question: `The fleet is latched (since ${server.latch.at}): ${server.latch.reason}. No cycle runs until it is resumed.`, recommended: 'resume', fleet: 'f', readOnly: true, raisedAt: ago(10) };
  delete bare.complete;
  const rows = Array.from({ length: 19 }, (_, n) => row({ id: `P${n + 1}`, issue: n + 1, state: 'CLOSED', status: 'cell:merged', merged: true }));
  const { items } = attention(one({ fleets: [fleet({ peer: true })], rows, items: [bare] }));
  expect(items).toHaveLength(1);
  expect(items[0].item).toMatchObject({ complete: { merged: 19 }, recommended: 'stay', question: server.question });
  expect(items[0].reason).toBe(server.question);
});

test('a peer with a package not merged, or with no package rows: the latch item is unchanged', () => {
  const bare = { ...LATCH, recommended: 'resume', latch: { at: ago(10), reason: 'r' }, readOnly: true };
  const open = attention(one({ fleets: [fleet({ peer: true })], rows: [row({ state: 'CLOSED', status: 'cell:merged', merged: true }), row({ id: 'P2', issue: 2 })], items: [bare] }));
  expect(open.items[0].item).toBe(bare);
  const none = attention(one({ fleets: [fleet({ peer: true })], rows: [], items: [bare] }));
  expect(none.items[0].item).toBe(bare);
});

test('a local fleet\'s latch item is the server\'s, unchanged', () => {
  const local = { ...LATCH, recommended: 'resume', latch: { at: ago(10), reason: 'r' } };
  const { items } = attention(one({ rows: [row({ state: 'CLOSED', status: 'cell:merged', merged: true })], items: [local] }));
  expect(items[0].item).toBe(local);
});

// The same rule on a peer's rows (state, status): finished when one row is
// cell:merged and none is left; left is open and not merged, or another cell:*.
test('a peer\'s rows: a closed row with no cell:* label is not left and not counted; open, or another cell:*, is left', async () => {
  const { default: finished } = await import('./fixtures/unblock-items-finished.json');
  const bare = { ...finished.items[0], question: 'q', recommended: 'resume', fleet: 'f', readOnly: true, raisedAt: ago(10) };
  delete bare.complete;
  const merged = n => row({ id: `P${n}`, issue: n, state: 'CLOSED', status: 'cell:merged', merged: true });
  const run = extra => attention(one({ fleets: [fleet({ peer: true })], rows: [merged(1), merged(2), extra], items: [{ ...bare }] })).items[0].item;
  const done = run(row({ id: 'P3', issue: 3, state: 'CLOSED', status: null, merged: false }));
  expect(done).toMatchObject({ complete: { merged: 2 }, recommended: 'stay' });
  expect(done.question).toMatch(/^All 2 packages are merged: the fleet is finished\./);
  expect(run(row({ id: 'P3', issue: 3, state: 'OPEN', status: null })).recommended).toBe('resume');
  expect(run(row({ id: 'P3', issue: 3, state: 'CLOSED', status: 'cell:active' })).recommended).toBe('resume');
  const none = attention(one({ fleets: [fleet({ peer: true })], rows: [row({ state: 'CLOSED', status: null })], items: [{ ...bare }] })).items[0].item;
  expect(none.recommended).toBe('resume');
});
