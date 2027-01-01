// UV3 gate, browser half: a local fleet and a peer fleet in one UI, with a
// cross-program edge and no action on the peer.
//
// This file starts its own fleet-ui on the two fleets of
// plugins/fleet/tests/fixtures/uv3/setup.sh:
//   fleet ui --config <ui fixture fleet, acme/host#1> --peer acme/other#7@peer-account
// with fixtures/uv3/gh.js as gh, after a real `fleet cycle --apply` on the
// peer's own fixture fleet has posted its report and summary to acme/other#7.
// $FLEET_UI_FLEET_BIN is fixtures/uv2/fleet-stub.cjs, which records each argv
// it runs with: an action that got through to the peer would leave a line.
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
const uv3 = join(fleetDir, 'tests', 'fixtures', 'uv3');

const LOCAL = 'fleet';
const PEER = 'peer-acme-other-7';
const LOCAL_BAND = `${LOCAL} · acme/host #1`;
const PEER_BAND = `${PEER} · acme/other #7 · peer`;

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
let cycleId = null;
let stubCalls = null;

const lines = f => readFileSync(f, 'utf8').split('\n').filter(Boolean);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-uv3-'));
  fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(uv3, 'setup.sh'), fx, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/uv3/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);

  const env = { ...process.env, GH_BIN: join(fx, 'bin', 'gh') };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;

  // The peer's machine runs a cycle; its report and summary land on acme/other#7.
  const cycle = spawnSync(process.execPath, [join(fleetDir, 'bin', 'fleet.js'), 'cycle', '--apply', '--json', '--config', join(fx, 'other', 'fleet.config.json')], { env, encoding: 'utf8' });
  if (cycle.status !== 0) throw new Error(`fleet cycle --apply on the peer's fleet exited ${cycle.status}: ${cycle.stderr}`);
  cycleId = JSON.parse(cycle.stdout).cycleId;

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);

  stubCalls = join(work, 'stub-calls.log');
  writeFileSync(stubCalls, '');
  const port = await freePort();
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fx, 'local', 'fleet', 'fleet.config.json'), '--peer', 'acme/other#7@peer-account', '--port', String(port)], {
    env: { ...env, FLEET_UI_DIST: outDir, FLEET_UI_FLEET_BIN: join(fleetDir, 'tests', 'fixtures', 'uv2', 'fleet-stub.cjs'), STUB_CALLS: stubCalls },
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

// The Fleet picker is an MUI Select (G0.11): a click opens its list, and an
// entry carries its fleet id (All fleets: "*") as data-value.
const fleetList = page => page.getByRole('listbox', { name: 'Fleet' });
async function pickFleet(page, value) {
  await page.getByRole('combobox', { name: 'Fleet', exact: true }).click();
  await fleetList(page).locator(`[role="option"][data-value="${value}"]`).click();
  await expect(fleetList(page)).toBeHidden();
}

async function openAll(page, view) {
  await page.goto(`${url}&view=board`);
  await page.getByRole('combobox', { name: 'Fleet', exact: true }).click();
  await expect(fleetList(page).getByRole('option')).toHaveText([`${LOCAL} (acme/host #1)`, `${PEER} (acme/other #7)`, 'All fleets']);
  await fleetList(page).getByRole('option', { name: 'All fleets' }).click();
  await expect(fleetList(page)).toBeHidden();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view }).click();
  await expect(page.getByRole('heading', { name: view, level: 2 })).toBeVisible();
}

const group = (page, id) => page.getByRole('region', { name: `fleet ${id}`, exact: true });

test('All fleets: two lanes, and the cross-program edge from the epic line', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Dependencies');
  const graph = page.getByRole('group', { name: 'Program graph' });
  await expect(graph.locator('[data-band]')).toHaveCount(2);
  await expect(graph.locator(`[data-band="${LOCAL_BAND}"]`)).toHaveCount(1);
  await expect(graph.locator(`[data-band="${PEER_BAND}"]`)).toHaveCount(1);

  await expect(graph.locator('[data-node]')).toHaveCount(2);
  await expect(graph.locator('[data-node="acme/host#1"]')).toHaveAttribute('data-in-band', LOCAL_BAND);
  const peer = graph.locator('[data-node="acme/other#7"]');
  await expect(peer).toHaveAttribute('data-in-band', PEER_BAND);
  await expect(peer).toContainText('1/2 merged');

  await expect(graph.locator('path[data-from]')).toHaveCount(1);
  await expect(graph.locator('path[data-from="acme/other#7"][data-to="acme/host#1"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('All fleets: the peer is not in the charts, and the page says so', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Cycles');
  await expect(page.getByText(`not in the charts: ${PEER}`)).toBeVisible();
  await expect(page.getByRole('region', { name: `Cycle ${cycleId}` })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Counts per cycle' })).toHaveCount(1);
  await expect(page.getByRole('region', { name: `fleet ${PEER}`, exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Counts per cycle' }).getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('All fleets: the peer has no action button in any view', async ({ page }) => {
  const errors = watchErrors(page);
  for (const view of ['Workers', 'Alarms']) {
    await openAll(page, view);
    await expect(group(page, LOCAL)).toBeVisible();
    await expect(group(page, PEER).getByRole('button')).toHaveCount(0);
  }
  // Cycles is one set of charts, not a group per fleet: no button at all.
  await openAll(page, 'Cycles');
  await expect(page.getByRole('region', { name: 'Counts per cycle' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Counts per cycle' }).getByRole('button')).toHaveCount(0);
  // A goto to the same URL changes only its hash, so the page keeps All fleets: pick each fleet.
  const bar = page.getByRole('banner');
  await pickFleet(page, LOCAL);
  await expect(bar.getByRole('button', { name: 'Run cycle' })).toBeVisible();
  await pickFleet(page, PEER);
  await expect(bar.getByRole('button')).toHaveCount(0);
  expect(lines(stubCalls)).toEqual([]);
  expect(errors).toEqual([]);
});

test('Every action route for the peer: 403, and the stub fleet command records nothing', async ({ page }) => {
  const token = url.split('#token=')[1];
  const base = new URL(url).origin;
  const headers = { Authorization: `Bearer ${token}`, Origin: base, 'Content-Type': 'application/json' };
  const config = JSON.parse(readFileSync(join(fx, 'other', 'fleet.config.json'), 'utf8'));
  const routes = [
    ['POST', 'actions/dry-run', {}],
    ['POST', 'actions/cycle', {}],
    ['POST', 'actions/resume', { reason: 'UV3 gate' }],
    ['POST', 'actions/launch', { issue: 72 }],
    ['POST', 'actions/stop', { issue: 72, reason: 'UV3 gate' }],
    ['PUT', 'config', config],
  ];
  const writes = lines(join(fx, 'other', 'gh', 'writes.log')).length;
  for (const [method, path, data] of routes) {
    const r = await page.request.fetch(`${base}/api/fleets/${PEER}/${path}`, { method, headers, data });
    expect(r.status(), `${method} ${path}`).toBe(403);
    expect((await r.json()).error, `${method} ${path}`).toContain('read-only');
  }
  expect(lines(stubCalls)).toEqual([]);
  expect(lines(join(fx, 'other', 'gh', 'writes.log'))).toHaveLength(writes);
});
