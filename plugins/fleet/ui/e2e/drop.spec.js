// L0.4b: a drop fleet (L0.3) in the browser, against the real fleet-ui server
// and a real fleet-snapshot/1, beside a local fleet in the same UI.
//
// This file starts its own fleet-ui, as e2e/server.js starts one with the local
// fleet alone:
//   fleet ui --config <fixtures/ui fleet> --drop <tmp>/drop#lab
// <tmp>/drop/snapshot.json is a copy of fixtures/ui-drop/valid/snapshot.json
// with `at` set to now, so the snapshot is fresh; the fixture in the tree is
// not changed. e2e/server.js is not changed either: a fleet added there would
// change the picker and the default selection of every other spec.
// $FLEET_UI_FLEET_BIN is fixtures/uv2/fleet-stub.cjs, which records each argv
// it runs with: an action that got through for the drop fleet would leave a line.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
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
const uiFixture = join(fleetDir, 'tests', 'fixtures', 'ui');
const dropFixture = join(fleetDir, 'tests', 'fixtures', 'ui-drop', 'valid', 'snapshot.json');

const LOCAL = 'fleet';
const DROP = 'drop-lab';

// Every action button the UI shows for a local fleet, by accessible name:
// the app bar's, Board's Dispatch, a worker's Stop and log, Alarms' Resume,
// Config's Edit.
const ACTION = /^(Dry run|Run cycle|Close fleet|Reopen fleet|Dispatch\b|Stop|Show log and worktree|Resume|Edit|Save & run doctor)/;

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
let server = null;
let url = null;
let stubCalls = null;
let snapshot = null;
let localConfig = null;

const lines = f => readFileSync(f, 'utf8').split('\n').filter(Boolean);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-drop-'));
  const fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(uiFixture, 'setup.sh'), fx, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);

  // The drop: the valid fixture, uploaded just now.
  snapshot = JSON.parse(readFileSync(dropFixture, 'utf8'));
  snapshot.at = new Date().toISOString();
  const dropDir = join(work, 'drop');
  mkdirSync(dropDir);
  writeFileSync(join(dropDir, 'snapshot.json'), JSON.stringify(snapshot));

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);

  const claudeDir = join(work, 'claude');
  cpSync(join(uiFixture, 'claude'), claudeDir, { recursive: true });
  stubCalls = join(work, 'stub-calls.log');
  writeFileSync(stubCalls, '');

  const env = {
    ...process.env,
    GH_BIN: join(fx, 'bin', 'gh'),
    GH_STUB_ROOT: join(fx, 'gh-root'),
    FLEET_UI_DIST: outDir,
    CLAUDE_CONFIG_DIR: claudeDir,
    FLEET_UI_FLEET_BIN: join(fleetDir, 'tests', 'fixtures', 'uv2', 'fleet-stub.cjs'),
    STUB_CALLS: stubCalls,
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.FLEET_DROP_STALE_MINUTES;
  const port = await freePort();
  localConfig = join(fx, 'fleet', 'fleet.config.json');
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', localConfig, '--drop', `${dropDir}#lab`, '--port', String(port)], {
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
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

// Every request the page makes, by path.
function watchRequests(page) {
  const paths = [];
  page.on('request', r => paths.push(new URL(r.url()).pathname));
  return paths;
}

async function open(page, fleetId, view) {
  await page.goto(url);
  // The Fleet picker is an MUI Select (G0.11): a click opens its list, and an
  // entry carries its fleet id (All fleets: "*") as data-value.
  const list = page.getByRole('listbox', { name: 'Fleet' });
  await page.getByRole('combobox', { name: 'Fleet', exact: true }).click();
  await expect(list.getByRole('option')).toHaveText([`${LOCAL} (acme/host #1)`, `${DROP} (acme/drop-host #10)`, 'All fleets']);
  await list.locator(`[role="option"][data-value="${fleetId}"]`).click();
  await expect(list).toBeHidden();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view }).click();
  await expect(page.getByRole('heading', { name: view, level: 2 })).toBeVisible();
}

const card = (page, id) => page.getByRole('main').getByRole('article', { name: id, exact: true });

