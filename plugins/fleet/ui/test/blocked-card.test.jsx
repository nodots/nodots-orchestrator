import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Board, { NO_REASON, blockedDecision } from '../src/views/Board.jsx';
import listed from './fixtures/unblock-items.json';

// G0.8: a card in Blocked says what decision it waits on and links to where
// it is made. The unblock items are `fleet unblock list --json` on the unblock
// fixture fleet, recorded in test/fixtures/unblock-items.json: the parked
// N3.4 ask (#4), P2.2's escalation-cap (#5) and the held P2.3 (#6).

const TOKEN = 'c'.repeat(64);
const json = (status, body) => new Response(JSON.stringify(body), { status });

// Rows in the shape GET /api/fleets/:id/packages returns (src/ui/model.js).
function pkg(over) {
  return {
    id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:queued', worker: null,
    phase: null, branch: null, dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: false, deps: [], depsMerged: true, launchable: false, alarms: [],
    ...over,
  };
}

const TRUST_DETAIL = './api is not a trusted workspace, so the worker\'s permissions.allow rules would be ignored';
const ask = listed.items.find(i => i.id === 'ask:N3.4-a');
const capAlarm = listed.items.find(i => i.id === 'alarm:escalation-cap#5');
// The ask is not the first item, so "opens at that item" is not "opens at the first".
const items = [capAlarm, ask, ...listed.items.filter(i => i !== ask && i !== capAlarm)];

// One card per kind. url is the issue's URL on the tracker.
const rows = [
  pkg({ id: 'N3.4', issue: 4, title: 'N3.4 queues and admin show names', status: 'cell:blocked', worker: 'a' }),
  pkg({ id: 'S1', issue: 21, title: 'S1 Broken scope', worker: 'a', problems: ['SCOPE.json block is not JSON'], url: 'https://example.invalid/acme/host/issues/21' }),
  pkg({ id: 'U1', issue: 22, title: 'U1 Odd label', status: 'cell:sideways', url: 'https://example.invalid/acme/host/issues/22' }),
  pkg({ id: 'T1', issue: 23, title: 'T1 Untrusted', worker: 'a', alarms: [{ code: 'launch-trust', detail: TRUST_DETAIL }] }),
  pkg({ id: 'O1', issue: 24, title: 'O1 Unlaunchable', worker: 'a', alarms: [{ code: 'unlaunchable', detail: 'SCOPE.json block is not valid JSON' }] }),
  pkg({ id: 'B1', issue: 25, title: 'B1 Blocked, nothing recorded', status: 'cell:blocked' }),
];
const packages = { fleet: 'fleet', fetchedAt: '2026-12-26T08:00:00.000Z', edges: [], packages: rows, lock: { held: false } };

