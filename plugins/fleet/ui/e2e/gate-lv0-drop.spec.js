// LV0 gate, browser half: a drop fleet exported, shipped and read end to end,
// shown in "All fleets" beside a local fleet, read-only.
//
// This file starts its own fleet-ui, as e2e/gate-u3-fleets.spec.js does
// (e2e/server.js is not used): the local fleet of tests/fixtures/ui/ (its
// setup.sh), and a drop fleet whose snapshot is made in this file's setup the
// way a remote machine makes it:
//   1. tests/fixtures/uv3/setup.sh sets up uv3's `other` fleet, acme/other#7;
//   2. `fleet cycle --apply` runs on it, so the snapshot carries a cycle record;
//   3. `fleet export --out --host lab-box` writes the snapshot (L0.1);
//   4. bin/fleet-ship-snapshot ships it through tests/stubs/sftp into a drop
//      directory (L0.2);
//   5. fleet ui --config <ui fixture fleet> --drop <drop dir>#lab (L0.3).
// A second run rewrites the shipped snapshot's `at` an hour back into another
// drop directory and starts fleet-ui with FLEET_DROP_STALE_MINUTES=1.
// $FLEET_UI_FLEET_BIN is fixtures/uv2/fleet-stub.cjs, which records each argv
// it runs with: an action that got through for the drop fleet would leave a line.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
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
const uv3 = join(fleetDir, 'tests', 'fixtures', 'uv3');

const LOCAL = 'fleet';
const DROP = 'drop-lab';
const HOST = 'lab-box';
const DROP_LABEL = `${DROP} · acme/other #7 · drop ${HOST}`;
const LOCAL_LABEL = `${LOCAL} · acme/host #1`;

// Every action button the UI shows for a local fleet, by accessible name.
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

const lines = f => readFileSync(f, 'utf8').split('\n').filter(Boolean);

function run(cmd, args, env, what) {
  const r = spawnSync(cmd, args, { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${what} exited ${r.status}: ${r.stderr || r.error}`);
  return r;
}

// The drop: uv3's `other` fleet, cycled, exported and shipped. Returns the
// drop directory, which holds snapshot.json alone.
async function exportAndShip(work) {
  const fx = join(work, 'uv3');
  run('bash', [join(uv3, 'setup.sh'), fx, String(process.pid)], process.env, 'fixtures/uv3/setup.sh');
  const env = { ...process.env, GH_BIN: join(fx, 'bin', 'gh') };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const cfg = join(fx, 'other', 'fleet.config.json');
  const cycle = run(process.execPath, [join(fleetDir, 'bin', 'fleet.js'), 'cycle', '--apply', '--json', '--config', cfg], env, 'fleet cycle --apply on other');
  const cycleId = JSON.parse(cycle.stdout).cycleId;

  const out = join(work, 'export', 'snapshot.json');
  mkdirSync(dirname(out));
  run(process.execPath, [join(fleetDir, 'bin', 'fleet.js'), 'export', '--config', cfg, '--host', HOST, '--out', out], env, 'fleet export --out');

  const drop = join(work, 'drop');
  mkdirSync(drop);
  run('sh', [join(fleetDir, 'bin', 'fleet-ship-snapshot'), '--file', out, '--dest', 'fleet-drop@ui-host'],
    { ...env, SFTP_BIN: join(fleetDir, 'tests', 'stubs', 'sftp'), SFTP_STUB_LOG: join(work, 'sftp-log'), SFTP_STUB_ROOT: drop }, 'fleet-ship-snapshot');
  if (readdirSync(drop).join(',') !== 'snapshot.json') throw new Error(`the drop directory holds ${readdirSync(drop).join(',')}, not snapshot.json alone`);
  return { drop, cycleId, snapshot: JSON.parse(readFileSync(join(drop, 'snapshot.json'), 'utf8')) };
}

// fleet-ui on the ui fixture fleet and one drop; resolves to { server, url, stubCalls, localConfig }.
async function startUi(work, dropDir, extraEnv = {}) {
  const fx = join(work, 'fx');
  run('bash', [join(uiFixture, 'setup.sh'), fx, String(process.pid)], process.env, 'fixtures/ui/setup.sh');
  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);
  const claudeDir = join(work, 'claude');
  cpSync(join(uiFixture, 'claude'), claudeDir, { recursive: true });
  const stubCalls = join(work, 'stub-calls.log');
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
  Object.assign(env, extraEnv);
  const localConfig = join(fx, 'fleet', 'fleet.config.json');
  const port = await freePort();
  const server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', localConfig, '--drop', `${dropDir}#lab`, '--port', String(port)], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', c => { stderr += c; });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fleet-ui printed no URL in 30 s; stderr:\n${stderr}`)), 30_000);
    createInterface({ input: server.stdout }).on('line', line => {
      if (/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/.test(line)) { clearTimeout(timer); resolve(line); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`fleet-ui exited ${code} before printing a URL; stderr:\n${stderr}`)); });
  });
  return { server, url, stubCalls, localConfig };
}

