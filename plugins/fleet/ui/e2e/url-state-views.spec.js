// B0.9: the selections inside a view live in the URL fragment, against the
// fixture fleet of U0.3 through the real fleet-ui server. On Cycles, the
// outcome filter and the selected record survive a reload; on the Board, Not a
// package shown survives a reload.
//
// Like url-state.spec.js, this file starts its own e2e/server.js on a free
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

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

const hashParams = page => page.evaluate(() => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1))));
const nav = page => page.getByRole('navigation', { name: 'Views' });

// The fixture's records with outcome alarm, newest first
// (tests/fixtures/ui/fleet/state/cycles/): the second is 0004.
const SECOND_ALARM = '20261127T080000Z-0004';

test('on Cycles with outcome alarm and the second record selected, a reload shows the same filter and record', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await nav(page).getByRole('button', { name: 'Cycles' }).click();
  const list = page.getByRole('list', { name: 'Cycle records' });
  await expect(list.getByRole('button')).toHaveCount(5);

  await page.getByLabel('Outcome').selectOption('alarm');
  await expect(list.getByRole('button')).toHaveCount(4);
  await list.getByRole('button').nth(1).click();
  await expect(list.getByRole('button', { name: SECOND_ALARM })).toHaveClass(/Mui-selected/);
  expect(await hashParams(page)).toEqual({ view: 'cycles', outcome: 'alarm', cycle: SECOND_ALARM });

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
  await expect(list.getByRole('button')).toHaveCount(4);
  await expect(page.getByLabel('Outcome')).toHaveValue('alarm');
  await expect(list.getByRole('button', { name: SECOND_ALARM })).toHaveClass(/Mui-selected/);
  await expect(list.getByRole('button').nth(0)).not.toHaveClass(/Mui-selected/);
  await expect(page.getByRole('region', { name: `Cycle ${SECOND_ALARM}` })).toBeVisible();
  expect(await hashParams(page)).toEqual({ view: 'cycles', outcome: 'alarm', cycle: SECOND_ALARM });
  expect(errors).toEqual([]);
});

test('on the Board with Not a package shown, a reload keeps it shown', async ({ page }) => {
  const errors = watchErrors(page);
  // An open issue that is not a package, added to the fixture's packages so
  // the Board has a Not a package toggle.
  await page.route('**/api/fleets/*/packages', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.packages.push({
      id: '#9901', issue: 9901, title: 'A question, not a package', state: 'OPEN', status: null, worker: null,
      package: false, problems: [], pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false,
    });
    await route.fulfill({ response, json: body });
  });
  await page.goto(url);
  // Now is the default view; open the Board.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  const show = page.getByRole('button', { name: /^Show Not a package \(\d+\)$/ });
  await show.click();
  const region = page.getByRole('region', { name: 'Not a package' });
  await expect(region.getByRole('article', { name: '#9901' })).toBeVisible();
  expect(await hashParams(page)).toEqual({ view: 'board', other: '1' });

  await page.reload();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  await expect(region.getByRole('article', { name: '#9901' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Hide Not a package \(\d+\)$/ })).toHaveAttribute('aria-expanded', 'true');
  expect(await hashParams(page)).toEqual({ view: 'board', other: '1' });
  expect(errors).toEqual([]);
});
