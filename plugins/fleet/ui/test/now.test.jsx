import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Now from '../src/views/Now.jsx';

// The Now view: the attention queue first, then what each fleet runs now.
const TOKEN = 'd'.repeat(64);
const json = body => new Response(JSON.stringify(body), { status: 200 });
const pr = (n, ci) => ({ repo: 'acme/api', number: n, head: 'a'.repeat(40), state: 'OPEN', isDraft: false, url: `https://example.invalid/pr/${n}`, ci });
const row = over => ({ id: 'P', issue: 1, title: 'P title', state: 'OPEN', status: 'cell:active', worker: 'a', pr: null, stamp: null, merged: false, session: false, deps: [], problems: [], dependsOn: [], ...over });
const packages = {
  fleet: 'one', edges: [], packages: [
    row({ id: 'N3.0', issue: 872, title: 'label types', pr: pr(878, { state: 'SUCCESS', pass: 15, fail: 0, pending: 0 }) }),
    row({ id: 'N3.2', issue: 874, title: 'finance', pr: pr(879, { state: 'PENDING', pass: 4, fail: 0, pending: 11 }) }),
    row({ id: 'N3.4', issue: 876, title: 'queues', status: 'cell:queued', deps: [{ branch: 'feat/row-actions', id: null, issue: null, merged: false }] }),
    row({ id: 'N3.5', issue: 880, title: 'running', session: true, sessionLive: true }),
  ],
};
const fleet = { id: 'one', repo: 'acme/host', epic: 738, peer: false };
let fetchMock;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  fetchMock = vi.fn(async path => {
    if (path === '/api/fleets/one/sessions') return json({ streak: 2, latched: null, sessions: [{ worker: 'b', id: 'N3.5', issue: 880, attempt: 1, alive: true, startedAt: new Date(Date.now() - 5 * 60000).toISOString() }], dispatches: {}, coordinatorSessions: [{ id: 'N3.0', issue: 872, branch: 'feat/n3-0', onBranch: true, alive: true, startedAt: new Date(Date.now() - 2 * 60000).toISOString() }] });
    if (path === '/api/fleets/one/alarms') return json({ open: [], resolved: [] });
    if (path === '/api/fleets/one/cycles') return json({ cycles: [{ cycleId: 'c2', at: new Date(Date.now() - 3 * 60000).toISOString(), outcome: 'exhaustion', dryRun: false, counts: { live: 1, wipFree: 1, wipCap: 3, queued: 4, active: 2, merged: 9 } }] });
    if (path === '/api/fleets/one/config') return json({ loaded: { noMovementLimit: 3 } });
    if (path.split('?')[0] === '/api/fleets/one/packages') return json(packages);
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

test('the queue lists what needs a person in the order to act, each numbered', async () => {
  render(<Now fleet={fleet} packages={packages} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const names = [...list.children].map(i => i.getAttribute('aria-label'));
  expect(names).toEqual(['merge: N3.0 #872', 'outside dependency: N3.4 #876', 'no movement: no movement']);
  expect(within(item(list, 'merge: N3.0 #872')).getByText('Step 1: do this first')).toBeTruthy();
  expect(within(item(list, 'no movement: no movement')).getByText('Step 3')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Needs attention (3)', level: 3 })).toBeTruthy();
  expect(within(list).getByRole('link', { name: 'acme/api#878' }).getAttribute('href')).toBe('https://example.invalid/pr/878');
});

test('running now: the workers, the last cycle, and CI in flight', async () => {
  render(<Now fleet={fleet} packages={packages} />);
  const now = await screen.findByRole('region', { name: 'now: one' });
  expect(within(now).getByText(/^1 worker running: b on N3\.5 #880 \(attempt 1, started 5 min ago\)$/)).toBeTruthy();
  expect(within(now).getByText('1 coordinator running: N3.0 #872 on feat/n3-0 (the package branch), started 2 min ago')).toBeTruthy();
  expect(within(now).getByText(/^last cycle 3 min ago: EXHAUSTION · 1 live · WIP free 1\/3/)).toBeTruthy();
  expect(within(now).getByText(/CI running for N3\.2/)).toBeTruthy();
});

test('the shell\'s packages are used: the first read asks only for the run state', async () => {
  render(<Now fleet={fleet} packages={packages} />);
  await screen.findByRole('list', { name: 'needs attention' });
  const paths = fetchMock.mock.calls.map(c => c[0]);
  expect(paths).not.toContain('/api/fleets/one/packages');
  expect(paths.sort()).toEqual(['/api/fleets/one/alarms', '/api/fleets/one/config', '/api/fleets/one/cycles', '/api/fleets/one/sessions']);
});

test('nothing to do says so', async () => {
  fetchMock.mockImplementation(async path => {
    if (path.endsWith('/sessions')) return json({ streak: 0, latched: null, sessions: [], dispatches: {} });
    if (path.endsWith('/alarms')) return json({ open: [] });
    if (path.endsWith('/cycles')) return json({ cycles: [] });
    return json({ loaded: { noMovementLimit: 3 } });
  });
  render(<Now fleet={fleet} packages={{ fleet: 'one', edges: [], packages: [] }} />);
  expect(await screen.findByText('Nothing needs a person right now.')).toBeTruthy();
  expect(screen.getByText('no worker running')).toBeTruthy();
  expect(screen.getByText('no cycle has run')).toBeTruthy();
});

test('All fleets: one queue across fleets, each item marked with its fleet', async () => {
  const two = { id: 'two', repo: 'acme/other', epic: 9, peer: true };
  render(<Now all={[{ fleet, status: 'ok', data: packages }, { fleet: two, status: 'ok', data: { fleet: 'two', edges: [], packages: [row({ id: 'T1', issue: 5, title: 't', status: 'cell:blocked' })] } }]} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  expect(within(list).getAllByText('fleet two')).toHaveLength(1);
  expect(within(list).getAllByText('fleet one')).toHaveLength(3);
  expect(screen.getByText('a peer fleet: its workers and cycles run on its own machine')).toBeTruthy();
  expect(fetchMock.mock.calls.map(c => c[0]).filter(p => p.startsWith('/api/fleets/two/'))).toEqual([]);
});

// --- the buttons on each item ----------------------------------------------------------
const posted = () => fetchMock.mock.calls.filter(([, o]) => o && o.method === 'POST').map(([p, o]) => [p, JSON.parse(o.body)]);
const okRun = { args: [], exit: 0, stdoutTail: '', stderrTail: '' };
const item = (list, name) => within(list).getByRole('listitem', { name });

test('merge: Merge PR confirms, then posts the issue to the merge route', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  render(<Now fleet={fleet} packages={packages} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'merge: N3.0 #872')).getByRole('button', { name: 'Merge PR' }));
  const dialog = await screen.findByRole('dialog', { name: 'Merge PR' });
  expect(within(dialog).getByText(/^Merge acme\/api#878 at aaaaaaa\?/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Merge PR' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/merge', { issue: 872 }]]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(item(list, 'merge: N3.0 #872')).getByRole('link', { name: 'Open PR' }).getAttribute('href')).toBe('https://example.invalid/pr/878');
});

test('stalled: Relaunch worker needs a reason and sends it with the issue', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const stalled = { ...packages, packages: [row({ id: 'S1', issue: 90, title: 'stalled', branch: 'feat/s1' })] };
  render(<Now fleet={fleet} packages={stalled} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'stalled: S1 #90')).getByRole('button', { name: 'Relaunch worker' }));
  const dialog = await screen.findByRole('dialog', { name: 'Relaunch worker' });
  const send = within(dialog).getByRole('button', { name: 'Relaunch worker' });
  const reason = within(dialog).getByRole('textbox', { name: 'Reason' });
  expect(reason.value).toBe('the previous session ended without a PR; resume from HANDOFF.md');
  fireEvent.change(reason, { target: { value: '' } });
  expect(send.disabled).toBe(true);
  fireEvent.change(reason, { target: { value: 'the session was lost' } });
  fireEvent.click(send);
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/relaunch', { issue: 90, reason: 'the session was lost' }]]);
});

test('fix CI: Rerun failed checks, Send to worker with its prefix, and Open checks', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const failing = { ...packages, packages: [row({ id: 'F1', issue: 91, title: 'f', branch: 'feat/f1', pr: pr(901, { state: 'FAILURE', pass: 3, fail: 1, pending: 0 }) })] };
  render(<Now fleet={fleet} packages={failing} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const card = item(list, 'fix CI: F1 #91');
  expect(within(card).getByRole('link', { name: 'Open checks' }).getAttribute('href')).toBe('https://example.invalid/pr/901/checks');
  fireEvent.click(within(card).getByRole('button', { name: 'Send to worker' }));
  const dialog = await screen.findByRole('dialog', { name: 'Send to worker' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'What to fix' }), { target: { value: 'the visual gate' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send to worker' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/relaunch', { issue: 91, reason: 'CI fails on the PR: the visual gate' }]]);
  expect(within(card).getByRole('button', { name: 'Rerun failed checks' })).toBeTruthy();
});

test('scope: Fix issue and Open issue; outside dependency: the other branch\'s PR', async () => {
  const p2 = { ...packages, packages: [
    row({ id: 'B1', issue: 92, title: 'b', status: 'cell:queued', problems: ['SCOPE.json block is not JSON'] }),
    row({ id: 'N3.4', issue: 876, title: 'q', status: 'cell:queued', deps: [{ branch: 'feat/row-actions', id: null, issue: null, merged: false }] }),
  ] };
  render(<Now fleet={{ ...fleet, targets: ['acme/api'] }} packages={p2} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  expect(within(item(list, 'scope: B1 #92')).getByRole('button', { name: 'Fix issue' })).toBeTruthy();
  expect(within(item(list, 'scope: B1 #92')).getByRole('link', { name: 'Open issue' }).getAttribute('href')).toBe('https://github.com/acme/host/issues/92');
  expect(within(item(list, 'outside dependency: N3.4 #876')).getByRole('link', { name: 'Open PR on feat/row-actions' }).getAttribute('href'))
    .toBe('https://github.com/acme/api/pulls?q=is%3Apr%20head%3Afeat%2Frow-actions');
});

test('an alarm opens the Alarms view; a peer fleet\'s items get no action buttons', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (path === '/api/fleets/one/alarms' ? json({ open: [{ code: 'worker-crash', issue: 872, firstSeen: 'c1' }] }) : base(path, o)));
  const onView = vi.fn();
  const peer = { id: 'two', repo: 'acme/other', epic: 9, peer: true };
  render(<Now onView={onView} all={[
    { fleet, status: 'ok', data: { ...packages, packages: [] } },
    { fleet: peer, status: 'ok', data: { fleet: 'two', edges: [], packages: [row({ id: 'T1', issue: 5, title: 't', pr: pr(55, { state: 'SUCCESS', pass: 2, fail: 0, pending: 0 }) })] } },
  ]} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'alarm: worker-crash')).getByRole('button', { name: 'Open in Alarms' }));
  expect(onView).toHaveBeenCalledWith('alarms');
  const peerCard = item(list, 'merge: T1 #5');
  expect(within(peerCard).queryByRole('button', { name: 'Merge PR' })).toBeNull();
  expect(within(peerCard).getByRole('link', { name: 'Open PR' })).toBeTruthy();
});

