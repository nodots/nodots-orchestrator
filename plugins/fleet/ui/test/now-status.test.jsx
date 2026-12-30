import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Status from '../src/components/now/Status.jsx';
import { attention } from '../src/attention.js';
import { statusOf } from '../src/status.js';
import programJ from './fixtures/status/program-j.json';

// The Status block of the Now view (A0.6): one block per fleet, from what
// ui/src/status.js gives for it.

afterEach(cleanup);

const fleet = (id, over = {}) => ({ id, peer: false, repo: 'acme/host', epic: 1, color: 'teal', targets: ['acme/web'], workers: { a: 'local' }, ...over });
const line = (kind, text, over = {}) => ({ kind, text, title: text, ...over });
const st = (state, headline, lines, forYou = 0) => ({ state, headline, title: headline, lines, forYou });
const NOTHING = line('you', 'Nothing for you to do');
const forYou = n => line('you', `${n} for you`, { link: 'needs-you' });

const RUNNING = st('running', 'Running: 1 worker', [line('progress', '1 of 3 merged; left: P1, P2'), line('running', 'P1 runs, attempt 1, 3 min'), NOTHING]);
const STUCK = st('stuck', 'Stuck on 1 decision', [line('progress', '0 of 1 merged; left: Q1'), line('stuck', 'Q1 is stuck: Which of the two?'), forYou(1)], 1);
const DONE = st('done', 'Done: every package merged', [line('progress', '4 of 4 merged'), NOTHING]);
const UNREAD = st('unread', 'Cannot be read: packages: HTTP 502', [line('you', 'Not known whether anything is for you')], null);
const STOPPED = st('stopped', 'Stopped: 3 consecutive cycles without movement', [forYou(1)], 1);

const blocks = () => screen.getAllByRole('region').map(r => r.getAttribute('aria-label'));
const block = id => screen.getByRole('region', { name: `status of fleet ${id}` });

test('one block per fleet: the dot and the name first, then the headline and the lines', () => {
  render(<Status entries={[{ fleet: fleet('web'), status: RUNNING }]} />);
  const b = block('web');
  const head = within(b).getByRole('heading', { name: /web/ });
  // The dot comes first, then the name, then the headline.
  expect(head.firstElementChild.getAttribute('data-fleet-dot')).toBe('teal');
  expect(head.textContent).toBe('webRunning: 1 worker');
  expect(within(b).getAllByRole('listitem').map(li => li.textContent)).toEqual(['1 of 3 merged; left: P1, P2', 'P1 runs, attempt 1, 3 min', 'Nothing for you to do']);
});

test('the fleets that need the operator come before the others, each group in the order given', () => {
  render(<Status entries={[
    { fleet: fleet('running'), status: RUNNING },
    { fleet: fleet('done'), status: DONE },
    { fleet: fleet('stuck'), status: STUCK },
    { fleet: fleet('unread'), status: UNREAD },
    { fleet: fleet('stopped'), status: STOPPED },
  ]} />);
  expect(blocks()).toEqual(['status of fleet stuck', 'status of fleet unread', 'status of fleet stopped', 'status of fleet running', 'status of fleet done']);
});

test('a fleet that is done is one line', () => {
  render(<Status entries={[{ fleet: fleet('done'), status: DONE }]} />);
  const b = block('done');
  expect(within(b).queryByRole('list')).toBe(null);
  expect(b.textContent).toBe('doneDone: every package merged');
});

test('a cut line has the whole text in its title; a whole one has none', () => {
  const whole = `Q1 is stuck: ${'a long question '.repeat(20)}?`;
  const cut = `${whole.slice(0, 150)}…`;
  render(<Status entries={[{ fleet: fleet('web'), status: st('stuck', 'Stuck on 1 decision', [{ kind: 'stuck', text: cut, title: whole }, forYou(1)], 1) }]} />);
  const [first, second] = within(block('web')).getAllByRole('listitem');
  expect(first.textContent).toBe(cut);
  expect(first.getAttribute('title')).toBe(whole);
  expect(second.hasAttribute('title')).toBe(false);
});

test('"<n> for you" links to Needs you; "Nothing for you to do" is no link', () => {
  const onNeedsYou = vi.fn();
  render(<Status onNeedsYou={onNeedsYou} entries={[{ fleet: fleet('stuck'), status: STUCK }, { fleet: fleet('web'), status: RUNNING }]} />);
  fireEvent.click(within(block('stuck')).getByRole('button', { name: '1 for you' }));
  expect(onNeedsYou).toHaveBeenCalledTimes(1);
  expect(onNeedsYou).toHaveBeenCalledWith('stuck');
  expect(within(block('web')).queryByRole('button')).toBe(null);
  expect(within(block('web')).getByText('Nothing for you to do')).toBeTruthy();
});

test('a fleet that cannot be read shows its error, and never "Nothing for you to do"', () => {
  render(<Status entries={[{ fleet: fleet('unread'), status: UNREAD }]} />);
  const b = block('unread');
  expect(b.textContent).toContain('Cannot be read: packages: HTTP 502');
  expect(b.textContent).toContain('Not known whether anything is for you');
  expect(b.textContent).not.toContain('Nothing for you to do');
});

test('a fleet with no color has no dot, and its name still comes first', () => {
  render(<Status entries={[{ fleet: fleet('plain', { color: null }), status: RUNNING }]} />);
  const head = within(block('plain')).getByRole('heading');
  expect(head.querySelector('[data-fleet-dot]')).toBe(null);
  expect(head.textContent).toBe('plainRunning: 1 worker');
});

test('no fleet: nothing is rendered', () => {
  const { container } = render(<Status entries={[]} />);
  expect(container.textContent).toBe('');
});

test('program J on 2026-12-30 18:58Z, from the reads to the page', () => {
  const now = Date.parse(programJ.now);
  const f = programJ.fleets[0];
  const att = attention({ fleets: programJ.fleets, inbox: programJ.inbox, packages: programJ.packages, sessions: programJ.sessions, configs: programJ.configs, blockers: programJ.blockers, now });
  const status = statusOf({ fleet: f, packages: programJ.packages[f.id], sessions: programJ.sessions[f.id], attention: att, lastCycle: programJ.lastCycle, now });
  render(<Status entries={[{ fleet: f, status }]} onNeedsYou={() => {}} />);
  const b = block('exception-record-j');
  expect(within(b).getByRole('heading').textContent).toBe('exception-record-jStuck on 1 decision');
  const items = within(b).getAllByRole('listitem').map(li => li.textContent);
  expect(items[0]).toBe('10 of 12 merged; left: J0.10, JV0');
  expect(items[1]).toMatch(/^J0\.10 is stuck: PR #583 is red/);
  expect(items[2]).toMatch(/^The worker recommends for J0\.10: a: /);
  expect(items[3]).toBe('JV0 waits for J0.10');
  expect(within(b).getByRole('button', { name: '1 for you' })).toBeTruthy();
});