let fetchMock;
let answers;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  answers = { unblock: () => json(200, { fleet: 'fleet', readOnly: false, items, lock: { held: false } }) };
  fetchMock = vi.fn(async (path) => {
    if (/^\/api\/fleets\/[^/]+\/sessions$/.test(path)) return json(200, { sessions: [], dispatches: {} });
    if (/^\/api\/fleets\/[^/]+\/unblock$/.test(path)) return answers.unblock(path);
    return json(404, { error: 'not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const card = id => within(screen.getByRole('region', { name: 'Blocked' })).getByRole('article', { name: id });
const decision = id => card(id).querySelector('[data-line="decision"]');
const text = id => decision(id).querySelector('[data-decision]').textContent;
const links = id => [...within(decision(id)).queryAllByRole('link'), ...within(decision(id)).queryAllByRole('button')];
const unblockReads = () => fetchMock.mock.calls.filter(([p]) => /\/unblock$/.test(p)).map(([p]) => p);
const hashParams = () => new URLSearchParams(window.location.hash.slice(1));
// The Board with its unblock list read.
async function board(props = { fleet: { id: 'fleet' }, packages }) {
  const view = render(<Board {...props} />);
  await waitFor(() => expect(unblockReads().length).toBeGreaterThan(0));
  await screen.findByRole('region', { name: 'Blocked' });
  return view;
}

test('parked ask: the card shows the ask\'s question, and its link opens the wizard at that item', async () => {
  await board();
  const link = await within(card('N3.4')).findByRole('button', { name: 'Decide N3.4-a' });
  expect(text('N3.4')).toBe('How does N3.4 proceed?');
  expect(links('N3.4')).toHaveLength(1);
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(link);
  const dialog = await screen.findByRole('dialog', { name: 'Unblock fleet' });
  const tabs = within(dialog).getAllByRole('tab');
  expect(tabs.map(t => t.getAttribute('aria-label'))).toEqual(['P2.2 escalation-cap', 'N3.4-a', 'P2.3 held', 'Run cycle']);
  expect(tabs.filter(t => t.getAttribute('aria-selected') === 'true').map(t => t.getAttribute('aria-label'))).toEqual(['N3.4-a']);
  expect(within(dialog).getByRole('tabpanel', { name: 'N3.4-a' })).toBeTruthy();
  expect(within(dialog).getByText('How does N3.4 proceed?')).toBeTruthy();
});

test('SCOPE.json fault: the card shows the fault, and its link is the issue on the tracker', async () => {
  await board();
  expect(text('S1')).toBe('SCOPE.json: SCOPE.json block is not JSON');
  const link = within(decision('S1')).getByRole('link', { name: 'Open issue #21' });
  expect(link.getAttribute('href')).toBe('https://example.invalid/acme/host/issues/21');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noreferrer');
  expect(links('S1')).toHaveLength(1);
});

test('unknown label: the card names the label, and its link is the issue on the tracker', async () => {
  await board();
  expect(text('U1')).toBe('unknown label cell:sideways');
  expect(within(decision('U1')).getByRole('link', { name: 'Open issue #22' }).getAttribute('href')).toBe('https://example.invalid/acme/host/issues/22');
  expect(links('U1')).toHaveLength(1);
});

test('an issue URL that is not http(s), or a row with none, is no link', async () => {
  const data = { ...packages, packages: [
    pkg({ id: 'J1', issue: 31, status: 'cell:sideways', url: 'javascript:alert(1)' }),
    pkg({ id: 'J2', issue: 32, status: 'cell:sideways' }),
  ] };
  await board({ fleet: { id: 'fleet' }, packages: data });
  for (const id of ['J1', 'J2']) {
    expect(text(id)).toBe('unknown label cell:sideways');
    expect(links(id)).toEqual([]);
  }
});

test('launch-trust: the card shows the alarm\'s detail, and its link opens the Trust page for the fleet', async () => {
  window.history.replaceState(null, '', '#nav=rail');
  await board();
  expect(text('T1')).toBe(TRUST_DETAIL);
  const link = within(decision('T1')).getByRole('link', { name: 'Fix T1: accept workspace trust' });
  const href = new URLSearchParams(link.getAttribute('href').slice(1));
  expect(Object.fromEntries(href)).toEqual({ nav: 'rail', view: 'trust', fleet: 'fleet' });
  expect(links('T1')).toHaveLength(1);
  fireEvent.click(link);
  expect(Object.fromEntries(hashParams())).toEqual({ nav: 'rail', view: 'trust', fleet: 'fleet' });
});

test('another launch alarm: the card shows its detail, and its link opens the Alarms view for the fleet', async () => {
  window.history.replaceState(null, '', '#nav=rail');
  await board();
  expect(text('O1')).toBe('SCOPE.json block is not valid JSON');
  const link = within(decision('O1')).getByRole('link', { name: 'Open alarm unlaunchable for O1' });
  expect(Object.fromEntries(new URLSearchParams(link.getAttribute('href').slice(1)))).toEqual({ nav: 'rail', view: 'alarms', fleet: 'fleet' });
  expect(links('O1')).toHaveLength(1);
  fireEvent.click(link);
  expect(Object.fromEntries(hashParams())).toEqual({ nav: 'rail', view: 'alarms', fleet: 'fleet' });
});

test('cell:blocked with nothing recorded says so, with no link', async () => {
  await board();
  expect(text('B1')).toBe(NO_REASON);
  expect(NO_REASON).toBe('blocked: no recorded reason');
  expect(links('B1')).toEqual([]);
});

test('only cards in Blocked carry a decision line', async () => {
  const data = { ...packages, packages: [...rows, pkg({ id: 'Q1', issue: 40, worker: 'a' })] };
  await board({ fleet: { id: 'fleet' }, packages: data });
  const queued = within(screen.getByRole('region', { name: 'Queued' })).getByRole('article', { name: 'Q1' });
  expect(queued.querySelector('[data-line="decision"]')).toBeNull();
});

test('the unblock list is read once per fleet, whatever the number of cards', async () => {
  await board();
  await within(card('N3.4')).findByRole('button', { name: 'Decide N3.4-a' });
  expect(unblockReads()).toEqual(['/api/fleets/fleet/unblock']);
});

test('All fleets: one read per fleet, and each card\'s link is its own fleet\'s', async () => {
  const all = [
    { fleet: { id: 'one' }, status: 'ok', data: { ...packages, fleet: 'one', packages: [rows[0], rows[3]] } },
    { fleet: { id: 'two' }, status: 'ok', data: { ...packages, fleet: 'two', packages: [pkg({ id: 'T2', issue: 4, alarms: [{ code: 'launch-trust', detail: 'not trusted' }] })] } },
  ];
  answers.unblock = path => (path === '/api/fleets/one/unblock'
    ? json(200, { fleet: 'one', readOnly: false, items, lock: { held: false } })
    : json(200, { fleet: 'two', readOnly: false, items: [], lock: { held: false } }));
  await board({ all });
  await within(card('N3.4')).findByRole('button', { name: 'Decide N3.4-a' });
  expect(unblockReads().sort()).toEqual(['/api/fleets/one/unblock', '/api/fleets/two/unblock']);
  // Fleet two's #4 is not fleet one's parked #4.
  expect(text('T2')).toBe('not trusted');
  const href = within(decision('T2')).getByRole('link', { name: 'Fix T2: accept workspace trust' }).getAttribute('href');
  expect(new URLSearchParams(href.slice(1)).get('fleet')).toBe('two');
});

test('a failed unblock read leaves the alarm and fault texts, and shows no ask', async () => {
  answers.unblock = () => json(502, { error: 'issue list for acme/host failed: HTTP 401' });
  await board();
  await waitFor(() => expect(text('N3.4')).toBe(NO_REASON));
  expect(links('N3.4')).toEqual([]);
  expect(text('S1')).toBe('SCOPE.json: SCOPE.json block is not JSON');
  expect(text('U1')).toBe('unknown label cell:sideways');
  expect(text('T1')).toBe(TRUST_DETAIL);
  expect(text('O1')).toBe('SCOPE.json block is not valid JSON');
  expect(within(decision('T1')).getByRole('link', { name: 'Fix T1: accept workspace trust' })).toBeTruthy();
});

// A drop fleet's list is its snapshot's decision alarms, read-only (src/ui/routes/unblock.js peerAnswer).
test('a peer: the link opens the wizard as a guide, as the header button does', async () => {
  const reason = 'drop-lab is a peer (a drop fleet, read from a snapshot in /drops/lab): the wizard is a guide only; its decisions are applied on its own machine';
  answers.unblock = () => json(200, { fleet: 'drop-lab', readOnly: true, reason, items: [capAlarm], lock: null });
  const peer = { id: 'drop-lab', peer: true, drop: true };
  const data = { ...packages, packages: [pkg({ id: 'P2.2', issue: 5, title: 'P2.2 rate limiter', status: 'cell:blocked' })] };
  await board({ fleet: peer, packages: data });
  const link = await within(card('P2.2')).findByRole('button', { name: 'Decide P2.2 escalation-cap' });
  expect(text('P2.2')).toBe(capAlarm.question);
  fireEvent.click(link);
  const dialog = await screen.findByRole('dialog', { name: 'Unblock fleet' });
  expect(within(dialog).getByText(reason)).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Preview' }).disabled).toBe(true);
  expect(within(dialog).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
});

// A GitHub peer's list is on its own machine: the server has none to answer.
test('a GitHub peer\'s unblock list is not read; its card shows its fault', async () => {
  const peer = { id: 'peer-acme-host-1', peer: true };
  const data = { ...packages, packages: [pkg({ id: 'P2.2', issue: 5, status: 'cell:sideways' })] };
  render(<Board all={[{ fleet: { id: 'fleet' }, status: 'ok', data: { ...packages, packages: [] } }, { fleet: peer, status: 'ok', data }]} />);
  await waitFor(() => expect(unblockReads()).toEqual(['/api/fleets/fleet/unblock']));
  expect(text('P2.2')).toBe('unknown label cell:sideways');
  expect(links('P2.2')).toEqual([]);
});

test('a peer\'s launch-trust card links to its Alarms view: trust is accepted on its own machine', async () => {
  const peer = { id: 'drop-lab', peer: true, drop: true };
  answers.unblock = () => json(200, { fleet: 'drop-lab', readOnly: true, reason: 'a peer', items: [], lock: null });
  await board({ fleet: peer, packages: { ...packages, packages: [rows[3]] } });
  expect(text('T1')).toBe(TRUST_DETAIL);
  const link = within(decision('T1')).getByRole('link', { name: 'Open alarm launch-trust for T1' });
  expect(new URLSearchParams(link.getAttribute('href').slice(1)).get('view')).toBe('alarms');
});

test('blockedDecision: first match of unblock item, launch alarm, fault, then no recorded reason', () => {
  const ok = { status: 'ok', data: { items } };
  const both = pkg({ id: 'N3.4', issue: 4, status: 'cell:sideways', alarms: [{ code: 'launch-trust', detail: 'd' }] });
  expect(blockedDecision(both, ok)).toMatchObject({ kind: 'ask', text: 'How does N3.4 proceed?', item: { id: 'ask:N3.4-a' } });
  expect(blockedDecision(both, { status: 'loading' })).toMatchObject({ kind: 'trust', text: 'd' });
  expect(blockedDecision(both, { status: 'error', error: new Error('x') })).toMatchObject({ kind: 'trust', text: 'd' });
  expect(blockedDecision({ ...both, alarms: [{ code: 'launch-failed', detail: 'spawn failed' }] }, undefined)).toMatchObject({ kind: 'alarm', text: 'spawn failed' });
  expect(blockedDecision({ ...both, alarms: [{ code: 'stale-session', detail: 'x' }] }, undefined)).toMatchObject({ kind: 'issue', text: 'unknown label cell:sideways' });
  expect(blockedDecision(pkg({ status: 'cell:blocked' }), ok)).toEqual({ kind: 'none', text: NO_REASON });
  // A held item is not what a Blocked card waits on: only a parked ask or a decision alarm is.
  expect(blockedDecision(pkg({ issue: 6, status: 'cell:blocked' }), ok)).toEqual({ kind: 'none', text: NO_REASON });
  // An ask whose question was not parsed is named by its decision id.
  const raw = { ...ask, question: null, optionsParsed: false };
  expect(blockedDecision(both, { status: 'ok', data: { items: [raw] } }).text).toBe('ask N3.4-a: question not parsed');
  // An alarm with no detail is named by its code.
  expect(blockedDecision(pkg({ alarms: [{ code: 'unlaunchable' }] }), undefined).text).toBe('alarm unlaunchable');
});