async function stopUi(ctx) {
  if (ctx && ctx.server && ctx.server.exitCode === null) {
    const exited = new Promise(resolve => ctx.server.once('exit', resolve));
    ctx.server.kill('SIGTERM');
    await exited;
  }
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

// The Fleet picker is an MUI Select (G0.11): a click opens its list, and an
// entry carries its fleet id (All fleets: "*") as data-value.
const fleetList = page => page.getByRole('listbox', { name: 'Fleet' });
async function pickFleet(page, value) {
  await page.getByRole('combobox', { name: 'Fleet', exact: true }).click();
  await fleetList(page).locator(`[role="option"][data-value="${value}"]`).click();
  await expect(fleetList(page)).toBeHidden();
}

async function openAll(page, url, view) {
  await page.goto(`${url}&view=board`);
  await page.getByRole('combobox', { name: 'Fleet', exact: true }).click();
  await expect(fleetList(page).getByRole('option')).toHaveText([`${LOCAL} (acme/host #1)`, `${DROP} (acme/other #7)`, 'All fleets']);
  await fleetList(page).getByRole('option', { name: 'All fleets' }).click();
  await expect(fleetList(page)).toBeHidden();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view }).click();
  await expect(page.getByRole('heading', { name: view, level: 2 })).toBeVisible();
}

const group = (page, id) => page.getByRole('main').getByRole('region', { name: `fleet ${id}`, exact: true });
const card = (page, id) => page.getByRole('main').getByRole('article', { name: id, exact: true });
// The Board's Merged section is collapsed until its toggle opens it (G0.6).
const showMerged = page => page.getByRole('main').getByRole('region', { name: 'Merged', exact: true }).getByRole('button', { name: /^Show Merged \(\d+\)$/ }).click();

