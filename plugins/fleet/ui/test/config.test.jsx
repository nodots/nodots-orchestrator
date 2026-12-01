import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Config, { leaves } from '../src/views/Config.jsx';

const TOKEN = 'c'.repeat(64);

// A config in the shape GET /api/fleets/:id/config returns (src/ui/routes/config.js).
const raw = {
  repo: 'acme/host',
  epic: 1,
  targets: [{ repo: 'acme/api', localPath: './api', defaultBranch: 'main' }],
  workers: { a: { mode: 'local' }, jack: { mode: 'external' } },
  stateDir: './state',
};
const loaded = {
  wipCap: 4, permissionMode: 'acceptEdits', maxBudgetUsd: 25, sessionTimeoutMinutes: 120,
  maxEscalations: 2, noMovementLimit: 3, approvalEnforcement: 'off', readyForReview: false,
  models: { cheapest: 'haiku', default: null, strongest: 'opus' },
  repo: 'acme/host', epic: 1,
  targets: [{ repo: 'acme/api', localPath: '/fx/api', defaultBranch: 'main', ci: { gate: 'github-actions' } }],
  workers: { a: { mode: 'local' }, jack: { mode: 'external' } },
  protectedBranches: [], reviewers: [], coordinators: [],
  worktreesDir: '/fx/worktrees', stateDir: '/fx/state',
  bins: { gh: 'gh', git: 'git', claude: 'claude' },
  workerIds: ['a', 'jack'], ownedIds: ['a'],
  somethingNew: 'x',
};
const doctor = {
  startedAt: '2026-11-29T08:00:00.000Z', exitCode: 1, signal: null, timedOut: false, passed: false,
  lines: [
    { level: 'ok', text: 'gh (gh): gh version 2.0.0' },
    { level: 'warn', text: 'coordinators: not set' },
    { level: 'fail', text: 'label cell:queued: run bootstrap-github-labels.sh' },
    { level: 'stderr', text: 'a note' },
  ],
};

let config;
let doctorResponse;
let fetchMock;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  config = { file: '/fx/fleet.config.json', raw, loaded };
  doctorResponse = () => new Response(JSON.stringify(doctor), { status: 200 });
  fetchMock = vi.fn(async (path) => {
    if (path === '/api/fleets/fleet/config') return new Response(JSON.stringify(config), { status: 200 });
    if (path === '/api/fleets/fleet/doctor') return doctorResponse();
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const view = () => render(<Config fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);

test('leaves: one path per value, an empty list or map is a leaf of its own', () => {
  expect(leaves({ a: [{ b: 1 }, { c: null }], d: [], e: {} })).toEqual([
    ['a[0].b', 1], ['a[1].c', null], ['d', []], ['e', {}],
  ]);
});

test('the sections, in order, and every key of the config in a disabled field', async () => {
  view();
  await screen.findByRole('textbox', { name: 'repo' });
  const form = screen.getByRole('form', { name: 'Config' });
  const sections = within(form).getAllByRole('region').map(r => r.getAttribute('aria-label'));
  expect(sections).toEqual(['Program', 'Coordinators', 'Targets', 'Workers', 'Models and sessions', 'Escalation', 'Review', 'Paths', 'Other']);
  for (const [path] of leaves(loaded)) {
    const field = within(form).getByRole('textbox', { name: path });
    expect(field.disabled, path).toBe(true);
  }
  expect(within(screen.getByRole('region', { name: 'Targets' })).getByRole('textbox', { name: 'targets[0].localPath' }).value).toBe('/fx/api');
  expect(within(screen.getByRole('region', { name: 'Other' })).getByRole('textbox', { name: 'somethingNew' }).value).toBe('x');
  expect(screen.getByRole('textbox', { name: 'models.default' }).value).toBe('null');
});

test('a value the file sets differently, or not at all, says so', async () => {
  view();
  const local = await screen.findByRole('textbox', { name: 'targets[0].localPath' });
  expect(local.getAttribute('aria-describedby')).toBeTruthy();
  expect(document.getElementById(local.getAttribute('aria-describedby')).textContent).toBe('in the file: ./api');
  const wip = screen.getByRole('textbox', { name: 'wipCap' });
  expect(document.getElementById(wip.getAttribute('aria-describedby')).textContent).toBe('not in the file');
  expect(screen.getByRole('textbox', { name: 'repo' }).getAttribute('aria-describedby')).toBeNull();
});

test('no coordinators: the X-D1 warning', async () => {
  view();
  const section = await screen.findByRole('region', { name: 'Coordinators' });
  expect(within(section).getByRole('alert').textContent).toContain('coordinators is not set');
});

test('coordinators set: no warning', async () => {
  config = { ...config, loaded: { ...loaded, coordinators: ['alice'] } };
  view();
  const section = await screen.findByRole('region', { name: 'Coordinators' });
  expect(within(section).getByRole('textbox', { name: 'coordinators[0]' }).value).toBe('alice');
  expect(within(section).queryByRole('alert')).toBeNull();
});

test('the JSON tab shows the file and the loaded config', async () => {
  view();
  await screen.findByRole('textbox', { name: 'repo' });
  fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));
  expect(JSON.parse(screen.getByLabelText('File JSON').textContent)).toEqual(raw);
  expect(JSON.parse(screen.getByLabelText('Loaded JSON').textContent)).toEqual(loaded);
  expect(screen.queryByRole('form', { name: 'Config' })).toBeNull();
});

test('the doctor panel: each line with its level, and the verdict', async () => {
  view();
  const panel = await screen.findByRole('region', { name: 'Doctor' });
  const items = await within(panel).findAllByRole('listitem');
  expect(items.map(i => i.textContent)).toEqual([
    'okgh (gh): gh version 2.0.0',
    'warncoordinators: not set',
    'faillabel cell:queued: run bootstrap-github-labels.sh',
    'stderra note',
  ]);
  expect(within(panel).getByText('doctor failed (exit 1)')).toBeTruthy();
});

test('a doctor that passed, and one that timed out', async () => {
  doctorResponse = () => new Response(JSON.stringify({ ...doctor, exitCode: 0, passed: true }), { status: 200 });
  view();
  const panel = await screen.findByRole('region', { name: 'Doctor' });
  expect(await within(panel).findByText('doctor passed')).toBeTruthy();
  cleanup();
  doctorResponse = () => new Response(JSON.stringify({ ...doctor, exitCode: null, signal: 'SIGKILL', timedOut: true }), { status: 200 });
  view();
  const again = await screen.findByRole('region', { name: 'Doctor' });
  expect(await within(again).findByText('doctor did not finish in time and was stopped')).toBeTruthy();
});

test('a failed read is shown, never an empty config', async () => {
  config = null;
  fetchMock.mockImplementation(async (path) => {
    if (path === '/api/fleets/fleet/config') return new Response(JSON.stringify({ error: 'config cannot be read' }), { status: 422 });
    return new Response(JSON.stringify({ error: 'doctor could not be started' }), { status: 502 });
  });
  view();
  expect((await screen.findByText(/422 config cannot be read/)).textContent).toContain('/api/fleets/fleet/config');
  expect(await screen.findByText(/502 doctor could not be started/)).toBeTruthy();
  expect(screen.queryByRole('form', { name: 'Config' })).toBeNull();
});
