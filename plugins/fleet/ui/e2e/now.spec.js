// A0.5: the Now view in the browser, against the real fleet-ui server on the
// Now fixture fleet (tests/fixtures/ui-now/setup.sh): a latched fleet with a
// parked ask (the N3.4 BLOCKER.md, PR #40 open), a red PR (#50) and a green PR
// (#60). The gh is tests/stubs/gh.js, the git remote a bare repo.
//
// This file starts its own fleet-ui, which runs the real bin/fleet.js: the
// preview and the apply below are the real `fleet unblock apply`.
/* global document, window */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-now-'));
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

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

const params = page => Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.slice(1)));
const needs = page => page.getByRole('region', { name: /^Needs you/ });
const kinds = page => needs(page).locator('li[data-kind]').evaluateAll(all => all.map(li => li.getAttribute('data-kind')));

test('opening / shows the Board; #view=now shows Now on All fleets; Back returns to the view before it', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  await expect(page).toHaveTitle('Nodots Agent Fleet');

  const nav = page.getByRole('navigation', { name: 'Views' });
  await expect(nav.getByRole('button')).toHaveText(['Board', 'Dependencies', 'Workers', 'Alarms', 'Cycles', 'Config', 'Now']);
  await nav.getByRole('button', { name: 'Cycles' }).click();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();

  await nav.getByRole('button', { name: 'Now' }).click();
  await expect(page.getByRole('heading', { name: 'Now', level: 2 })).toBeVisible();
  expect(params(page)).toEqual({ view: 'now' });
  await expect(page.getByRole('combobox', { name: 'Fleet' })).toHaveText('All fleets');
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
  // No summary tiles on Now.
  await expect(page.getByRole('group', { name: 'Packages' })).toHaveCount(0);
  await expect(page).toHaveTitle('(4) Nodots Agent Fleet');

  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
  await expect(page).toHaveTitle('Nodots Agent Fleet');
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Now', level: 2 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the latch, the parked ask, the red PR and the green PR are four items in that order, under the fleet\'s status', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=now`);
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
  expect(await kinds(page)).toEqual(['latched', 'decide', 'ci-red', 'merge']);

  const status = page.getByRole('region', { name: 'Status', exact: true });
  await expect(status.getByText('Stopped: 3 consecutive cycles without movement')).toBeVisible();
  await expect(status.getByRole('button', { name: '4 for you' })).toBeVisible();

  // The ask: its question and its options, the recommended one first and marked.
  const ask = needs(page).locator('li[data-kind="decide"]');
  await expect(ask.getByText('How does N3.4 proceed?')).toBeVisible();
  const options = ask.getByRole('group', { name: 'Options of N3.4-a' }).getByRole('button');
  await expect(options).toHaveCount(4);
  await expect(options.first()).toHaveText(/^\(b\) split N3\.4 now .* \(recommended\)$/);
  await expect(ask.getByRole('group', { name: 'Options of N3.4-a' }).getByRole('button', { name: /\(recommended\)$/ })).toHaveCount(1);

  await expect(needs(page).locator('li[data-kind="ci-red"]').getByRole('link', { name: 'PR #50' })).toHaveAttribute('href', 'https://example.invalid/acme/api/pull/50');
  await expect(needs(page).locator('li[data-kind="ci-red"]').getByText(/1 check failed/)).toBeVisible();
  await expect(needs(page).locator('li[data-kind="merge"]').getByRole('link', { name: 'PR #60' })).toHaveAttribute('href', 'https://example.invalid/acme/api/pull/60');

  await expect(page.getByRole('region', { name: 'Running' }).getByRole('list', { name: 'fleets' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Since you last looked' }).getByRole('button', { name: 'Mark as seen' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('no horizontal scroll at 1280, 720 and 390 px, in light and dark', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=now`);
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const dark = page.getByRole('checkbox', { name: 'Dark mode' });
  for (const mode of ['light', 'dark']) {
    if (mode === 'dark') await dark.check();
    for (const width of [1280, 720, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
      await expect.poll(overflow, { message: `${width} px, ${mode}` }).toBeLessThanOrEqual(0);
    }
  }
  expect(errors).toEqual([]);
});

test('choose an option on Now, preview, apply: the item leaves the list with no reload of the page', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await page.goto(`${url}&view=now`);
  await expect(needs(page).getByRole('heading', { name: 'Needs you (4)' })).toBeVisible();
  // A reload would lose this.
  await page.evaluate(() => { window.nowSpecMark = 'kept'; });

  await needs(page).locator('li[data-kind="decide"]').getByRole('button', { name: /^\(c\) relaunch on a branch/ }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  await expect(wizard.getByRole('tab', { name: 'N3.4-a' })).toHaveAttribute('aria-selected', 'true');
  const step = page.getByRole('tabpanel', { name: 'N3.4-a' });
  await expect(step.getByRole('radio', { name: /^\(c\) relaunch on a branch/ })).toBeChecked();
  await step.getByRole('textbox', { name: /^Note/ }).fill('stack it on both branches');
  await wizard.getByRole('button', { name: 'Preview' }).click();
  await expect(step.getByRole('list', { name: 'Plan' }).getByRole('listitem')).toHaveText([/^record: comment on acme\/host#1: N3\.4-a decided/, /^unpark: /, /^rework: /]);
  await wizard.getByRole('button', { name: 'Apply' }).click();
  await expect(step.getByText('Applied: record, unpark, rework.')).toBeVisible({ timeout: 30_000 });
  await wizard.getByRole('button', { name: 'Close' }).click();
  await expect(wizard).toBeHidden();

  await expect(needs(page).getByRole('heading', { name: 'Needs you (3)' })).toBeVisible();
  expect(await kinds(page)).toEqual(['latched', 'ci-red', 'merge']);
  await expect(page).toHaveTitle('(3) Nodots Agent Fleet');
  expect(await page.evaluate(() => window.nowSpecMark)).toBe('kept');

  // What the apply wrote: the decision on the epic, the REWORK on the PR.
  const comments = JSON.parse(readFileSync(join(fx, 'gh', 'comments.json'), 'utf8'));
  expect(comments['acme/host#1']).toHaveLength(1);
  expect(comments['acme/host#1'][0].body).toMatch(/^N3\.4-a decided \(coordinator coordinator, /);
  expect(comments['acme/api#40']).toHaveLength(1);
  expect(errors).toEqual([]);
});
