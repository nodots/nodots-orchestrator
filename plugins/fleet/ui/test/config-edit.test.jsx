import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Config from '../src/views/Config.jsx';

// Editing the config (U2.4): Edit enables the form and the JSON tab; Save & run
// doctor sends PUT /api/fleets/:id/config with the file's own JSON, changed;
// Discard drops the changes.

const TOKEN = 'c'.repeat(64);

const raw = {
  repo: 'acme/host',
  epic: 1,
  targets: [{ repo: 'acme/api', localPath: './api', defaultBranch: 'main' }],
  workers: { a: { mode: 'local' } },
  stateDir: './state',
};
const loaded = {
  wipCap: 4, maxBudgetUsd: 25,
  models: { cheapest: 'haiku', default: null, strongest: 'opus' },
  repo: 'acme/host', epic: 1,
  targets: [{ repo: 'acme/api', localPath: '/fx/api', defaultBranch: 'main', ci: { gate: 'github-actions' } }],
  workers: { a: { mode: 'local' } },
  protectedBranches: [], reviewers: [], coordinators: [],
  worktreesDir: '/fx/worktrees', stateDir: '/fx/state', pluginRoot: '/fx/plugin', skillRoot: '/fx/plugin/skills/x',
  bins: { gh: 'gh', git: 'git', claude: 'claude' },
  workerIds: ['a'], ownedIds: ['a'],
};
const doctorBefore = {
  startedAt: '2026-11-29T08:00:00.000Z', exitCode: 0, signal: null, timedOut: false, passed: true,
  lines: [{ level: 'warn', text: 'coordinators: not set' }],
};
const doctorAfter = {
  startedAt: '2026-11-29T08:05:00.000Z', exitCode: 0, signal: null, timedOut: false, passed: true,
  lines: [{ level: 'ok', text: 'coordinators: octo' }],
};

let config;
let saveResponse;
let puts;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  config = { file: '/fx/fleet.config.json', raw, loaded };
  puts = [];
  saveResponse = body => {
    config = { ...config, raw: body, loaded: { ...loaded, ...body } };
    return new Response(JSON.stringify({ file: config.file, backup: '/fx/fleet.config.json.bak-1', doctor: doctorAfter }), { status: 200 });
  };
  vi.stubGlobal('fetch', vi.fn(async (path, init = {}) => {
    if (path === '/api/fleets/fleet/config' && init.method === 'PUT') {
      const body = JSON.parse(init.body);
      puts.push({ body, headers: init.headers });
      return saveResponse(body);
    }
    if (path === '/api/fleets/fleet/config') return new Response(JSON.stringify(config), { status: 200 });
    if (path === '/api/fleets/fleet/doctor') return new Response(JSON.stringify(doctorBefore), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const view = () => render(<Config fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
const field = name => screen.getByRole('textbox', { name });
async function startEditing() {
  view();
  await screen.findByRole('textbox', { name: 'repo' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
}

test('read-only until Edit; then the file\'s own keys are editable, derived and locked keys are not', async () => {
  view();
  await screen.findByRole('textbox', { name: 'repo' });
  expect(field('repo').disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save & run doctor' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(field('repo').disabled).toBe(false);
  expect(field('epic').disabled).toBe(false);
  // The field holds what the file holds: the relative path, not the resolved one.
  expect(field('targets[0].localPath').value).toBe('./api');
  expect(field('targets[0].localPath').disabled).toBe(false);
  // A key the file lacks shows its default, and is editable.
  expect(field('wipCap').value).toBe('4');
  expect(field('wipCap').disabled).toBe(false);
  for (const name of ['bins.gh', 'pluginRoot', 'workerIds[0]', 'skillRoot']) expect(field(name).disabled, name).toBe(true);
  expect(screen.getByRole('button', { name: 'Save & run doctor' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
});

test('Save sends the file with the change only: types kept, no default added', async () => {
  await startEditing();
  fireEvent.change(field('epic'), { target: { value: '7' } });
  fireEvent.change(field('targets[0].localPath'), { target: { value: './api2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save & run doctor' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0].body).toEqual({ ...raw, epic: 7, targets: [{ ...raw.targets[0], localPath: './api2' }] });
  expect(puts[0].headers['Content-Type']).toBe('application/json');
});

test('adding a coordinator saves it; the warning and the doctor WARN are gone after the save', async () => {
  await startEditing();
  const section = screen.getByRole('region', { name: 'Coordinators' });
  expect(within(section).getByRole('alert').textContent).toContain('coordinators is not set');
  fireEvent.change(within(section).getByRole('textbox', { name: 'New coordinator' }), { target: { value: 'octo' } });
  fireEvent.click(within(section).getByRole('button', { name: 'Add coordinator' }));
  expect(field('coordinators[0]').value).toBe('octo');
  fireEvent.click(screen.getByRole('button', { name: 'Save & run doctor' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0].body).toEqual({ ...raw, coordinators: ['octo'] });
  expect(await screen.findByText(/saved; the old file is at \/fx\/fleet\.config\.json\.bak-1/)).toBeTruthy();
  const panel = screen.getByRole('region', { name: 'Doctor' });
  await waitFor(() => expect(within(panel).getAllByRole('listitem').map(i => i.textContent)).toEqual(['okcoordinators: octo']));
  await waitFor(() => expect(within(screen.getByRole('region', { name: 'Coordinators' })).queryByRole('alert')).toBeNull());
  // Saved: back to read-only.
  expect(field('repo').disabled).toBe(true);
});

test('a refused save shows the server\'s message and keeps the edit', async () => {
  saveResponse = () => new Response(JSON.stringify({ error: 'fleet config: epic must be a positive issue number' }), { status: 422 });
  await startEditing();
  fireEvent.change(field('epic'), { target: { value: '-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save & run doctor' }));
  expect(await screen.findByText(/422 fleet config: epic must be a positive issue number/)).toBeTruthy();
  expect(field('epic').value).toBe('-1');
  expect(field('epic').disabled).toBe(false);
});

test('Discard drops the changes and sends nothing', async () => {
  await startEditing();
  fireEvent.change(field('repo'), { target: { value: 'acme/other' } });
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(field('repo').value).toBe('acme/host');
  expect(field('repo').disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(field('repo').value).toBe('acme/host');
  expect(puts).toHaveLength(0);
});

test('the JSON tab edits the file; JSON that does not parse is never sent', async () => {
  await startEditing();
  fireEvent.change(field('repo'), { target: { value: 'acme/other' } });
  fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));
  const box = screen.getByRole('textbox', { name: 'File JSON' });
  // The form's change is in the JSON.
  expect(JSON.parse(box.value)).toEqual({ ...raw, repo: 'acme/other' });
  fireEvent.change(box, { target: { value: '{ "repo": ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save & run doctor' }));
  expect(await screen.findByText(/the JSON does not parse/)).toBeTruthy();
  expect(puts).toHaveLength(0);
  // A JSON that does not parse keeps the JSON tab open.
  fireEvent.click(screen.getByRole('tab', { name: 'Form' }));
  expect(screen.getByRole('textbox', { name: 'File JSON' })).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'File JSON' }), { target: { value: JSON.stringify({ ...raw, epic: 9 }) } });
  fireEvent.click(screen.getByRole('button', { name: 'Save & run doctor' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0].body).toEqual({ ...raw, epic: 9 });
});
