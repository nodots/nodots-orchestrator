import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Config from '../src/views/Config.jsx';
import { COLOR_NAMES } from '../src/palette.js';

// The fleet color in the Config view (G0.3): a row of ten named swatches. Read
// only until Edit; then choosing one puts it in the draft, and Save & run
// doctor sends it through PUT /api/fleets/:id/config, the existing save path.

const TOKEN = 'c'.repeat(64);

const raw = {
  repo: 'acme/host',
  epic: 1,
  targets: [{ repo: 'acme/api', localPath: './api', defaultBranch: 'main' }],
  workers: { a: { mode: 'local' } },
};
// The file sets no color: the loaded config carries defaultColor's.
const loaded = {
  wipCap: 4,
  repo: 'acme/host', epic: 1, color: 'blue',
  targets: [{ repo: 'acme/api', localPath: '/fx/api', defaultBranch: 'main', ci: { gate: 'github-actions' } }],
  workers: { a: { mode: 'local' } },
  protectedBranches: [], reviewers: [], coordinators: ['octo'],
  worktreesDir: '/fx/worktrees', stateDir: '/fx/state', pluginRoot: '/fx/plugin',
  bins: { gh: 'gh', git: 'git', claude: 'claude' },
  workerIds: ['a'], ownedIds: ['a'],
};
const doctor = {
  startedAt: '2026-12-26T08:00:00.000Z', exitCode: 0, signal: null, timedOut: false, passed: true,
  lines: [{ level: 'ok', text: 'config: valid' }],
};

let config;
let puts;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  config = { file: '/fx/fleet.config.json', raw, loaded };
  puts = [];
  vi.stubGlobal('fetch', vi.fn(async (path, init = {}) => {
    if (path === '/api/fleets/fleet/config' && init.method === 'PUT') {
      const body = JSON.parse(init.body);
      puts.push(body);
      config = { ...config, raw: body, loaded: { ...loaded, ...body } };
      return new Response(JSON.stringify({ file: config.file, backup: '/fx/fleet.config.json.bak-1', doctor }), { status: 200 });
    }
    if (path === '/api/fleets/fleet/config') return new Response(JSON.stringify(config), { status: 200 });
    if (path === '/api/fleets/fleet/doctor') return new Response(JSON.stringify(doctor), { status: 200 });
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const view = () => render(<Config fleet={{ id: 'fleet' }} packages={{ packages: [] }} />);
const swatches = () => within(screen.getByRole('radiogroup', { name: 'color' }));

test('the color shows as ten named swatches, the loaded color checked, read-only until Edit', async () => {
  view();
  await screen.findByRole('radiogroup', { name: 'color' });
  const radios = swatches().getAllByRole('radio');
  expect(radios.map(r => r.getAttribute('aria-label'))).toEqual([...COLOR_NAMES]);
  for (const name of COLOR_NAMES) expect(swatches().getByText(name)).toBeTruthy();
  expect(swatches().getByRole('radio', { name: 'blue' }).getAttribute('aria-checked')).toBe('true');
  expect(radios.filter(r => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  expect(radios.every(r => r.disabled)).toBe(true);
  expect(screen.getByText('not in the file: the default')).toBeTruthy();
  // The color is not also shown as a text field.
  expect(screen.queryByRole('textbox', { name: 'color' })).toBeNull();
});

test('choosing a swatch sends a config with the new color through the config save path', async () => {
  view();
  await screen.findByRole('radiogroup', { name: 'color' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const teal = swatches().getByRole('radio', { name: 'teal' });
  expect(teal.disabled).toBe(false);
  fireEvent.click(teal);
  expect(teal.getAttribute('aria-checked')).toBe('true');
  expect(swatches().getByRole('radio', { name: 'blue' }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Save & run doctor' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0]).toEqual({ ...raw, color: 'teal' });
  // After the save, the file has the color and the view shows it read-only.
  await waitFor(() => expect(swatches().getByRole('radio', { name: 'teal' }).getAttribute('aria-checked')).toBe('true'));
  expect(swatches().getByRole('radio', { name: 'teal' }).disabled).toBe(true);
  expect(screen.queryByText('not in the file: the default')).toBeNull();
});

test('Discard drops a chosen color: nothing is sent', async () => {
  view();
  await screen.findByRole('radiogroup', { name: 'color' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.click(swatches().getByRole('radio', { name: 'pink' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(swatches().getByRole('radio', { name: 'blue' }).getAttribute('aria-checked')).toBe('true');
  expect(puts).toHaveLength(0);
});