test.describe('a fresh drop', () => {
  let work = null;
  let ctx = null;
  let shipped = null;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    work = mkdtempSync(join(tmpdir(), 'fleet-ui-lv0-'));
    shipped = await exportAndShip(work);
    ctx = await startUi(work, shipped.drop);
  });

  test.afterAll(async () => {
    await stopUi(ctx);
    if (work) rmSync(work, { recursive: true, force: true });
  });

  test('All fleets, Board: the drop fleet\'s packages, with no Dispatch; the local fleet\'s Dispatch is there', async ({ page }) => {
    const errors = watchErrors(page);
    await openAll(page, ctx.url, 'Board');
    expect(shipped.snapshot.packages.packages.map(p => p.id)).toEqual(['O1.1', 'O1.2']);
    // O1.1 merged: its card is in the Merged section, collapsed until opened.
    await showMerged(page);
    for (const id of ['O1.1', 'O1.2']) {
      await expect(card(page, id)).toContainText(`fleet ${DROP}`);
      await expect(card(page, id).getByRole('button')).toHaveCount(0);
    }
    await expect(card(page, 'O1.2')).toContainText('O1.2 Export');
    // O1.2 is queued for an external worker: no Dispatch here, whatever it was on its own machine.
    await expect(page.getByRole('button', { name: /^Dispatch O1\./ })).toHaveCount(0);
    await expect(card(page, 'P1.4').getByRole('button', { name: 'Dispatch P1.4' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('All fleets: the drop fleet\'s group is labeled "· drop lab-box", fresh, with no action button', async ({ page }) => {
    const errors = watchErrors(page);
    await openAll(page, ctx.url, 'Workers');
    const drop = group(page, DROP);
    await expect(drop.getByRole('heading', { name: DROP_LABEL, exact: true, level: 3 })).toBeVisible();
    const badge = drop.locator(`[title="uploaded by ${HOST} at ${shipped.snapshot.at}"]`);
    await expect(badge).toHaveText(/^snapshot \d+ min$/);
    await expect(drop.getByRole('button')).toHaveCount(0);
    // The local fleet's group, beside it, keeps its actions.
    const local = group(page, LOCAL);
    await expect(local.getByRole('heading', { name: LOCAL_LABEL, exact: true, level: 3 })).toBeVisible();
    await expect(local.getByRole('article', { name: 'worker a', exact: true }).getByRole('button', { name: 'Stop' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('All fleets, Cycles: the drop charts the cycle its own fleet ran, with no button', async ({ page }) => {
    const errors = watchErrors(page);
    await openAll(page, ctx.url, 'Cycles');
    // One set of charts over the local fleet and the drop: the drop's cycle is a point named for its fleet.
    const chart = page.getByRole('region', { name: 'Counts per cycle' });
    await expect(chart).toHaveCount(1);
    await expect(page.getByRole('region', { name: `fleet ${DROP}`, exact: true })).toHaveCount(0);
    await expect(chart.locator('title').filter({ hasText: `${DROP} ${shipped.cycleId}, total:` }).first()).toBeAttached();
    // The view is the charts: no record list, no detail, and no button at all.
    await expect(page.getByRole('list', { name: 'Cycle records' })).toHaveCount(0);
    await expect(chart.getByRole('button')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('All fleets: no action button in the drop fleet\'s group in any grouped view; the local fleet\'s actions are present', async ({ page }) => {
    const errors = watchErrors(page);
    // Cycles is one set of charts over the fleets, with no group per fleet and no button.
    await openAll(page, ctx.url, 'Cycles');
    await expect(page.getByRole('region', { name: 'Counts per cycle' }).getByRole('button')).toHaveCount(0);
    for (const view of ['Workers', 'Alarms']) {
      await openAll(page, ctx.url, view);
      await expect(group(page, DROP)).toBeVisible();
      await expect(group(page, LOCAL)).toBeVisible();
      await expect(group(page, DROP).getByRole('button', { name: ACTION }), view).toHaveCount(0);
      // No view has a button in the drop's group.
      await expect(group(page, DROP).getByRole('button'), view).toHaveCount(0);
    }
    await openAll(page, ctx.url, 'Alarms');
    await expect(group(page, LOCAL).getByRole('button', { name: 'Resume' })).toBeVisible();

    // One fleet at a time: the local fleet's app bar has its actions, the drop's none.
    const bar = page.getByRole('banner');
    await pickFleet(page, LOCAL);
    for (const name of ['Dry run', 'Run cycle', 'Close fleet']) await expect(bar.getByRole('button', { name })).toBeVisible();
    await pickFleet(page, DROP);
    await expect(bar.getByRole('button')).toHaveCount(0);
    expect(lines(ctx.stubCalls)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('All fleets, Dependencies: the drop fleet\'s program in its own band, labeled "· drop lab-box"', async ({ page }) => {
    const errors = watchErrors(page);
    await openAll(page, ctx.url, 'Dependencies');
    const graph = page.getByRole('group', { name: 'Program graph' });
    await expect(graph.locator(`[data-band="${DROP_LABEL}"]`)).toHaveCount(1);
    await expect(graph.locator(`[data-band="${LOCAL_LABEL}"]`)).toHaveCount(1);
    const node = graph.locator('[data-node="acme/other#7"]');
    await expect(node).toHaveAttribute('data-in-band', DROP_LABEL);
    await expect(node).toContainText('1/2 merged');
    await expect(page.getByRole('button', { name: ACTION })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('every action route for the drop fleet: 403, and the stub fleet command records nothing', async ({ page }) => {
    const token = ctx.url.split('#token=')[1];
    const base = new URL(ctx.url).origin;
    const headers = { Authorization: `Bearer ${token}`, Origin: base, 'Content-Type': 'application/json' };
    const routes = [
      ['POST', 'actions/dry-run', {}],
      ['POST', 'actions/cycle', {}],
      ['POST', 'actions/resume', { reason: 'LV0 gate' }],
      ['POST', 'actions/close-check', {}],
      ['POST', 'actions/close', {}],
      ['POST', 'actions/reopen', { reason: 'LV0 gate' }],
      ['POST', 'actions/launch', { issue: 72 }],
      ['POST', 'actions/stop', { issue: 72, reason: 'LV0 gate' }],
      ['PUT', 'config', {}],
    ];
    for (const [method, path, data] of routes) {
      const r = await page.request.fetch(`${base}/api/fleets/${DROP}/${path}`, { method, headers, data });
      expect(r.status(), `${method} ${path}`).toBe(403);
      expect((await r.json()).error, `${method} ${path}`).toContain('read-only');
    }
    expect(lines(ctx.stubCalls)).toEqual([]);
  });
});

test.describe('a drop an hour old, FLEET_DROP_STALE_MINUTES=1', () => {
  let work = null;
  let ctx = null;
  let old = null;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    work = mkdtempSync(join(tmpdir(), 'fleet-ui-lv0-stale-'));
    const shipped = await exportAndShip(work);
    old = { ...shipped.snapshot, at: new Date(Date.now() - 3600 * 1000).toISOString() };
    const dir = join(work, 'old');
    mkdirSync(dir);
    writeFileSync(join(dir, 'snapshot.json'), JSON.stringify(old));
    ctx = await startUi(work, dir, { FLEET_DROP_STALE_MINUTES: '1' });
  });

  test.afterAll(async () => {
    await stopUi(ctx);
    if (work) rmSync(work, { recursive: true, force: true });
  });

  test('the server says stale, and the drop fleet\'s group and app bar show "stale"', async ({ page }) => {
    const errors = watchErrors(page);
    const token = ctx.url.split('#token=')[1];
    const r = await page.request.get(`${new URL(ctx.url).origin}/api/fleets/${DROP}/packages`, { headers: { Authorization: `Bearer ${token}` } });
    expect(r.status()).toBe(200);
    expect((await r.json()).snapshot.stale).toBe(true);

    await openAll(page, ctx.url, 'Workers');
    const drop = group(page, DROP);
    await expect(drop.getByRole('heading', { name: DROP_LABEL, exact: true, level: 3 })).toBeVisible();
    await expect(drop.locator(`[title="uploaded by ${HOST} at ${old.at}"]`)).toHaveText(/^snapshot 1 h( \d+ min)? · stale$/);
    await expect(drop.getByRole('button')).toHaveCount(0);

    await openAll(page, ctx.url, 'Board');
    await showMerged(page);
    for (const id of ['O1.1', 'O1.2']) await expect(card(page, id)).toContainText(`fleet ${DROP}`);

    await pickFleet(page, DROP);
    await expect(page.getByRole('banner').locator(`[title="uploaded by ${HOST} at ${old.at}"]`)).toHaveText(/· stale$/);
    expect(errors).toEqual([]);
  });
});
