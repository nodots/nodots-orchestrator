import { afterEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Dependencies from '../src/views/Dependencies.jsx';

// Rows in the shape GET /api/fleets/:id/packages returns (src/ui/model.js).
function pkg(over) {
  return {
    id: 'X', issue: 1, title: 'X', state: 'OPEN', status: 'cell:queued', worker: null,
    phase: 'Phase 1 · Core', branch: null, dependsOn: [], problems: [], pr: null, stamp: null,
    merged: false, session: false, deps: [], depsMerged: true, launchable: false,
    ...over,
  };
}

const dep = (id, issue, merged) => ({ branch: `feat/${id.toLowerCase()}`, id, issue, merged });

const packages = {
  fleet: 'fleet',
  fetchedAt: '2026-11-28T08:00:00.000Z',
  packages: [
    pkg({ id: 'A', issue: 1, title: 'A Base', status: 'cell:merged', merged: true }),
    pkg({ id: 'B', issue: 2, title: 'B Middle', status: 'cell:active', deps: [dep('A', 1, true)] }),
    pkg({ id: 'C', issue: 3, title: 'C Side', deps: [dep('A', 1, true)], launchable: true }),
    pkg({
      id: 'D', issue: 4, title: 'D Top', phase: 'Phase 2 · Ship', depsMerged: false,
      deps: [dep('B', 2, false), dep('C', 3, false), dep('A', 1, true), { branch: 'feat/gone', id: null, issue: null, merged: false }],
    }),
    pkg({ id: 'E', issue: 5, title: 'E Broken', phase: null, depsMerged: false, problems: ['SCOPE.json block is not valid JSON'] }),
  ],
  edges: [
    { from: 'A', to: 'B' },
    { from: 'A', to: 'C' },
    { from: 'B', to: 'D' },
    { from: 'C', to: 'D' },
    { from: 'A', to: 'D' },
  ],
};

afterEach(cleanup);

const view = () => render(<Dependencies fleet={{ id: 'fleet' }} packages={packages} />);
const edge = (from, to) => document.querySelector(`path[data-from="${from}"][data-to="${to}"]`);
const node = id => screen.getByRole('button', { name: new RegExp(`^${id.replace('.', '\\.')}\\b`) });

test('one path per edge; solid from a merged package, dashed otherwise', () => {
  view();
  expect(document.querySelectorAll('path[data-from]')).toHaveLength(packages.edges.length);
  expect(edge('A', 'B').getAttribute('stroke-dasharray')).toBeNull();
  expect(edge('B', 'D').getAttribute('stroke-dasharray')).toBeTruthy();
  expect(edge('C', 'D').getAttribute('stroke-dasharray')).toBeTruthy();
});

test('the critical path is marked on its packages and its edges, nowhere else', () => {
  view();
  const critical = [...document.querySelectorAll('[data-node][data-critical="true"]')].map(n => n.getAttribute('data-node'));
  expect(critical).toEqual(['B', 'D']);
  expect(edge('B', 'D').getAttribute('data-critical')).toBe('true');
  expect(edge('C', 'D').getAttribute('data-critical')).toBe('false');
  expect(edge('A', 'B').getAttribute('data-critical')).toBe('false');
  expect(screen.getByText('Critical path: B → D')).toBeTruthy();
});

test('one band per phase, labeled', () => {
  view();
  const bands = [...document.querySelectorAll('[data-band]')].map(b => b.getAttribute('data-band'));
  expect(bands).toEqual(['Phase 1 · Core', 'Phase 2 · Ship', 'No phase']);
});

test('hover lights the package and its upstream and downstream, and dims the rest', () => {
  view();
  fireEvent.mouseEnter(node('B'));
  const state = id => document.querySelector(`[data-node="${id}"]`).getAttribute('data-lit');
  expect(['A', 'B', 'C', 'D', 'E'].map(state)).toEqual(['true', 'true', 'false', 'true', 'false']);
  expect(edge('A', 'B').getAttribute('data-lit')).toBe('true');
  expect(edge('C', 'D').getAttribute('data-lit')).toBe('false');
  fireEvent.mouseLeave(node('B'));
  expect(document.querySelector('[data-node="C"]').getAttribute('data-lit')).toBeNull();
});

test('selecting a package lists its unmerged dependencies as Blocked by, what it unblocks, and the counts', () => {
  view();
  expect(screen.getByText('Select a package to see what it waits on and what it unblocks.')).toBeTruthy();
  fireEvent.click(node('D'));
  const panel = within(screen.getByRole('complementary', { name: 'D' }));
  const list = name => panel.getByRole('list', { name }).querySelectorAll('li');
  expect([...list('Blocked by')].map(li => li.textContent)).toEqual(['B #2', 'C #3', 'feat/gone (no package on this branch)']);
  expect(panel.getByText('Unblocks: nothing')).toBeTruthy();
  expect(panel.getByText('Upstream: 3')).toBeTruthy();
  expect(panel.getByText('Downstream: 0')).toBeTruthy();
  expect(node('D').getAttribute('aria-pressed')).toBe('true');

  fireEvent.click(node('A'));
  const a = within(screen.getByRole('complementary', { name: 'A' }));
  expect(a.getByText('Blocked by: nothing')).toBeTruthy();
  expect([...a.getByRole('list', { name: 'Unblocks' }).querySelectorAll('li')].map(li => li.textContent)).toEqual(['B #2', 'C #3', 'D #4']);
  expect(a.getByText('Downstream: 3')).toBeTruthy();
});

test('a package whose SCOPE.json cannot be read says its dependencies are unknown', () => {
  view();
  fireEvent.keyDown(node('E'), { key: 'Enter' });
  const panel = within(screen.getByRole('complementary', { name: 'E' }));
  expect(panel.getByText('Dependencies unknown: SCOPE.json block is not valid JSON')).toBeTruthy();
  expect(panel.getByText('Blocked by: unknown')).toBeTruthy();
  expect(panel.queryByText('Blocked by: nothing')).toBeNull();
});

test('a second click on the selected package clears the selection', () => {
  view();
  fireEvent.click(node('B'));
  expect(node('B').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(node('B'));
  expect(node('B').getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('complementary', { name: 'B' })).toBeNull();
});

test('a hover over C does not light A -> D, which skips C', () => {
  view();
  fireEvent.mouseEnter(node('C'));
  expect(edge('A', 'C').getAttribute('data-lit')).toBe('true');
  expect(edge('C', 'D').getAttribute('data-lit')).toBe('true');
  expect(edge('A', 'D').getAttribute('data-lit')).toBe('false');
});

test('a fleet with no packages says so', () => {
  render(<Dependencies fleet={{ id: 'fleet' }} packages={{ ...packages, packages: [], edges: [] }} />);
  expect(screen.getByText('Critical path: none, the fleet has no packages')).toBeTruthy();
});

test('the launchable package is marked as the next to dispatch', () => {
  view();
  expect(node('C').getAttribute('aria-label')).toBe('C, launchable');
  expect(document.querySelector('[data-node="C"]').getAttribute('data-launchable')).toBe('true');
  expect(document.querySelector('[data-node="B"]').getAttribute('data-launchable')).toBe('false');
});

test('a dependency cycle is shown as an error, not drawn', () => {
  const cyclic = { ...packages, edges: [...packages.edges, { from: 'D', to: 'B' }] };
  render(<Dependencies fleet={{ id: 'fleet' }} packages={cyclic} />);
  expect(screen.getByRole('alert').textContent).toMatch(/dependency cycle: B -> D -> B/);
  expect(document.querySelector('path[data-from]')).toBeNull();
});