test('a package blocked on another package of the epic is under Waiting, with no button', async () => {
  const p2 = { ...packages, packages: [
    row({ id: 'N3.0', issue: 872, title: 'labels', status: 'cell:blocked', branch: 'feat/n3-0' }),
    row({ id: 'N3.1', issue: 873, title: 'ops', status: 'cell:blocked', branch: 'feat/n3-1', deps: [{ branch: 'feat/n3-0', id: 'N3.0', issue: 872, merged: false }] }),
  ] };
  render(<Now fleet={fleet} packages={p2} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const first = item(list, 'decide: N3.0 #872');
  expect(within(first).getByText('Step 1: do this first')).toBeTruthy();
  expect(within(first).getByText(/1 waiting package moves once this is done/)).toBeTruthy();
  const waiting = screen.getByRole('list', { name: 'waiting on other work' });
  const w = item(waiting, 'waiting: N3.1 #873');
  expect(within(w).getByText('waits on N3.0 (#872) to merge; nothing to do here until then')).toBeTruthy();
  expect(within(w).queryByRole('button')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Waiting on other work (1)', level: 3 })).toBeTruthy();
});

test('blocked: Edit lane adds a path, asks for the forbidden glob over it to be dropped, then posts the lists', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const blocked = { ...packages, packages: [row({ id: 'N3.3', issue: 875, title: 'partners', status: 'cell:blocked', branch: 'feat/n3-3', allowedPaths: ['packages/web/**'], forbiddenPaths: ['docs/ui/**', 'CLAUDE.md'] })] };
  render(<Now fleet={fleet} packages={blocked} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'decide: N3.3 #875')).getByRole('button', { name: 'Edit lane' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit lane' });
  const save = within(dialog).getByRole('button', { name: 'Edit lane' });
  expect(save.disabled).toBe(true);
  expect(within(within(dialog).getByRole('list', { name: 'allowed paths' })).getByText('packages/web/**')).toBeTruthy();
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Allow a path' }), { target: { value: 'docs/ui/exceptions.json' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
  expect(within(dialog).getByText(/docs\/ui\/exceptions\.json is under the forbidden docs\/ui\/\*\*/)).toBeTruthy();
  expect(save.disabled).toBe(true);
  const forbidden = within(dialog).getByRole('list', { name: 'forbidden paths' });
  fireEvent.click(within(within(forbidden).getByText('docs/ui/**').closest('li')).getByTestId('CancelIcon'));
  expect(within(dialog).queryByText(/is under the forbidden/)).toBeNull();
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/lane', { issue: 875, allow: ['docs/ui/exceptions.json'], disallow: [], unforbid: ['docs/ui/**'] }]]);
});

test('blocked: Send to coordinator needs a reason and sends it with the issue', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const blocked = { ...packages, packages: [row({ id: 'N3.0', issue: 872, title: 'labels', status: 'cell:blocked', branch: 'feat/n3-0' })] };
  render(<Now fleet={fleet} packages={blocked} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(within(item(list, 'decide: N3.0 #872')).getByRole('button', { name: 'Send to coordinator' }));
  const dialog = await screen.findByRole('dialog', { name: 'Send to coordinator' });
  const send = within(dialog).getByRole('button', { name: 'Send to coordinator' });
  expect(send.disabled).toBe(true);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'What the coordinator should do' }), { target: { value: 'fix fake.ts on main' } });
  fireEvent.click(send);
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/coordinate', { issue: 872, onBranch: false, reason: 'fix fake.ts on main' }]]);
});

test('blocked: each BLOCKER.md ask shows its options, the recommended one marked, and each option acts with its text filled in', async () => {
  const base = fetchMock.getMockImplementation();
  const blocker = {
    issue: 875, id: 'N3.3', branch: 'feat/n3-3', exists: true,
    blocker: {
      title: 'N3.3 — docs/ui/** is outside the lane', kind: 'human-decision', unblocksWhen: 'the lane lists docs/ui/exceptions.json',
      asks: [{
        id: 'N3.3-1', question: 'How should the stale site record be updated?',
        options: [{ key: 'a', text: 'add `docs/ui/exceptions.json` to this package\'s `allowedPaths`' }, { key: 'b', text: 'the coordinator commits that one-line change' }, { key: 'c', text: 'hold until N3.0 merges' }],
        recommended: 0, recommendation: 'recommend (a) — a one-line record update', costOfWaiting: 'VN3 waits on N3.3.',
      }],
    },
  };
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun)
    : path === '/api/fleets/one/packages/875/blocker' ? json(blocker)
      : path.split('?')[0] === '/api/fleets/one/packages' ? json(blocked) : base(path, o)));
  const blocked = { ...packages, packages: [row({ id: 'N3.3', issue: 875, title: 'partners', status: 'cell:blocked', branch: 'feat/n3-3', allowedPaths: ['packages/web/**'], forbiddenPaths: ['docs/ui/**'] })] };
  render(<Now fleet={fleet} packages={blocked} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const card = item(list, 'decide: N3.3 #875');
  const ask = await within(card).findByRole('region', { name: 'ask N3.3-1' });
  expect(within(ask).getByText('Cost of waiting: VN3 waits on N3.3.')).toBeTruthy();
  expect(within(ask).getByText('recommend (a) — a one-line record update')).toBeTruthy();
  const opts = within(ask).getByRole('list', { name: 'options for N3.3-1' });
  const [a, b, c] = [...opts.children];
  expect(within(b).getByRole('button', { name: 'Send to coordinator' })).toBeTruthy();
  expect(within(a).getByText('Recommended')).toBeTruthy();
  expect(within(b).queryByText('Recommended')).toBeNull();
  expect(within(c).getByText('Wait')).toBeTruthy();
  expect(within(c).queryByRole('button')).toBeNull();
  // (a) opens Edit lane with the path filled in, and the forbidden glob over it dropped.
  fireEvent.click(within(a).getByRole('button', { name: 'Edit lane' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit lane' });
  expect(within(dialog).getByText('+ docs/ui/exceptions.json')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Edit lane' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/lane', { issue: 875, allow: ['docs/ui/exceptions.json'], disallow: [], unforbid: ['docs/ui/**'] }]]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // (b) opens Send to coordinator with the decision filled in. The list was
  // read again after the action, so it is found again.
  const ask2 = await within(item(await screen.findByRole('list', { name: 'needs attention' }), 'decide: N3.3 #875')).findByRole('region', { name: 'ask N3.3-1' });
  const b2 = within(ask2).getByRole('list', { name: 'options for N3.3-1' }).children[1];
  fireEvent.click(within(b2).getByRole('button', { name: 'Send to coordinator' }));
  const d2 = await screen.findByRole('dialog', { name: 'Send to coordinator' });
  expect(within(d2).getByRole('textbox', { name: 'What the coordinator should do' }).value)
    .toBe('How should the stale site record be updated? Decided: N3.3-1 (b) the coordinator commits that one-line change');
  expect(within(d2).getByRole('radio', { name: /^On feat\/n3-3: its PR carries the change/ }).checked).toBe(true);
  fireEvent.click(within(d2).getByRole('button', { name: 'Send to coordinator' }));
  await within(d2).findByText('Exit code 0', { exact: false });
  expect(posted().pop()).toEqual(['/api/fleets/one/actions/coordinate', { issue: 875, onBranch: true, reason: 'How should the stale site record be updated? Decided: N3.3-1 (b) the coordinator commits that one-line change' }]);
});

test('after an action the packages are read past the server cache, and a package with a live worker leaves the queue', async () => {
  const base = fetchMock.getMockImplementation();
  let relaunched = false;
  const blocked = row({ id: 'N3.0', issue: 872, title: 'labels', status: 'cell:blocked', branch: 'feat/n3-0' });
  fetchMock.mockImplementation(async (path, o) => {
    if (o && o.method === 'POST') { relaunched = true; return json(okRun); }
    if (path === '/api/fleets/one/packages?refresh=1') return json({ ...packages, packages: [relaunched ? { ...blocked, session: true, sessionLive: true } : blocked] });
    if (path.split('?')[0] === '/api/fleets/one/packages') return json({ ...packages, packages: [blocked] });
    return base(path, o);
  });
  render(<Now fleet={fleet} packages={{ ...packages, packages: [blocked] }} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(await within(item(list, 'decide: N3.0 #872')).findByRole('button', { name: 'Answer and relaunch' }));
  const dialog = await screen.findByRole('dialog', { name: 'Answer and relaunch' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Your answer' }), { target: { value: 'go on' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Answer and relaunch' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  await waitFor(() => expect(fetchMock.mock.calls.map(([p]) => p)).toContain('/api/fleets/one/packages?refresh=1'));
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'decide: N3.0 #872' })).toBeNull());
});

test('blocked: an option that names a command opens Allow and relaunch with the rule and the decision filled in', async () => {
  const base = fetchMock.getMockImplementation();
  const blocker = { issue: 872, id: 'N3.0', branch: 'feat/n3-0', exists: true, blocker: { title: 't', asks: [{
    id: 'N3.0-f', question: 'How do the baselines get written?', recommended: 0, recommendation: 'allow it',
    options: [{ key: 'a', text: 'allow `gh run download` and relaunch' }],
  }] } };
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun)
    : path === '/api/fleets/one/packages/872/blocker' ? json(blocker) : base(path, o)));
  const blocked = { ...packages, packages: [row({ id: 'N3.0', issue: 872, title: 'labels', status: 'cell:blocked', branch: 'feat/n3-0' })] };
  render(<Now fleet={{ ...fleet, targets: ['acme/api'] }} packages={blocked} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  const ask = await within(item(list, 'decide: N3.0 #872')).findByRole('region', { name: 'ask N3.0-f' });
  fireEvent.click(within(ask).getByRole('button', { name: 'Allow and relaunch' }));
  const dialog = await screen.findByRole('dialog', { name: 'Allow and relaunch' });
  expect(within(within(dialog).getByRole('list', { name: 'rules to allow' })).getByText('Bash(gh run download *)')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Allow and relaunch' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/allow', { issue: 872, repo: 'acme/api', rules: ['Bash(gh run download *)'], reason: 'BLOCKER.md answered: N3.0-f (a) allow `gh run download` and relaunch' }]]);
});

test('in progress: a blocked package with a live coordinator leaves Needs attention; an answered ask shows its decision; an ask to fix main offers a coordinator on a new branch', async () => {
  const base = fetchMock.getMockImplementation();
  const blocker = { issue: 872, id: 'N3.0', branch: 'feat/n3-0', exists: true, blocker: { title: 't', asks: [
    { id: 'N3.0-f', question: 'How do the baselines get written?', recommended: 0, recommendation: 'the coordinator', options: [{ key: 'a', text: 'the coordinator commits the images' }] },
    { id: 'N3.0-d', question: 'a separate package on main fixes fake.ts', recommended: -1, recommendation: 'recommended', options: [] },
  ] }, answered: { 'N3.0-f': { at: new Date(Date.now() - 3 * 60000).toISOString(), how: 'coordinator on the branch', text: 'Decided: N3.0-f (a) the coordinator commits the images' } } };
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun)
    : path === '/api/fleets/one/packages/872/blocker' ? json(blocker) : base(path, o)));
  const blocked = { ...packages, packages: [row({ id: 'N3.0', issue: 872, title: 'labels', status: 'cell:blocked', branch: 'feat/n3-0',
    coordinators: [{ branch: 'feat/n3-0', onBranch: true, startedAt: new Date().toISOString(), reason: 'x', pid: 1 }] })] };
  render(<Now fleet={{ ...fleet, targets: ['acme/api'] }} packages={blocked} />);
  const list = await screen.findByRole('list', { name: 'in progress' });
  expect(within(screen.getByRole('list', { name: 'needs attention' })).queryByRole('listitem', { name: /N3\.0 #872/ })).toBeNull();
  const it = item(list, 'in progress: N3.0 #872');
  const f = await within(it).findByRole('region', { name: 'ask N3.0-f' });
  expect(within(f).getByText('answered 3 min ago (coordinator on the branch)')).toBeTruthy();
  expect(within(f).queryByRole('button')).toBeNull();
  expect(within(it).getByText('A coordinator works on the package branch: relaunch waits until it ends.')).toBeTruthy();
  const d = within(it).getByRole('region', { name: 'ask N3.0-d' });
  fireEvent.click(within(d).getByRole('button', { name: 'Send to coordinator' }));
  const dialog = await screen.findByRole('dialog', { name: 'Send to coordinator' });
  expect(within(dialog).getByRole('radio', { name: 'On a new branch from the base, with its own [COORD] PR' }).checked).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send to coordinator' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/coordinate', { issue: 872, onBranch: false, reason: 'N3.0-d: a separate package on main fixes fake.ts' }]]);
});

test('relaunch: the reset box sends resetWorktree', async () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, o) => (o && o.method === 'POST' ? json(okRun) : base(path, o)));
  const stalled = { ...packages, packages: [row({ id: 'N3.2', issue: 874, title: 'f', status: 'cell:blocked', branch: 'feat/n3-2' })] };
  render(<Now fleet={{ ...fleet, targets: ['acme/api'] }} packages={stalled} />);
  const list = await screen.findByRole('list', { name: 'needs attention' });
  fireEvent.click(await within(item(list, 'decide: N3.2 #874')).findByRole('button', { name: 'Answer and relaunch' }));
  const dialog = await screen.findByRole('dialog', { name: 'Answer and relaunch' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Your answer' }), { target: { value: 'go' } });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /keep them on a backup\/ branch and reset to origin\/feat\/n3-2/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Answer and relaunch' }));
  await within(dialog).findByText('Exit code 0', { exact: false });
  expect(posted()).toEqual([['/api/fleets/one/actions/relaunch', { issue: 874, reason: 'BLOCKER.md answered: go', resetWorktree: true }]]);
});
