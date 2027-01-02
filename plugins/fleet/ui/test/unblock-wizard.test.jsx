import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import UnblockButton from '../src/components/unblock/UnblockButton.jsx';
import UnblockWizard, { WAIT_MAX_MS, resetUnblockQueues } from '../src/components/unblock/UnblockWizard.jsx';
import listed from './fixtures/unblock-items.json';
import listedRefused from './fixtures/unblock-items-refused.json';
import listedVn3 from './fixtures/unblock-items-vn3.json';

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
// The items `GET .../unblock` answers: what the fleet lists now. A wizard that
// reads the list again (A1.0b) finds the items of the test here.
let served;
const serve = items => { served = items; };
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  serve(listed.items);
  answers = {
    list: () => json(200, { fleet: 'fleet', readOnly: false, items: served }),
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
  resetUnblockQueues();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const posts = kind => fetchMock.mock.calls.filter(([p]) => p === `/api/fleets/fleet/unblock/${kind}`).map(([, init]) => JSON.parse(init.body));
const wizard = (data = { readOnly: false, items: listed.items }) => { serve(data.items); return render(<UnblockWizard open fleetId="fleet" data={data} onClose={() => {}} />); };
const tab = name => screen.getByRole('tab', { name });
// What the stepper says under a step: its caption.
const caption = name => within(tab(name)).queryByText(/^(queued|applying|waiting|applied|failed|not applied|skipped|no longer blocked)$/);
const radio = name => screen.getByRole('radio', { name });
// The wizard's footer (DialogActions): Back, Preview, Apply, Next, Close.
const footer = () => screen.getByRole('dialog', { name: 'Unblock fleet' }).querySelector(':scope .MuiDialogActions-root');
const confirmGone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Continue without applying?' })).toBeNull());
// Next on a step not applied, then Continue in the confirmation.
const skipStep = async () => {
  fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Continue without applying?' })).getByRole('button', { name: 'Continue' }));
  await confirmGone();
};

test('the Unblock entry shows the count of blocked items and opens the wizard', async () => {
  render(<UnblockButton fleet={fleet} reload={0} />);
  const button = await screen.findByRole('button', { name: 'Unblock (3 blocked)' });
  expect(within(button.parentElement).getByText('3')).toBeTruthy();
  fireEvent.click(button);
  expect(await screen.findByRole('dialog', { name: 'Unblock fleet' })).toBeTruthy();
  expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-label'))).toEqual(['N3.4-a', 'P2.2 escalation-cap', 'P2.3 held', 'Run cycle']);
});

// G0.8: a Blocked card's link opens the wizard at its own item.
test('initialItem opens the wizard at that item, not the first', () => {
  render(<UnblockWizard open fleetId="fleet" data={{ readOnly: false, items: listed.items }} initialItem="alarm:escalation-cap#5" onClose={() => {}} />);
  const selected = screen.getAllByRole('tab').filter(t => t.getAttribute('aria-selected') === 'true');
  expect(selected.map(t => t.getAttribute('aria-label'))).toEqual(['P2.2 escalation-cap']);
  expect(screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' })).toBeTruthy();
  expect(screen.getByText('Decision alarm: escalation-cap')).toBeTruthy();
  // Back and Next move from there.
  fireEvent.click(within(footer()).getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('tabpanel', { name: 'N3.4-a' })).toBeTruthy();
});

test('initialItem naming no listed item throws, and opens no other item in its place', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => render(<UnblockWizard open fleetId="fleet" data={{ readOnly: false, items: listed.items }} initialItem="ask:gone" onClose={() => {}} />))
    .toThrow('UnblockWizard: no item "ask:gone" among ["ask:N3.4-a","alarm:escalation-cap#5","held:6"]');
  error.mockRestore();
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
  const apply = within(footer()).getByRole('button', { name: 'Apply' });
  expect(apply.disabled).toBe(true);
  fireEvent.change(within(step).getByRole('textbox', { name: /^Note/ }), { target: { value: 'six of eight need neither dependency' } });
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  expect(await within(step).findByText('record: comment on acme/host#1: ask:N3.4-a decided')).toBeTruthy();
  expect(within(step).getByText(/^Dry run: nothing was written/)).toBeTruthy();
  expect(posts('preview')).toEqual([{ item: 'ask:N3.4-a', option: 'b', note: 'six of eight need neither dependency' }]);
  // A changed choice voids the preview.
  fireEvent.click(radio(/^\(a\) wait for #878/));
  expect(apply.disabled).toBe(true);
  fireEvent.click(radio(/^\(b\) split/));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  // Apply runs in the background: the wizard is at the next open step at once.
  expect(screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' })).toBeTruthy();
  fireEvent.click(tab('N3.4-a'));
  expect(await within(step).findByRole('link', { name: 'https://example.invalid/1#c' })).toBeTruthy();
  expect(within(step).getByText(`unpark: commit ${'a'.repeat(40)}`)).toBeTruthy();
  expect(within(step).getByRole('link', { name: 'https://example.invalid/40#c' })).toBeTruthy();
  expect(posts('apply')).toEqual([{ item: 'ask:N3.4-a', option: 'b', note: 'six of eight need neither dependency' }]);
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
});

test('a failed step is shown with the steps that ran and those that did not', async () => {
  answers.apply = () => json(200, { exit: 1, report: { ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }, { step: 'unpark', ok: false, error: 'git push origin b: rejected' }], failed: { step: 'unpark', error: 'git push origin b: rejected' }, notRun: ['rework'] } });
  wizard();
  const step = screen.getByRole('tabpanel', { name: 'N3.4-a' });
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  fireEvent.click(tab('N3.4-a'));
  expect(await within(step).findByText('Step unpark failed: git push origin b: rejected. Not run: rework.')).toBeTruthy();
  expect(caption('N3.4-a').textContent).toBe('failed');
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
  expect(within(footer()).getByRole('button', { name: 'Preview' }).disabled).toBe(true);
  fireEvent.change(within(step).getByRole('textbox', { name: /^Note/ }), { target: { value: 'copy them' } });
  expect(within(footer()).getByRole('button', { name: 'Preview' }).disabled).toBe(false);
});

test('the escalation-cap and held steps, and Run cycle at the end', async () => {
  wizard();
  await skipStep();
  let step = screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' });
  expect(within(step).getByText('Decision alarm: escalation-cap')).toBeTruthy();
  expect(radio('Re-cut it as a new package (by hand, in the issue) (recommended)').checked).toBe(true);
  expect(within(step).getByRole('link', { name: 'Open https://github.com/acme/host/issues/5' })).toBeTruthy();
  await skipStep();
  step = screen.getByRole('tabpanel', { name: 'P2.3 held' });
  expect(within(step).getByText('Held package')).toBeTruthy();
  expect(within(step).getByText('Depends on: N3.4 (#4) merging first.')).toBeTruthy();
  expect(within(step).getByText('feat/n3-4-queues-admin-names: not merged')).toBeTruthy();
  expect(radio('Keep held (recommended)').checked).toBe(true);
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  await within(step).findByText(/^Applied: /);
  fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
  step = screen.getByRole('tabpanel', { name: 'Run cycle' });
  expect(within(step).getByText('1 of 3 items applied.')).toBeTruthy();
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
  expect(within(footer()).getByRole('button', { name: 'Preview' }).disabled).toBe(true);
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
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
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  const bar = screen.getByRole('banner');
  expect(await within(bar).findByRole('button', { name: 'Unblock (3 blocked)' })).toBeTruthy();
});

test('an ask with other open asks says BLOCKER.md stays until they are decided', () => {
  const item = { ...listed.items[0], otherAsks: ['N3.4-b'] };
  wizard({ readOnly: false, items: [item] });
  expect(within(screen.getByRole('tabpanel', { name: 'N3.4-a' })).getByText('Other open asks of this BLOCKER.md: N3.4-b. It stays on the branch until they are decided too.')).toBeTruthy();
});

// UW.1 (#433): Apply in reach, an unapplied step latched as skipped, no Run
// cycle with nothing applied, the latch as an item.


test('Preview and Apply sit in the dialog footer beside Back, Next and Close on every item step', async () => {
  wizard();
  for (let i = 0; i < listed.items.length; i++) {
    expect(within(footer()).getAllByRole('button').map(b => b.textContent)).toEqual(['Back', 'Preview', 'Apply', 'Next', 'Close']);
    expect(within(screen.getByRole('tabpanel')).queryByRole('button', { name: 'Preview' })).toBeNull();
    await skipStep();
  }
  expect(screen.getByRole('tabpanel', { name: 'Run cycle' })).toBeTruthy();
  expect(within(footer()).queryByRole('button', { name: 'Preview' })).toBeNull();
});

test('Next on a step that is not applied asks for confirmation; continuing marks the step skipped', async () => {
  wizard();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
  let confirm = screen.getByRole('dialog', { name: 'Continue without applying?' });
  expect(within(confirm).getByText('N3.4-a is not applied; continue without applying?')).toBeTruthy();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Stay' }));
  await confirmGone();
  expect(screen.getByRole('tabpanel', { name: 'N3.4-a' })).toBeTruthy();
  expect(within(screen.getByRole('tab', { name: 'N3.4-a' })).queryByText('skipped')).toBeNull();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
  confirm = screen.getByRole('dialog', { name: 'Continue without applying?' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'Continue' }));
  await confirmGone();
  expect(screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' })).toBeTruthy();
  expect(within(screen.getByRole('tab', { name: 'N3.4-a' })).getByText('skipped')).toBeTruthy();
});

test('Next on an applied step moves on without asking', async () => {
  wizard();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  fireEvent.click(tab('N3.4-a'));
  expect(await screen.findByRole('link', { name: 'https://example.invalid/1#c' })).toBeTruthy();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
  expect(screen.queryByRole('dialog', { name: 'Continue without applying?' })).toBeNull();
  expect(screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' })).toBeTruthy();
});

test('Run cycle is disabled with the reason while no item is applied', () => {
  wizard();
  fireEvent.click(screen.getByRole('tab', { name: 'Run cycle' }));
  const step = screen.getByRole('tabpanel', { name: 'Run cycle' });
  expect(within(step).getByText('0 of 3 items applied.')).toBeTruthy();
  expect(within(step).getByText('Nothing is applied: a cycle now would meet the same blocks.')).toBeTruthy();
  expect(within(step).getByRole('button', { name: 'Run cycle' }).disabled).toBe(true);
});

test('a preview plan shows a manual lane re-cut step with a link to the issue', async () => {
  answers.preview = body => json(200, { exit: 0, report: { item: body.item, option: body.option, dryRun: true, plan: [
    { step: 'record', detail: 'comment on acme/host#1: N3.4-a decided' },
    { step: 'manual', detail: "re-cut the lane in #4's `### SCOPE.json` before the next cycle; this wizard does not edit issue bodies", url: 'https://github.com/acme/host/issues/4' },
  ] } });
  wizard();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  const plan = await screen.findByRole('list', { name: 'Plan' });
  expect(within(plan).getByText(/^manual: re-cut the lane in #4's `### SCOPE\.json` before the next cycle; this wizard does not edit issue bodies/)).toBeTruthy();
  expect(within(plan).getByRole('link', { name: '#4' }).getAttribute('href')).toBe('https://github.com/acme/host/issues/4');
});

test('the latch: listed first, Resume recommended with a note required; Run cycle disabled until it is resumed', async () => {
  const { default: latchedList } = await import('./fixtures/unblock-items-latched.json');
  answers.apply = body => json(200, { exit: 0, report: { dryRun: false, ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }, ...(body.option === 'resume' ? [{ step: 'resume', ok: true }] : [])] } });
  wizard({ readOnly: false, items: latchedList.items });
  expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-label'))[0]).toBe('latched');
  const step = screen.getByRole('tabpanel', { name: 'latched' });
  expect(within(step).getByText('Fleet latched')).toBeTruthy();
  expect(radio('Resume (recommended)').checked).toBe(true);
  expect(radio('Stay latched')).toBeTruthy();
  expect(within(step).getByRole('textbox', { name: 'Note (required)' })).toBeTruthy();
  expect(within(footer()).getByRole('button', { name: 'Preview' }).disabled).toBe(true);

  // Another item applied, the latch not: Run cycle stays disabled.
  fireEvent.click(screen.getByRole('tab', { name: 'P2.3 held' }));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  await screen.findByRole('link', { name: 'https://example.invalid/1#c' });
  fireEvent.click(screen.getByRole('tab', { name: 'Run cycle' }));
  let final = screen.getByRole('tabpanel', { name: 'Run cycle' });
  expect(within(final).getByText('the fleet is latched; resume it first')).toBeTruthy();
  expect(within(final).getByRole('button', { name: 'Run cycle' }).disabled).toBe(true);

  // Resume applied: Run cycle is enabled.
  fireEvent.click(screen.getByRole('tab', { name: 'latched' }));
  fireEvent.change(within(screen.getByRole('tabpanel', { name: 'latched' })).getByRole('textbox', { name: 'Note (required)' }), { target: { value: 'N3.4 decided' } });
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(posts('apply').at(-1)).toEqual({ item: 'latched', option: 'resume', note: 'N3.4 decided' }));
  fireEvent.click(screen.getByRole('tab', { name: 'latched' }));
  await screen.findByText('Applied: record, resume.');
  fireEvent.click(screen.getByRole('tab', { name: 'Run cycle' }));
  final = screen.getByRole('tabpanel', { name: 'Run cycle' });
  expect(within(final).queryByText('the fleet is latched; resume it first')).toBeNull();
  expect(within(final).getByRole('button', { name: 'Run cycle' }).disabled).toBe(false);
});

// UW.2 (#439): an apply refused by the cycle lock (exit 79) wrote nothing. The
// refusal is the real one of nodots-tms #738 on 2026-12-19
// (<stateDir>/ui-actions.jsonl, unblock-apply of ask:VN3-1 option a).

const HOLDER = 'cycle 2795559@kenr-tt-ubuntu started 2026-12-19T19:58:49.770Z still holds the lock';
const HELD = { held: true, holder: { pid: 2795559, host: 'kenr-tt-ubuntu', startedAt: '2026-12-19T19:58:49.770Z' }, reason: HOLDER };
const FREE = { held: false };
const LOCKED_REPORT = {
  item: 'ask:VN3-1', option: 'a', dryRun: false, decisionId: 'VN3-1', label: 'hold VN3 until the five merges land',
  plan: [
    { step: 'record', detail: 'comment on nodots/nodots-tms#738: VN3-1 decided (coordinator nodots, 2026-12-19): hold VN3 until the five merges land.' },
    { step: 'unpark', detail: 'git rm /srv/fleet-worktrees/nodots-tms/nodots-tms-vn3/.agentic/cells/test/vn3-gate/BLOCKER.md, commit it alone, plain push' },
  ],
  locked: HOLDER,
};
const LOCK_NOTE = `${HOLDER}. Apply waits for it to end.`;
const previewed = async () => {
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await screen.findByRole('list', { name: 'Plan' });
};

// A0.5b (#606): Apply waits by itself. It is enabled once previewed, lock or no
// lock. An apply refused by the lock (exit 79) or by a running action (409)
// wrote nothing: the step says "Waiting for <holder> to end" with the time
// waited and Cancel, and sends the same request again every 5 seconds, until
// the first other answer, Cancel, the wizard closing, or 15 minutes.

// The holder as the step names it: the lock's reason without "still holds the lock".
const WAITING = 'Waiting for cycle 2795559@kenr-tt-ubuntu started 2026-12-19T19:58:49.770Z to end';
const locked = () => json(200, { args: [], exit: 79, report: LOCKED_REPORT, stdoutTail: JSON.stringify(LOCKED_REPORT, null, 2), stderrTail: `fleet unblock: ${HOLDER}; nothing written\n` });
const recorded = () => json(200, { exit: 0, report: { dryRun: false, ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }] } });
// The 409 of src/ui/actions.js runExclusive: another action of the fleet runs.
const RUNNING_409 = 'fleet fleet: cycle is running (started 2026-12-31T10:00:00.000Z); one action at a time';
// The replies to POST .../unblock/apply, in order, the last one repeated; sentAt
// is the (fake) time of each request.
const applyReplies = (...replies) => {
  const sentAt = [];
  answers.apply = () => { sentAt.push(Date.now()); return (replies.length > 1 ? replies.shift() : replies[0])(); };
  return sentAt;
};
// Fake time moves in 1 s steps until cond holds, 60 steps at most.
const advanceUntil = async cond => {
  for (let i = 0; i < 60 && !cond(); i++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(cond()).toBe(true);
};
const advance = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
// The VN3 BLOCKER.md fleet, its ask VN3-1 previewed, and Apply clicked once.
const applyOnce = async (props = {}) => {
  serve(listedVn3.items);
  const view = render(<UnblockWizard open fleetId="fleet" data={{ readOnly: false, items: listedVn3.items, lock: FREE }} onClose={() => {}} {...props} />);
  await previewed();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  // Apply moves the wizard to the next open step; these tests watch this one.
  fireEvent.click(tab('VN3-1'));
  return view;
};
const fakeTime = () => vi.useFakeTimers({ shouldAdvanceTime: true });
afterEach(() => { vi.useRealTimers(); });

test('while a cycle holds the lock, Apply is enabled once previewed, and the step names the holder', async () => {
  const data = { readOnly: false, items: listed.items, lock: HELD };
  const { rerender } = wizard(data);
  const step = screen.getByRole('tabpanel', { name: 'N3.4-a' });
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
  await previewed();
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false);
  expect(within(step).getByText(LOCK_NOTE)).toBeTruthy();
  // The polled lock is free: the note goes.
  rerender(<UnblockWizard open fleetId="fleet" data={data} lock={FREE} onClose={() => {}} />);
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false);
  expect(screen.queryByText(LOCK_NOTE)).toBeNull();
});

