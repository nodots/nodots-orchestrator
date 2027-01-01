// A1.3: the buttons on the Now items, in the browser, against the real fleet-ui
// server on the Now fixture fleet (tests/fixtures/ui-now/setup.sh): a red PR
// (#50) and a green PR (#60) on acme/api. The gh is tests/stubs/gh.js, which
// logs every write to $GH_STUB_DIR/writes.log.
//
// This file starts its own fleet-ui. The two tests share one fixture and run in
// order: the refused merge first, then the merge that lands.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');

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

let work = null;
let fx = null;
let server = null;
let url = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-now-actions-'));
  fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(fleetDir, 'tests', 'fixtures', 'ui-now', 'setup.sh'), fx], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui-now/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });

  const env = {
    ...process.env,
    GH_BIN: join(fx, 'bin', 'gh'),
    GH_STUB_DIR: join(fx, 'gh'),
    GH_STUB_REMOTE: join(fx, 'remote.git'),
    FLEET_STUB_LOGIN: 'coordinator',
    FLEET_UI_DIST: outDir,
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.FLEET_CONFIG;
  delete env.FLEET_UI_FLEET_BIN;
  const port = await freePort();
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fx, 'fleet.config.json'), '--port', String(port)], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', c => { stderr += c; });
  url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fleet-ui printed no URL in 30 s; stderr:\n${stderr}`)), 30_000);
    createInterface({ input: server.stdout }).on('line', line => {
      if (/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/.test(line)) { clearTimeout(timer); resolve(line); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`fleet-ui exited ${code} before printing a URL; stderr:\n${stderr}`)); });
  });
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
  if (work) rmSync(work, { recursive: true, force: true });
});

const needs = page => page.getByRole('region', { name: /^Needs you/ });
const ghFile = name => join(fx, 'gh', name);
const writes = () => (existsSync(ghFile('writes.log')) ? readFileSync(ghFile('writes.log'), 'utf8') : '');
const merges = () => writes().split('\n').filter(l => /^merge /.test(l));

test('a head that moved between the read and the click shows the reason, and nothing merged', async ({ page }) => {
  await page.goto(`${url}&view=now`);
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
  const merge = needs(page).locator('li[data-kind="merge"]');
  await expect(merge.getByRole('group', { name: 'Actions of P2.3' }).getByRole('button')).toHaveText(['Merge']);
  await expect(merge.getByRole('link', { name: 'Open PR' })).toBeVisible();

  // The PR's head, read fresh by the route, is no longer the one on the page.
  const prsFile = ghFile('prs.json');
  const prs = JSON.parse(readFileSync(prsFile, 'utf8'));
  prs.find(p => p.number === 60).freshHeadRefOid = '7'.repeat(40);
  writeFileSync(prsFile, JSON.stringify(prs));

  await merge.getByRole('button', { name: 'Merge' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Pull request')).toContainText('acme/api#60');
  await expect(dialog.getByLabel('Pull request')).toContainText('6'.repeat(40));
  await expect(dialog.getByLabel('Pull request')).toContainText('SUCCESS (3 pass, 0 fail, 0 pending)');
  await dialog.getByRole('button', { name: 'Merge' }).click();
  await expect(dialog.getByRole('alert')).toContainText('acme/api#60 is at 7777777, not 6666666; it moved since you looked, so nothing was done');
  expect(merges()).toEqual([]);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  // Read again: the item is still there, and still says what it is.
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
});

test('merge a green PR from Now: its item leaves the list and the PR is merged at the head seen', async ({ page }) => {
  const prsFile = ghFile('prs.json');
  const prs = JSON.parse(readFileSync(prsFile, 'utf8'));
  delete prs.find(p => p.number === 60).freshHeadRefOid;
  writeFileSync(prsFile, JSON.stringify(prs));

  await page.goto(`${url}&view=now`);
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
  const merge = needs(page).locator('li[data-kind="merge"]');
  await merge.getByRole('button', { name: 'Merge' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Merge' }).click();
  await expect(dialog.getByRole('region', { name: 'Result' })).toContainText('Exit code 0');
  expect(merges()).toEqual([`merge acme/api 60 --merge --match-head-commit ${'6'.repeat(40)}`]);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(needs(page).getByRole('heading', { name: 'Needs you (3)' })).toBeVisible();
  await expect(needs(page).locator('li[data-kind="merge"]')).toHaveCount(0);
});
