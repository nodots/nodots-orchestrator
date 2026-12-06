import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import Board, { ciSummary } from '../src/views/Board.jsx';

// A Board card shows the PR head's CI rollup (src/ui/model.js ciOf) next to an
// open PR: failing, running or passing, with the counts.
const TOKEN = 'c'.repeat(64);
const pr = (n, ci, state = 'OPEN') => ({ repo: 'acme/api', number: n, head: 'a'.repeat(40), state, isDraft: false, url: `https://example.invalid/acme/api/pull/${n}`, ci });
function pkg(over) {
  return {
    id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:active', worker: null,
    phase: null, branch: null, dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: false, deps: [], depsMerged: true, launchable: false, ...over,
  };
}
const packages = {
  fleet: 'fleet', fetchedAt: '2026-12-06T05:00:00.000Z', edges: [],
  packages: [
    pkg({ id: 'R', issue: 1, pr: pr(1, { state: 'PENDING', pass: 2, fail: 0, pending: 13 }) }),
    pkg({ id: 'F', issue: 2, pr: pr(2, { state: 'FAILURE', pass: 14, fail: 1, pending: 0 }) }),
    pkg({ id: 'P', issue: 3, status: 'cell:awaiting-review', pr: pr(3, { state: 'SUCCESS', pass: 15, fail: 0, pending: 0 }) }),
    pkg({ id: 'N', issue: 4, pr: pr(4, null) }),
    pkg({ id: 'M', issue: 5, status: 'cell:merged', merged: true, pr: pr(5, { state: 'SUCCESS', pass: 3, fail: 0, pending: 0 }, 'MERGED') }),
  ],
};

beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sessions: [], dispatches: {} }), { status: 200 })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

const card = id => screen.getByRole('article', { name: id });

test('ciSummary: failing beats running beats passing, with the counts', () => {
  expect(ciSummary(null)).toBeNull();
  expect(ciSummary({ state: 'PENDING', pass: 2, fail: 1, pending: 3 })).toMatchObject({ key: 'fail', label: 'CI failing', detail: '2 pass, 1 fail, 3 pending of 6' });
  expect(ciSummary({ state: 'PENDING', pass: 2, fail: 0, pending: 13 })).toMatchObject({ key: 'pending', label: 'CI running', detail: '2 pass, 13 pending of 15' });
  expect(ciSummary({ state: 'SUCCESS', pass: 15, fail: 0, pending: 0 })).toMatchObject({ key: 'pass', label: 'CI passing', detail: '15 pass of 15' });
  expect(ciSummary({ state: 'ERROR', pass: 0, fail: 0, pending: 0 }).key).toBe('fail');
});

test('each open PR card names its CI state and counts', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(within(card('R')).getByLabelText('CI running: 2 pass, 13 pending of 15')).toBeTruthy();
  expect(within(card('F')).getByLabelText('CI failing: 14 pass, 1 fail of 15')).toBeTruthy();
  expect(within(card('P')).getByLabelText('CI passing: 15 pass of 15')).toBeTruthy();
  expect(within(card('R')).getByRole('link', { name: 'acme/api#1' })).toBeTruthy();
});

test('no chip when the forge reports no checks, or the PR is merged', () => {
  render(<Board fleet={{ id: 'fleet' }} packages={packages} />);
  expect(within(card('N')).queryByText(/^CI /)).toBeNull();
  expect(within(card('M')).queryByText(/^CI /)).toBeNull();
});