test('while a cycle holds the lock, a hold says it is saved without waiting, and no other option says so (#628)', async () => {
  const data = { readOnly: false, items: listed.items, lock: HELD };
  wizard(data);
  const step = screen.getByRole('tabpanel', { name: 'N3.4-a' });
  expect(within(step).getByText(LOCK_NOTE)).toBeTruthy();
  fireEvent.click(radio('Keep parked'));
  expect(screen.queryByText(LOCK_NOTE)).toBeNull();
  expect(within(step).getByText(`${HOLDER}. A hold is saved without waiting for it.`)).toBeTruthy();
  fireEvent.click(radio(/^\(c\) /));
  expect(within(step).getByText(LOCK_NOTE)).toBeTruthy();
  expect(screen.queryByText(/A hold is saved without waiting/)).toBeNull();
});

test('an apply that exits 79 twice and then 0 is sent three times, 5 s apart, shows the holder while it waits, and ends applied (VN3-1, the real refusal)', async () => {
  fakeTime();
  const sentAt = applyReplies(locked, locked, recorded);
  await applyOnce();
  const step = screen.getByRole('tabpanel', { name: 'VN3-1' });
  expect(await within(step).findByText(WAITING)).toBeTruthy();
  expect(within(step).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(sentAt).toHaveLength(1);
  // While it waits the choice is held, and nothing else is sent from this step.
  expect(radio(/^\(b\) land the ratchet test now/).disabled).toBe(true);
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
  expect(within(footer()).getByRole('button', { name: 'Preview' }).disabled).toBe(true);
  await advanceUntil(() => sentAt.length === 2);
  expect(within(step).getByText(WAITING)).toBeTruthy();
  expect(within(step).getByText(/waited 0:0[5-9]/)).toBeTruthy();
  await advanceUntil(() => sentAt.length === 3);
  expect(await within(step).findByText('Applied: record.')).toBeTruthy();
  expect(within(step).queryByText(WAITING)).toBeNull();
  expect(within(step).queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(sentAt[1] - sentAt[0]).toBeGreaterThanOrEqual(5000);
  expect(sentAt[2] - sentAt[1]).toBeGreaterThanOrEqual(5000);
  expect(sentAt[2] - sentAt[0]).toBeLessThan(15000);
  // Applied: nothing more is sent.
  await advance(30000);
  expect(posts('apply')).toEqual([{ item: 'ask:VN3-1', option: 'a' }, { item: 'ask:VN3-1', option: 'a' }, { item: 'ask:VN3-1', option: 'a' }]);
});

test('Cancel stops the wait: nothing more is sent, and the step is not applied', async () => {
  fakeTime();
  const sentAt = applyReplies(locked);
  await applyOnce();
  const step = screen.getByRole('tabpanel', { name: 'VN3-1' });
  await within(step).findByText(WAITING);
  fireEvent.click(within(step).getByRole('button', { name: 'Cancel' }));
  expect(within(step).queryByText(WAITING)).toBeNull();
  await advance(30000);
  expect(sentAt).toHaveLength(1);
  expect(within(step).queryByText(/^Applied/)).toBeNull();
  // The choice and note are not spent, and Apply can be clicked again.
  expect(radio(/^\(b\) land the ratchet test now/).disabled).toBe(false);
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false);
});

test('an apply that exits 1 is sent once', async () => {
  fakeTime();
  const sentAt = applyReplies(() => json(200, { exit: 1, report: { ran: [{ step: 'record', ok: false, error: 'HTTP 502' }], failed: { step: 'record', error: 'HTTP 502' }, notRun: [] } }));
  await applyOnce();
  const step = screen.getByRole('tabpanel', { name: 'VN3-1' });
  expect(await within(step).findByText('Step record failed: HTTP 502. Not run: nothing.')).toBeTruthy();
  await advance(30000);
  expect(sentAt).toHaveLength(1);
  expect(within(step).queryByText(/^Waiting for/)).toBeNull();
});

test('a 409 because an action runs waits and is sent again; any other HTTP error is sent once', async () => {
  fakeTime();
  const sentAt = applyReplies(() => json(409, { error: RUNNING_409 }), () => json(500, { error: 'spawn failed' }));
  await applyOnce();
  const step = screen.getByRole('tabpanel', { name: 'VN3-1' });
  expect(await within(step).findByText('Waiting for cycle (started 2026-12-31T10:00:00.000Z) to end')).toBeTruthy();
  await advanceUntil(() => sentAt.length === 2);
  expect(await within(step).findByText('POST /api/fleets/fleet/unblock/apply: 500 spawn failed')).toBeTruthy();
  expect(within(step).queryByText(/^Waiting for/)).toBeNull();
  await advance(30000);
  expect(sentAt).toHaveLength(2);
});

test('a 409 that names no running action is an error, sent once', async () => {
  fakeTime();
  const sentAt = applyReplies(() => json(409, { error: 'fleet fleet is closed' }));
  await applyOnce();
  expect(await screen.findByText('POST /api/fleets/fleet/unblock/apply: 409 fleet fleet is closed')).toBeTruthy();
  await advance(30000);
  expect(sentAt).toHaveLength(1);
});

test('after 15 minutes of waiting the step says Not applied with Retry, and sends nothing more until Retry', async () => {
  fakeTime();
  const sentAt = applyReplies(locked);
  await applyOnce();
  const step = screen.getByRole('tabpanel', { name: 'VN3-1' });
  await within(step).findByText(WAITING);
  await advanceUntil(() => sentAt.length === 2);
  // The clock passes the limit; the answer to the next request ends the wait.
  await advance(WAIT_MAX_MS);
  expect(await within(step).findByText('Not applied: cycle 2795559@kenr-tt-ubuntu started 2026-12-19T19:58:49.770Z did not end in 15 minutes; nothing written.')).toBeTruthy();
  expect(within(step).queryByText(WAITING)).toBeNull();
  const sent = sentAt.length;
  await advance(30000);
  expect(sentAt).toHaveLength(sent);
  fireEvent.click(within(step).getByRole('button', { name: 'Retry' }));
  expect(await within(step).findByText(WAITING)).toBeTruthy();
  expect(sentAt).toHaveLength(sent + 1);
});

test('closing the wizard does not stop the wait: the request is sent again, and opening it shows the step waiting', async () => {
  fakeTime();
  const sentAt = applyReplies(locked, recorded);
  const { unmount } = await applyOnce();
  await screen.findByText(WAITING);
  unmount();
  await advance(5000);
  expect(sentAt).toHaveLength(2);
  await advance(30000);
  expect(sentAt).toHaveLength(2);
});

test('a wizard closed by its open prop keeps the wait going too', async () => {
  fakeTime();
  const sentAt = applyReplies(locked);
  const data = { readOnly: false, items: listedVn3.items, lock: FREE };
  const { rerender } = await applyOnce();
  await screen.findByText(WAITING);
  rerender(<UnblockWizard open={false} fleetId="fleet" data={data} onClose={() => {}} />);
  await advance(5000);
  expect(sentAt).toHaveLength(2);
  rerender(<UnblockWizard open fleetId="fleet" data={data} onClose={() => {}} />);
  expect(caption('VN3-1').textContent).toBe('waiting');
});

// A1.0b (#613): the list follows the fleet, and Apply runs in the background.

test('the ask applied, the list read again holds neither it nor the refused item: that step says no longer blocked, and no preview is sent for it', async () => {
  // P1.2 parked on an open ask, refused ten commands: answering the last ask
  // removes BLOCKER.md, and the refused item goes with it.
  answers.apply = () => { serve([]); return json(200, { exit: 0, report: { dryRun: false, ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }, { step: 'unpark', ok: true, sha: 'a'.repeat(40) }] } }); };
  wizard({ readOnly: false, items: listedRefused.items });
  await previewed();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  // The wizard moves to the refused step at once.
  expect(screen.getByRole('tabpanel', { name: 'P1.2 refused' })).toBeTruthy();
  await waitFor(() => expect(caption('P1.2 refused') && caption('P1.2 refused').textContent).toBe('no longer blocked'));
  const step = screen.getByRole('tabpanel', { name: 'P1.2 refused' });
  expect(within(step).getByText('no longer blocked')).toBeTruthy();
  expect(within(footer()).queryByRole('button', { name: 'Preview' })).toBeNull();
  expect(within(footer()).queryByRole('button', { name: 'Apply' })).toBeNull();
  // The ask was applied here: it keeps its result.
  expect(caption('P1.2-a').textContent).toBe('applied');
  fireEvent.click(tab('P1.2-a'));
  expect(await screen.findByText('Applied: record, unpark.')).toBeTruthy();
  // Next on the gone step does not ask.
  fireEvent.click(tab('P1.2 refused'));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Next' }));
  expect(screen.queryByRole('dialog', { name: 'Continue without applying?' })).toBeNull();
  expect(screen.getByRole('tabpanel', { name: 'Run cycle' })).toBeTruthy();
  expect(posts('preview')).toHaveLength(1);
  expect(posts('preview')[0].item).toBe('ask:P1.2-a');
  expect(posts('apply')).toHaveLength(1);
});

