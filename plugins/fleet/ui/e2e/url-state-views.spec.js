// B0.9: the selections inside a view live in the URL fragment, against the
// fixture fleet of U0.3 through the real fleet-ui server. An old Cycles link
// with outcome and cycle opens the charts (A1.4); on the Board, Not a package
// shown survives a reload.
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

// An old link to Cycles (tests/fixtures/ui/fleet/state/cycles/): the second
// alarm record is 0004. A1.4: the view has no filter or record to select.
const SECOND_ALARM = '20261127T080000Z-0004';

test('an old Cycles link with outcome and cycle in it opens the charts, with no error', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=cycles&outcome=alarm&cycle=${SECOND_ALARM}`);
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart.getByRole('figure')).toHaveCount(5);
  await expect(page.getByRole('list', { name: 'Cycle records' })).toHaveCount(0);
  await expect(page.getByLabel('Outcome')).toHaveCount(0);
  await expect(page.getByRole('region', { name: `Cycle ${SECOND_ALARM}` })).toHaveCount(0);

  await page.reload();
  await expect(chart.getByRole('figure')).toHaveCount(5);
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
  await page.goto(`${url}&view=board`);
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