test('the local fleet shows its action buttons in this UI', async ({ page }) => {
  const errors = watchErrors(page);
  const bar = page.getByRole('banner');
  const main = page.getByRole('main');

  await open(page, LOCAL, 'Board');
  for (const name of ['Dry run', 'Run cycle', 'Close fleet']) await expect(bar.getByRole('button', { name })).toBeVisible();
  await expect(card(page, 'P1.4').getByRole('button', { name: 'Dispatch P1.4' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  await expect(main.getByRole('article', { name: 'worker a', exact: true }).getByRole('button', { name: 'Stop' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Alarms' }).click();
  await expect(main.getByRole('button', { name: 'Resume' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Config' }).click();
  await expect(main.getByRole('button', { name: 'Edit' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('drop-lab: the badge says snapshot, and the Board shows the snapshot\'s packages', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, DROP, 'Board');
  const bar = page.getByRole('banner');
  // The chip carries the title; its label is the age, with no "stale".
  const badge = bar.locator(`[title="uploaded by ${snapshot.host} at ${snapshot.at}"]`);
  await expect(badge).toHaveText(/^snapshot \d+ min$/);

  const main = page.getByRole('main');
  const column = name => main.getByRole('region', { name, exact: true });
  // Merged is a collapsed section under the columns; its toggle opens it.
  await column('Merged').getByRole('button', { name: /^Show Merged \(\d+\)$/ }).click();
  await expect(column('Merged').getByRole('article', { name: 'D1.1', exact: true })).toContainText('D1.1 base');
  await expect(column('Active').getByRole('article', { name: 'D1.2', exact: true })).toContainText('D1.2 active');
  // D1.3 is launchable on its own machine; here it is queued with no Dispatch.
  await expect(column('Queued').getByRole('article', { name: 'D1.3', exact: true })).toContainText('D1.3 queued');
  await expect(main.getByRole('article')).toHaveCount(snapshot.packages.packages.length);

  await expect(bar.getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: ACTION })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('drop-lab: Cycles charts the snapshot\'s cycles, with no action button', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, DROP, 'Cycles');
  const main = page.getByRole('main');
  await expect(main).toContainText('A drop fleet, read-only');
  const chart = main.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart.getByRole('figure')).toHaveCount(5);
  await expect(chart.getByRole('figure', { name: 'Queued' }).getByTestId('point')).toHaveCount(snapshot.cycles.length);
  await expect(main.getByRole('list', { name: 'Cycle records' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: ACTION })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('drop-lab: no action button in any view', async ({ page }) => {
  const errors = watchErrors(page);
  for (const view of ['Board', 'Workers', 'Alarms', 'Cycles', 'Dependencies', 'Config']) {
    await open(page, DROP, view);
    await expect(page.getByRole('main').getByRole('progressbar')).toHaveCount(0);
    await expect(page.getByRole('banner').getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: ACTION }), view).toHaveCount(0);
  }
  // The local fleet's Config view runs `fleet doctor` on its config (test 1):
  // every call the stub recorded names that config, none the drop fleet.
  expect(lines(stubCalls).filter(l => !l.includes(JSON.stringify(localConfig)))).toEqual([]);
  expect(errors).toEqual([]);
});

test('drop-lab: Workers lists the snapshot\'s workers, and no request goes to /workers/', async ({ page }) => {
  const errors = watchErrors(page);
  const paths = watchRequests(page);
  await open(page, DROP, 'Workers');
  const main = page.getByRole('main');
  await expect(main).toContainText('A drop fleet, read-only');

  const workers = Object.keys(snapshot.fleet.workers);
  await expect(main.getByRole('article', { name: /^worker / })).toHaveCount(workers.length);
  for (const [id, mode] of Object.entries(snapshot.fleet.workers)) {
    await expect(main.getByRole('article', { name: `worker ${id}`, exact: true })).toContainText(`Worker ${id}${mode}`);
  }
  // a: its running session from the snapshot; b: no session, its queued package; x: external.
  const a = main.getByRole('article', { name: 'worker a', exact: true });
  await expect(a).toContainText('D1.2');
  await expect(a).not.toContainText('loading');
  await expect(main.getByRole('article', { name: 'worker b', exact: true })).toContainText('no session');
  await expect(main.getByRole('article', { name: 'worker b', exact: true })).toContainText('D1.3');
  await expect(main.getByRole('article', { name: 'worker x', exact: true })).toContainText("fleet cannot see an external worker's session");
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: ACTION })).toHaveCount(0);

  expect(paths).toContain(`/api/fleets/${DROP}/sessions`);
  expect(paths.filter(p => p.includes('/workers/'))).toEqual([]);
  expect(errors).toEqual([]);
});