test('a preview that answers the item is not listed reads the list again and marks the step', async () => {
  answers.preview = body => {
    if (body.item === 'alarm:escalation-cap#5') { serve(listed.items.filter(i => i.id !== body.item)); return json(200, { exit: 1, report: { error: `no blocked item ${body.item}; the items are ask:N3.4-a, held:6` }, stderrTail: 'fleet unblock: no blocked item\n' }); }
    return json(200, { exit: 0, report: { dryRun: true, plan: [] } });
  };
  wizard();
  fireEvent.click(tab('P2.2 escalation-cap'));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(caption('P2.2 escalation-cap') && caption('P2.2 escalation-cap').textContent).toBe('no longer blocked'));
  expect(within(footer()).queryByRole('button', { name: 'Preview' })).toBeNull();
});

test('a new item of the list read again gets a step, and the other steps keep their choice and note', async () => {
  wizard();
  fireEvent.change(within(screen.getByRole('tabpanel', { name: 'N3.4-a' })).getByRole('textbox', { name: /^Note/ }), { target: { value: 'kept' } });
  fireEvent.click(radio(/^\(a\) wait for #878/));
  const fresh = { ...listed.items[2], id: 'held:9', package: 'P9.9', decisionId: 'P9.9 hold', issue: 9 };
  answers.apply = () => { serve([...listed.items, fresh]); return json(200, { exit: 0, report: { dryRun: false, ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }] } }); };
  fireEvent.click(tab('P2.3 held'));
  await previewed();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-label'))).toEqual(['N3.4-a', 'P2.2 escalation-cap', 'P2.3 held', 'P9.9 held', 'Run cycle']));
  fireEvent.click(tab('N3.4-a'));
  expect(radio(/^\(a\) wait for #878/).checked).toBe(true);
  expect(within(screen.getByRole('tabpanel', { name: 'N3.4-a' })).getByRole('textbox', { name: /^Note/ }).value).toBe('kept');
});

// The gate of the first apply: a request the test answers when it chooses.
const gated = () => {
  const gates = [];
  answers.apply = body => new Promise(resolve => gates.push({ body, release: (status = 0) => resolve(status === 0
    ? json(200, { exit: 0, report: { dryRun: false, ran: [{ step: 'record', ok: true, url: 'https://example.invalid/1#c' }] } })
    : json(200, { exit: 1, report: { ran: [{ step: 'record', ok: false, error: 'HTTP 502' }], failed: { step: 'record', error: 'HTTP 502' }, notRun: [] } })) }));
  return gates;
};
const applyStep = async () => {
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
};

test('Apply on step 1 shows step 2 at once; step 2 is previewed and applied; its request goes out only when the first ends; both end applied', async () => {
  const gates = gated();
  wizard();
  await applyStep();
  expect(screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' })).toBeTruthy();
  expect(caption('N3.4-a').textContent).toBe('applying');
  // Step 2 is previewed while the first apply runs.
  await applyStep();
  expect(posts('preview').map(p => p.item)).toEqual(['ask:N3.4-a', 'alarm:escalation-cap#5']);
  expect(caption('P2.2 escalation-cap').textContent).toBe('queued');
  expect(screen.getByRole('tabpanel', { name: 'P2.3 held' })).toBeTruthy();
  expect(posts('apply')).toHaveLength(1);
  // Run cycle is off while two are pending.
  fireEvent.click(tab('Run cycle'));
  expect(within(screen.getByRole('tabpanel', { name: 'Run cycle' })).getByText('2 applies are pending: Run cycle is off until they end.')).toBeTruthy();
  expect(within(screen.getByRole('tabpanel', { name: 'Run cycle' })).getByRole('button', { name: 'Run cycle' }).disabled).toBe(true);
  // The browser warns before the page is left.
  const leave = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leave);
  expect(leave.defaultPrevented).toBe(true);
  // Closing and opening the wizard loses neither.
  cleanup();
  wizard();
  expect(caption('N3.4-a').textContent).toBe('applying');
  expect(caption('P2.2 escalation-cap').textContent).toBe('queued');
  await act(async () => { gates[0].release(); });
  await waitFor(() => expect(posts('apply')).toHaveLength(2));
  expect(posts('apply').map(p => p.item)).toEqual(['ask:N3.4-a', 'alarm:escalation-cap#5']);
  await act(async () => { gates[1].release(); });
  await waitFor(() => expect(caption('P2.2 escalation-cap').textContent).toBe('applied'));
  expect(caption('N3.4-a').textContent).toBe('applied');
  const after = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});

test('the first apply failing leaves the second to run; the failed step keeps its error', async () => {
  const gates = gated();
  wizard();
  await applyStep();
  await applyStep();
  await act(async () => { gates[0].release(1); });
  await waitFor(() => expect(posts('apply')).toHaveLength(2));
  await act(async () => { gates[1].release(); });
  await waitFor(() => expect(caption('P2.2 escalation-cap').textContent).toBe('applied'));
  expect(caption('N3.4-a').textContent).toBe('failed');
  fireEvent.click(tab('N3.4-a'));
  expect(screen.getByText('Step record failed: HTTP 502. Not run: nothing.')).toBeTruthy();
});

test('canceling a queued step sends no request for it', async () => {
  const gates = gated();
  wizard();
  await applyStep();
  await applyStep();
  fireEvent.click(tab('P2.2 escalation-cap'));
  expect(caption('P2.2 escalation-cap').textContent).toBe('queued');
  fireEvent.click(within(screen.getByRole('tabpanel', { name: 'P2.2 escalation-cap' })).getByRole('button', { name: 'Cancel' }));
  expect(caption('P2.2 escalation-cap')).toBeNull();
  await act(async () => { gates[0].release(); });
  await waitFor(() => expect(caption('N3.4-a').textContent).toBe('applied'));
  expect(posts('apply')).toHaveLength(1);
  expect(posts('apply')[0].item).toBe('ask:N3.4-a');
});

test('a request that is sent has no Cancel', async () => {
  gated();
  wizard();
  await applyStep();
  fireEvent.click(tab('N3.4-a'));
  expect(within(screen.getByRole('tabpanel', { name: 'N3.4-a' })).queryByRole('button', { name: 'Cancel' })).toBeNull();
});

// An ask of a package that was refused commands offers their rules.
const grantItem = () => ({
  ...listedRefused.items[0],
  recommended: 'a',
  options: [
    { key: 'a', label: 'allow the launch to Write /x/y.js and run it', steps: [{ kind: 'record' }, { kind: 'unpark' }] },
    { key: 'b', label: 'run the browser runner', steps: [{ kind: 'record' }, { kind: 'unpark' }] },
    { key: 'keep', label: 'Keep parked', hold: true, steps: [{ kind: 'record' }] },
  ],
});

test('an ask lists the package\'s refused rules as check boxes, none checked; a rule that writes files carries the warning', () => {
  wizard({ readOnly: false, items: [grantItem()] });
  const step = screen.getByRole('tabpanel', { name: 'P1.2-a' });
  const group = within(step).getByRole('group', { name: 'Also allow for this package' });
  const boxes = within(group).getAllByRole('checkbox');
  expect(boxes.map(b => b.checked)).toEqual(boxes.map(() => false));
  expect(boxes.map(b => b.closest('label').textContent)).toEqual(listedRefused.items[0].allowable);
  expect(within(group).getAllByText(/lets the worker write outside its lane\.$/).map(e => e.textContent)).toEqual(['Bash(sed -i *) lets the worker write outside its lane.']);
});

test('an option that grants a permission with no rule selected warns, and does not stop Apply; a checked rule is sent as allow', async () => {
  wizard({ readOnly: false, items: [grantItem()] });
  const warning = 'This option grants a permission, but no rule is selected: the worker will meet the same refusal.';
  expect(screen.getByText(warning)).toBeTruthy();
  // A preview with no rule, and Apply is enabled.
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  expect(posts('preview')).toEqual([{ item: 'ask:P1.2-a', option: 'a' }]);
  // A rule checked: the warning goes, the preview of the old choice is void, the body carries the rule.
  fireEvent.click(screen.getByRole('checkbox', { name: 'Bash(kill -0 *)' }));
  expect(screen.queryByText(warning)).toBeNull();
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(true);
  fireEvent.click(within(footer()).getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false));
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(posts('apply')).toEqual([{ item: 'ask:P1.2-a', option: 'a', allow: ['Bash(kill -0 *)'] }]));
  // An option that grants nothing: no warning.
  cleanup();
  resetUnblockQueues();
  wizard({ readOnly: false, items: [grantItem()] });
  fireEvent.click(radio('(b) run the browser runner'));
  expect(screen.queryByText(warning)).toBeNull();
});

