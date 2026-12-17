// B0.8: the shell's state lives in the URL fragment, against the fixture fleet
// of U0.3 through the real fleet-ui server. A reload, or a copied link, opens
// the same view, nav and Show closed fleets; Back and Forward move between
// views; the URL fleet-ui prints, with &view=cycles after its token, opens
// Cycles, and a later write leaves no token in the hash.
//
// Like nav-rail.spec.js, this file starts its own e2e/server.js on a free
// loopback port and reads the URL, session token in its fragment, from its
// output.
/* global window */ // read inside page.evaluate, in the browser
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

let server = null;
let url = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const port = await freePort();
  server = spawn(process.execPath, [join(uiDir, 'e2e', 'server.js')], {
    cwd: uiDir,
    env: { ...process.env, FLEET_UI_E2E_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', c => { stderr += c; });
  url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`e2e/server.js printed no URL in 150 s; stderr:\n${stderr}`)), 150_000);
    createInterface({ input: server.stdout }).on('line', line => {
      if (/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/.test(line)) { clearTimeout(timer); resolve(line); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`e2e/server.js exited ${code} before printing a URL; stderr:\n${stderr}`)); });
  });
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
});

function watch(page) {
  const errors = [];
  const api = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', r => { if (new URL(r.url()).pathname.startsWith('/api/')) api.push([new URL(r.url()).pathname, r.status()]); });
  return { errors, api };
}

const hashParams = page => page.evaluate(() => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1))));
const nav = page => page.getByRole('navigation', { name: 'Views' });

test('on Cycles, the nav collapsed and closed fleets shown, a reload shows the same view, rail and switch', async ({ page }) => {
  const { errors } = watch(page);
  // The fixture fleet's epic is open; GET /api/fleet-status answers it closed
  // here, so the page has a closed fleet and its Show closed fleets switch.
  await page.route('**/api/fleet-status*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    for (const id of Object.keys(body.fleets)) body.fleets[id] = { ...body.fleets[id], closed: true };
    await route.fulfill({ response, json: body });
  });
  await page.goto(url);
  const toggle = page.getByRole('checkbox', { name: /^Show closed fleets/ });
  await expect(page.getByText(/^Every fleet here is closed/)).toBeVisible();
  await toggle.check();
  await expect(page.getByRole('heading', { name: 'Now', level: 2 })).toBeVisible();
  await nav(page).getByRole('button', { name: 'Cycles' }).click();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(nav(page)).toHaveAttribute('data-collapsed', 'true');
  expect(await hashParams(page)).toEqual({ view: 'cycles', closed: '1', nav: 'rail' });

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
  await expect(nav(page)).toHaveAttribute('data-collapsed', 'true');
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeChecked();
  expect(await hashParams(page)).toEqual({ view: 'cycles', closed: '1', nav: 'rail' });
  expect(errors).toEqual([]);
});

test('Back after Board to Cycles returns to the Board; Forward returns to Cycles', async ({ page }) => {
  const { errors } = watch(page);
  await page.goto(url);
  // Now is the default view; open the Board.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  await nav(page).getByRole('button', { name: 'Cycles' }).click();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();

  // A toggle is a setting, not a place: Back and Forward leave the rail.
  await page.getByRole('button', { name: 'Collapse navigation' }).click();

  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  await expect(nav(page)).toHaveAttribute('data-collapsed', 'true');
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
  await expect(nav(page)).toHaveAttribute('data-collapsed', 'true');
  expect(await hashParams(page)).toEqual({ view: 'cycles', nav: 'rail' });
  expect(errors).toEqual([]);
});

test('the printed URL with &view=cycles opens Cycles; after a view change the hash has no token and API calls succeed', async ({ page }) => {
  const { errors, api } = watch(page);
  await page.goto(`${url}&view=cycles`);
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();

  await nav(page).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  const hash = await page.evaluate(() => window.location.hash);
  expect(new URLSearchParams(hash.slice(1)).has('token')).toBe(false);
  expect(hash).not.toContain(url.split('#token=')[1]);
  expect(await hashParams(page)).toEqual({ view: 'board' });

  // A later read still carries the token from sessionStorage.
  await page.getByRole('button', { name: 'Dry run' }).waitFor();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  expect(api.length).toBeGreaterThan(0);
  expect(api.filter(([, status]) => status >= 400)).toEqual([]);
  expect(errors).toEqual([]);
});
