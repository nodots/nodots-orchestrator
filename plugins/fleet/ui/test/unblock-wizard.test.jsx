import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import UnblockButton from '../src/components/unblock/UnblockButton.jsx';
import UnblockWizard from '../src/components/unblock/UnblockWizard.jsx';
import listed from './fixtures/unblock-items.json';

// The unblock wizard (UW): the header's Unblock entry with its count, and the
// stepper over the blocked items. The items are `fleet unblock list --json` on
// the unblock fixture fleet (tests/fixtures/ui-unblock), recorded in
// test/fixtures/unblock-items.json: the parked N3.4 ask, P2.2's
// escalation-cap and the held P2.3, in that order.

const TOKEN = 'u'.repeat(64);
const fleet = { id: 'fleet', repo: 'acme/host', epic: 1 };
const json = (status, body) => new Response(JSON.stringify(body), { status });

let fetchMock;
let answers;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  answers = {
    list: () => json(200, { fleet: 'fleet', readOnly: false, items: listed.items }),
    preview: body => json(200, { exit: 0, report: { item: body.item, option: body.option, dryRun: true, plan: [{ step: 'record', detail: `comment on acme/host#1: ${body.item} decided` }, { step: 'unpark', detail: 'git rm BLOCKER.md, commit it alone, plain push' }, { step: 'rework', detail: 'comment on acme/api#40: REWORK: coordinator @ <the pushed head sha>' }] } }),
    apply: () => json(200, { exit: 0, report: { dryRun: false, ran: [
      { step: 'record', ok: true, url: 'https://example.invalid/1#c' },
      { step: 'unpark', ok: true, sha: 'a'.repeat(40) },
      { step: 'rework', ok: true, url: 'https://example.invalid/40#c', body: `REWORK: coordinator @ ${'a'.repeat(40)}` },
    ] } }),
  };
  fetchMock = vi.fn(async (path, init) => {
    if (path === '/api/fleets/fleet/unblock') return answers.list();
    if (path === '/api/fleets/fleet/unblock/preview' && init.method === 'POST') return answers.preview(JSON.parse(init.body));
    if (path === '/api/fleets/fleet/unblock/apply' && init.method === 'POST') return answers.apply(JSON.parse(init.body));
    if (path === '/api/fleets/fleet/actions/cycle' && init.method === 'POST') return json(200, { exit: 0, report: { cycleId: 'c1', outcome: 'movement', alarms: [] }, stdoutTail: '', stderrTail: '' });
    return json(404, { error: 'not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const posts = kind => fetchMock.mock.calls.filter(([p]) => p === `/api/fleets/fleet/unblock/${kind}`).map(([, init]) => JSON.parse(init.body));
const wizard = (data = { readOnly: false, items: listed.items }) => render(<UnblockWizard open fleetId="fleet" data={data} onClose={() => {}} />);
const radio = name => screen.getByRole('radio', { name });

test('the Unblock entry shows the count of blocked items and opens the wizard', async () => {
  render(<UnblockButton fleet={fleet} reload={0} />);
  const button = await screen.findByRole('button', { name: 'Unblock (3 blocked)' });
  expect(within(button.parentElement).getByText('3')).toBeTruthy();
  fireEvent.click(button);
  expect(await screen.findByRole('dialog', { name: 'Unblock fleet' })).toBeTruthy();
  expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-label'))).toEqual(['N3.4-a', 'P2.2 escalation-cap', 'P2.3 held', 'Run cycle']);
});

test('no blocked item: no Unblock entry', async () => {
  answers.list = () => json(200, { fleet: 'fleet', readOnly: false, items: [] });
  render(<UnblockButton fleet={fleet} reload={0} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await new Promise(r => setTimeout(r, 0));
  expect(screen.queryByRole('button', { name: /^Unblock/ })).toBeNull();
});

test('a list that cannot be read is shown as an error, not as nothing blocked', async () => {
  answers.list = () => json(502, { error: 'issue list for acme/host failed: HTTP 401' });
  render(<UnblockButton fleet={fleet} reload={0} />);
  const button = await screen.findByRole('button', { name: /^Unblock: GET \/api\/fleets\/fleet\/unblock: 502 issue list for acme\/host failed: HTTP 401/ });
  expect(button.disabled).toBe(true);
});

test('a parked ask: header fields, question, options with the recommendation preselected and labelled, decide-by and cost', () => {
  wizard();
  const step = screen.getByRole('tabpanel', { name: 'N3.4-a' });
  expect(within(step).getByText('Parked BLOCKER.md ask')).toBeTruthy();
  expect(within(step).getByText('tracked-task')).toBeTruthy();
  expect(within(step).getByText('blocked on a merge')).toBeTruthy();
  expect(within(step).getByText('How does N3.4 proceed?')).toBeTruthy();
  expect(within(step).getAllByRole('radio').map(r => r.value)).toEqual(['a', 'b', 'c', 'keep']);
  const rec = radio(/^\(b\) split N3\.4 now into N3\.4a .* \(recommended\)$/);
  expect(rec.checked).toBe(true);
  expect(radio(/^\(a\) wait for #878/).checked).toBe(false);
  expect(within(step).getByText(/^Decide by: the next N3\.4 dispatch$/)).toBeTruthy();
  expect(within(step).getByText(/^Cost of waiting: all eight walk locations stay/)).toBeTruthy();
});

test('Preview posts the choice and shows the dry-run plan; Apply then posts it and shows the comment URL, commit and REWORK URL', async () => {
  wizard();
  const step = screen.getByRole('tabpanel', { name: 'N3.4-a' });
  const apply = within(step).getByRole('button', { name: 'Apply' });
  expect(apply.disabled).toBe(true);
  fireEvent.change(within(step).getByRole('textbox', { name: /^Note/ }), { target: { value: 'six of eight need neither dependency' } });
  fireEvent.click(within(step).getByRole('button', { name: 'Preview' }));
  expect(await within(step).findByText('record: comment on acme/host#1: ask:N3.4-a decided')).toBeTruthy();
  expect(within(step).getByText(/^Dry run: nothing was written/)).toBeTruthy();
  expect(posts('preview')).toEqual([{ item: 'ask:N3.4-a', option: 'b', note: 'six of eight need neither dependency' }]);
  // A changed choice voids the preview.
  fireEvent.click(radio(/^\(a\) wait for #878/));
  expect(apply.disabled).toBe(true);
  fireEvent.click(radio(/^\(b\) split/));
  fireEvent.click(within(step).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(await within(step).findByRole('link', { name: 'https://example.invalid/1#c' })).toBeTruthy();
  expect(within(step).getByText(`unpark: commit ${'a'.repeat(40)}`)).toBeTruthy();
  expect(within(step).getByRole('link', { name: 'https://example.invalid/40#c' })).toBeTruthy();
  expect(posts('apply')).toEqual([{ item: 'ask:N3.4-a', option: 'b', note: 'six of eight need neither dependency' }]);
  expect(within(step).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
});

test('a failed step is shown with the steps that ran and those that did not', async () => {
  answers.apply = () => json(200, { exit: 1, report: { ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }, { step: 'unpark', ok: false, error: 'git push origin b: rejected' }], failed: { step: 'unpark', error: 'git push origin b: rejected' }, notRun: ['rework'] } });
  wizard();
  const step = screen.getByRole('tabpanel', { name: 'N3.4-a' });
  fireEvent.click(within(step).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(step).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(step).getByRole('button', { name: 'Apply' }));
  expect(await within(step).findByText('Step unpark failed: git push origin b: rejected. Not run: rework.')).toBeTruthy();
});

test('an ask whose options were not parsed shows the raw ask and takes a free-text decision', () => {
  const item = {
    ...listed.items[0], id: 'ask:N3.3-8', decisionId: 'N3.3-8', optionsParsed: false, recommended: null, question: null,
    raw: 'N3.3-8: (N3.3-6 restated) copy the actuals : copy, and paste : decide-by next cycle : cost-of-waiting red',
    options: [{ key: 'decide', label: 'Free-text decision (options not parsed)', freeText: true, noteRequired: true, steps: [] }, { key: 'keep', label: 'Keep parked', hold: true, steps: [] }],
  };
  wizard({ readOnly: false, items: [item] });
  const step = screen.getByRole('tabpanel', { name: 'N3.3-8' });
  expect(within(step).getByText('options not parsed')).toBeTruthy();
  expect(within(step).getByText(item.raw)).toBeTruthy();
  expect(within(step).getAllByRole('radio').every(r => !r.checked)).toBe(true);
  fireEvent.click(radio('Free-text decision (options not parsed)'));
  expect(within(step).getByRole('button', { name: 'Preview' }).disabled).toBe(true);
  fireEvent.change(within(step).getByRole('textbox', { name: /^Note/ }), { target: { value: 'copy them' } });
  expect(within(step).getByRole('button', { name: 'Preview' }).disabled).toBe(false);
});

test('the escalation-cap and held steps, and Run cycle at the end', async () => {
  wizard();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  let step = screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' });
  expect(within(step).getByText('Decision alarm: escalation-cap')).toBeTruthy();
  expect(radio('Re-cut it as a new package (by hand, in the issue) (recommended)').checked).toBe(true);
  expect(within(step).getByRole('link', { name: 'Open https://github.com/acme/host/issues/5' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  step = screen.getByRole('tabpanel', { name: 'P2.3 held' });
  expect(within(step).getByText('Held package')).toBeTruthy();
  expect(within(step).getByText('Depends on: N3.4 (#4) merging first.')).toBeTruthy();
  expect(within(step).getByText('feat/n3-4-queues-admin-names: not merged')).toBeTruthy();
  expect(radio('Keep held (recommended)').checked).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  step = screen.getByRole('tabpanel', { name: 'Run cycle' });
  fireEvent.click(within(step).getByRole('button', { name: 'Run cycle' }));
  const confirm = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'Run cycle' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([p]) => p === '/api/fleets/fleet/actions/cycle')).toBe(true));
});

test('blocker-overdue goes to that package\'s ask', () => {
  const overdue = { id: 'alarm:blocker-overdue#4', source: 'alarm', decisionId: 'N3.4 blocker-overdue', issue: 4, package: 'N3.4', alarm: { code: 'blocker-overdue', detail: 'BLOCKER kind=not-before date 2026-12-01 has passed' }, question: 'BLOCKER kind=not-before date 2026-12-01 has passed', optionsParsed: true, recommended: null, options: [], goto: 'ask:N3.4-a' };
  wizard({ readOnly: false, items: [overdue, listed.items[0]] });
  fireEvent.click(within(screen.getByRole('tabpanel', { name: 'N3.4 blocker-overdue' })).getByRole('button', { name: 'Go to the ask' }));
  expect(screen.getByRole('tabpanel', { name: 'N3.4-a' })).toBeTruthy();
});

test('a peer: the wizard is a guide only, Preview and Apply disabled with the reason', () => {
  wizard({ readOnly: true, reason: 'drop-lab is a peer (a drop fleet): the wizard is a guide only', items: [listed.items[1]] });
  const step = screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' });
  expect(within(step).getByText('drop-lab is a peer (a drop fleet): the wizard is a guide only')).toBeTruthy();
  expect(within(step).getByRole('button', { name: 'Preview' }).disabled).toBe(true);
  expect(within(step).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.queryByRole('button', { name: 'Run cycle' })).toBeNull();
});

test('the app bar carries the Unblock entry for the fleet shown', async () => {
  const { default: App } = await import('../src/App.jsx');
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/fleets') return json(200, { fleets: [{ id: 'fleet', repo: 'acme/host', epic: 1 }] });
    if (path.startsWith('/api/fleet-status')) return json(200, { fleets: { fleet: { closed: false } } });
    if (path === '/api/fleets/fleet/packages') return json(200, { fleet: 'fleet', fetchedAt: 'x', edges: [], packages: [] });
    return base(path, init);
  });
  render(<App />);
  const bar = screen.getByRole('banner');
  expect(await within(bar).findByRole('button', { name: 'Unblock (3 blocked)' })).toBeTruthy();
});

test('an ask with other open asks says BLOCKER.md stays until they are decided', () => {
  const item = { ...listed.items[0], otherAsks: ['N3.4-b'] };
  wizard({ readOnly: false, items: [item] });
  expect(within(screen.getByRole('tabpanel', { name: 'N3.4-a' })).getByText('Other open asks of this BLOCKER.md: N3.4-b. It stays on the branch until they are decided too.')).toBeTruthy();
});