// A0.5b: the refused item. unblock-items-refused.json is `fleet unblock list
// --json` on the refused-commands fixture fleet, P1.2 parked on an open ask and
// refused ten commands, one of them `sed -i` (tests/refused-commands.test.sh G
// checks the file against the list).
test('a refused item: a question to read, deny recommended, and the commands under Show the commands, closed at first', () => {
  wizard({ readOnly: false, items: listedRefused.items });
  expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-label'))).toEqual(['P1.2-a', 'P1.2 refused', 'Run cycle']);
  fireEvent.click(screen.getByRole('tab', { name: 'P1.2 refused' }));
  const step = screen.getByRole('tabpanel', { name: 'P1.2 refused' });
  const item = listedRefused.items[1];
  expect(item.refused).toHaveLength(10);
  expect(item.question.length).toBeLessThan(400);
  expect(within(step).getByText(item.question)).toBeTruthy();
  expect(item.question).toMatch(/^P1\.2 was refused 10 commands that no rule allows\. Allow .*\? Bash\(sed -i \*\) lets the worker write outside its lane\.$/);
  expect(radio('Do not allow: the worker does without (recommended)').checked).toBe(true);
  const toggle = within(step).getByRole('button', { name: 'Show the commands' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(within(step).queryByRole('list', { name: 'Refused commands' })).toBeNull();
  fireEvent.click(toggle);
  expect(within(step).getByRole('button', { name: 'Hide the commands' }).getAttribute('aria-expanded')).toBe('true');
  const rows = within(within(step).getByRole('list', { name: 'Refused commands' })).getAllByRole('listitem');
  expect(rows.map(r => r.textContent)).toEqual(item.refused.map(x => `${x.command} (${x.rule})`));
});

test('the app passes the lock it polls with the packages to the wizard', async () => {
  const { default: App } = await import('../src/App.jsx');
  const base = fetchMock.getMockImplementation();
  answers.list = () => json(200, { fleet: 'fleet', readOnly: false, items: listed.items, lock: FREE });
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/fleets') return json(200, { fleets: [{ id: 'fleet', repo: 'acme/host', epic: 1 }] });
    if (path.startsWith('/api/fleet-status')) return json(200, { fleets: { fleet: { closed: false } } });
    if (path === '/api/fleets/fleet/packages') return json(200, { fleet: 'fleet', fetchedAt: 'x', edges: [], packages: [], lock: HELD });
    return base(path, init);
  });
  window.history.replaceState(null, '', '#view=board');
  render(<App />);
  fireEvent.click(await within(screen.getByRole('banner')).findByRole('button', { name: 'Unblock (3 blocked)' }));
  await screen.findByRole('dialog', { name: 'Unblock fleet' });
  await previewed();
  expect(within(footer()).getByRole('button', { name: 'Apply' }).disabled).toBe(false);
  expect(screen.getByText(LOCK_NOTE)).toBeTruthy();
});

// UW.3 (#625): a finished fleet. The latch item of a fleet whose 19 packages
// are all merged (test/fixtures/unblock-items-finished.json, latchItem's own
// output) offers Close fleet through CloseFleetButton, and Stay latched is the
// recommended answer.
const CLOSE_CHECK = { exit: 0, report: { epic: 'acme/host#1', dryRun: true, closed: false, refusals: [], overridden: [], packages: 19 }, stdoutTail: '', stderrTail: '' };
const CLOSED = { exit: 0, report: { epic: 'acme/host#1', dryRun: false, closed: true, refusals: [], overridden: [], packages: 19 }, stdoutTail: '', stderrTail: '' };
const actionPosts = name => fetchMock.mock.calls.filter(([p, init]) => p === `/api/fleets/fleet/actions/${name}` && init.method === 'POST');
const serveClose = () => {
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/fleets') return json(200, { fleets: [{ id: 'fleet', repo: 'acme/host', epic: 1 }] });
    if (path === '/api/fleets/fleet/actions/close-check' && init.method === 'POST') return json(200, CLOSE_CHECK);
    if (path === '/api/fleets/fleet/actions/close' && init.method === 'POST') return json(200, CLOSED);
    return base(path, init);
  });
};

test('a finished fleet: the latch says all packages are merged, Stay latched is recommended, and Close fleet starts with a dry run', async () => {
  const { default: finished } = await import('./fixtures/unblock-items-finished.json');
  serveClose();
  wizard({ readOnly: false, items: finished.items });
  const step = screen.getByRole('tabpanel', { name: 'latched' });
  expect(within(step).getByText(/^All 19 packages are merged: the fleet is finished\./)).toBeTruthy();
  expect(radio('Stay latched (recommended)').checked).toBe(true);
  expect(radio('Resume')).toBeTruthy();
  fireEvent.click(await within(step).findByRole('button', { name: 'Close fleet' }));
  const dialog = await screen.findByRole('dialog', { name: 'Close fleet' });
  // The dry run comes first; nothing is closed until it is confirmed.
  await within(dialog).findByText(/^Close fleet fleet\? The final sync runs/);
  expect(actionPosts('close-check')).toHaveLength(1);
  expect(actionPosts('close')).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close fleet' }));
  await within(dialog).findByRole('region', { name: 'Result' });
  expect(actionPosts('close')).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  // After a close that succeeded: the wizard says so, and offers no Run cycle.
  const latched = await screen.findByRole('tabpanel', { name: 'latched' });
  expect(within(latched).getByText('The fleet is closed.')).toBeTruthy();
  expect(within(latched).queryByRole('button', { name: 'Close fleet' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Run cycle' }));
  const final = screen.getByRole('tabpanel', { name: 'Run cycle' });
  expect(within(final).getByText('The fleet is closed: no cycle runs.')).toBeTruthy();
  expect(within(final).queryByRole('button', { name: 'Run cycle' })).toBeNull();
});

test('Close fleet: a peer (read-only) has no button, and a latch that is not finished has none', async () => {
  const { default: finished } = await import('./fixtures/unblock-items-finished.json');
  const { default: latchedList } = await import('./fixtures/unblock-items-latched.json');
  serveClose();
  const view = wizard({ readOnly: true, reason: 'a peer', items: finished.items });
  expect(within(screen.getByRole('tabpanel', { name: 'latched' })).queryByRole('button', { name: 'Close fleet' })).toBeNull();
  view.unmount();
  wizard({ readOnly: false, items: latchedList.items });
  expect(within(screen.getByRole('tabpanel', { name: 'latched' })).queryByRole('button', { name: 'Close fleet' })).toBeNull();
  expect(actionPosts('close-check')).toHaveLength(0);
});

// A cycle that started after the wizard's last apply acts on its decisions.
// The lock's start is read from the lock (holder.startedAt, else its reason).
const lockStarted = ms => {
  const startedAt = new Date(ms).toISOString();
  return { held: true, holder: { pid: 77, host: 'h', startedAt }, reason: `cycle 77@h started ${startedAt} still holds the lock` };
};
const cycleAnswers = [];
const serveCycle = (...replies) => {
  cycleAnswers.length = 0;
  cycleAnswers.push(...replies);
  const base = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/fleets/fleet/actions/cycle' && init.method === 'POST') return cycleAnswers.shift()();
    return base(path, init);
  });
};
const cycleLocked = (startedAt) => () => json(200, { exit: 79, report: null, stderrTail: `fleet cycle: cycle 77@h started ${new Date(startedAt).toISOString()} still holds the lock\n`, stdoutTail: '' });
const cycleDone = () => json(200, { exit: 0, report: { cycleId: 'c1', outcome: 'movement', alarms: [] }, stdoutTail: '', stderrTail: '' });
// The first item applied, then the Run cycle step.
const appliedThenRunCycle = async lock => {
  const data = { readOnly: false, items: listed.items };
  const view = wizard(data);
  await previewed();
  fireEvent.click(within(footer()).getByRole('button', { name: 'Apply' }));
  fireEvent.click(tab('N3.4-a'));
  await screen.findByText('Applied: record, unpark, rework.');
  view.rerender(<UnblockWizard open fleetId="fleet" data={data} lock={lock} onClose={() => {}} />);
  fireEvent.click(tab('Run cycle'));
  return screen.getByRole('tabpanel', { name: 'Run cycle' });
};

test('Run cycle: a lock held by a cycle started after the last apply says it acts on the decisions, and sends nothing', async () => {
  serveCycle();
  const final = await appliedThenRunCycle(lockStarted(Date.now() + 60000));
  expect(within(final).getByText(/^The running cycle acts on the decisions \(cycle 77@h started \S+, after your last apply\)\. No second cycle is sent\.$/)).toBeTruthy();
  const button = within(final).getByRole('button', { name: 'Run cycle' });
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(actionPosts('cycle')).toHaveLength(0);
});

test('Run cycle: a lock held by a cycle started before the last apply is waited for, and then the cycle is sent', async () => {
  fakeTime();
  const before = Date.now() - 60000;
  serveCycle(cycleLocked(before), cycleDone);
  const final = await appliedThenRunCycle(lockStarted(before));
  expect(within(final).queryByText(/^The running cycle acts on the decisions/)).toBeNull();
  const button = within(final).getByRole('button', { name: 'Run cycle' });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run cycle' }));
  expect(await within(dialog).findByText(/^Waiting for cycle 77@h started \S+ to end/)).toBeTruthy();
  expect(actionPosts('cycle')).toHaveLength(1);
  await advance(5000);
  expect(await within(dialog).findByRole('region', { name: 'Result' })).toBeTruthy();
  expect(actionPosts('cycle')).toHaveLength(2);
});

test('Run cycle: a click waiting on an older cycle ends the wait when a cycle that started after the last apply holds the lock, and sends no second cycle', async () => {
  fakeTime();
  const before = Date.now() - 60000;
  const after = Date.now() + 60000;
  serveCycle(cycleLocked(before), cycleLocked(after), cycleDone);
  const final = await appliedThenRunCycle(lockStarted(before));
  fireEvent.click(within(final).getByRole('button', { name: 'Run cycle' }));
  const dialog = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run cycle' }));
  expect(await within(dialog).findByText(/^Waiting for cycle 77@h started \S+ to end/)).toBeTruthy();
  await advance(5000);
  expect(await within(dialog).findByText(/^The running cycle acts on the decisions \(cycle 77@h started \S+, after your last apply\)\. No second cycle is sent\.$/)).toBeTruthy();
  await advance(30000);
  expect(actionPosts('cycle')).toHaveLength(2);
});

test('Run cycle: a start time that cannot be read is treated as before', async () => {
  fakeTime();
  serveCycle(() => json(200, { exit: 79, report: null, stderrTail: 'fleet cycle: cycle 77@h started garbage still holds the lock\n', stdoutTail: '' }), cycleDone);
  const lock = { held: true, holder: { pid: 77, host: 'h', startedAt: 'garbage' }, reason: 'cycle 77@h started garbage still holds the lock' };
  const final = await appliedThenRunCycle(lock);
  expect(within(final).queryByText(/^The running cycle acts on the decisions/)).toBeNull();
  expect(within(final).getByRole('button', { name: 'Run cycle' }).disabled).toBe(false);
  fireEvent.click(within(final).getByRole('button', { name: 'Run cycle' }));
  const dialog = await screen.findByRole('dialog', { name: 'Run cycle' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run cycle' }));
  expect(await within(dialog).findByText(/^Waiting for cycle 77@h started garbage to end/)).toBeTruthy();
  await advance(5000);
  expect(await within(dialog).findByRole('region', { name: 'Result' })).toBeTruthy();
});
