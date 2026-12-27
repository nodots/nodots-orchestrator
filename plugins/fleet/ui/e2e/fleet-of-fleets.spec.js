// The "All fleets" scope (U3.3) against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/) and the peer fixture of U3.2
// (plugins/fleet/tests/fixtures/ui-peer/), through the real fleet-ui server.
//
// This file starts its own fleet-ui with both fleets, as e2e/server.js starts
// one with the local fleet alone: --config <fixture fleet> --peer acme/fleet2#5@x.
// Both fixtures are copied to a temp directory, where the local epic's body
// gets the line **Depends on programs:** acme/fleet2#5 (U-D7); the fixtures in
// the tree are not changed. One gh answers both: a call for a repo the peer
// fixture has goes to its gh, any other to the ui fixture's.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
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
const peerFixture = join(fleetDir, 'tests', 'fixtures', 'ui-peer');

const LOCAL = 'fleet';
const PEER = 'peer-acme-fleet2-5';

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

// The gh both fleets read through, as a node script with its roots written in.
const dispatcher = (peerRoot) => `
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const argv = process.argv.slice(2);
const i = argv.indexOf('--repo');
const m = argv[0] === 'api' ? /^repos\\/([^/]+)\\/([^/]+)\\//.exec(argv[1] || '') : null;
const v = k => { const f = argv.find((x, j) => argv[j - 1] === '-f' && x.startsWith(k + '=')); return f ? f.slice(k.length + 1) : null; };
const g = argv[0] === 'api' && argv[1] === 'graphql' && v('owner') && v('name') ? v('owner') + '/' + v('name') : null;
const repo = i >= 0 ? argv[i + 1] : m ? m[1] + '/' + m[2] : g;
const peer = (argv[0] === 'api' && argv[1] === 'user') || (repo && fs.existsSync(path.join(${JSON.stringify(peerRoot)}, repo.replace('/', '__'))));
const gh = peer ? ${JSON.stringify(join(peerFixture, 'gh'))} : ${JSON.stringify(join(uiFixture, 'gh'))};
const r = spawnSync(process.execPath, [gh, ...argv], { stdio: 'inherit' });
process.exit(r.status === null ? 70 : r.status);
`;

let work = null;
let server = null;
let url = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-fof-'));
  const fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(uiFixture, 'setup.sh'), fx, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);

  // The local epic depends on the peer's program.
  const hostIssues = join(fx, 'gh-root', 'acme__host', 'issues.json');
  const issues = JSON.parse(readFileSync(hostIssues, 'utf8'));
  issues.find(i => i.number === 1).body += '\n\n**Depends on programs:** acme/fleet2#5';
  writeFileSync(hostIssues, JSON.stringify(issues));

  const peerRoot = join(work, 'peer-root');
  cpSync(join(peerFixture, 'gh-root'), peerRoot, { recursive: true });
  writeFileSync(join(work, 'gh.js'), dispatcher(peerRoot));
  writeFileSync(join(work, 'gh'), `#!/bin/sh\nexec node "${join(work, 'gh.js')}" "$@"\n`);
  chmodSync(join(work, 'gh'), 0o755);

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);

  const env = { ...process.env, GH_BIN: join(work, 'gh'), GH_STUB_ROOT: join(fx, 'gh-root'), GH_PEER_ROOT: peerRoot, GH_PEER_LOG: join(work, 'peer-calls.log'), FLEET_UI_DIST: outDir };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const port = await freePort();
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fx, 'fleet', 'fleet.config.json'), '--peer', 'acme/fleet2#5@x', '--port', String(port)], {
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

async function openAll(page, view) {
  await page.goto(url);
  const picker = page.getByRole('combobox', { name: 'Fleet' });
  await expect(picker.locator('option')).toHaveText([`${LOCAL} (acme/host #1)`, `${PEER} (acme/fleet2 #5)`, 'All fleets']);
  await picker.selectOption({ label: 'All fleets' });
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view }).click();
  await expect(page.getByRole('heading', { name: view, level: 2 })).toBeVisible();
}

const group = (page, id) => page.getByRole('region', { name: `fleet ${id}`, exact: true });

test('All fleets: Dependencies draws a lane per fleet, with the cross-fleet edge', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Dependencies');
  const graph = page.getByRole('group', { name: 'Program graph' });
  await expect(graph).toBeVisible();
  await expect(graph.locator('[data-band]')).toHaveCount(2);
  await expect(graph.locator(`[data-band="${LOCAL} · acme/host #1"]`)).toHaveCount(1);
  await expect(graph.locator(`[data-band="${PEER} · acme/fleet2 #5 · peer"]`)).toHaveCount(1);

  await expect(graph.locator('[data-node]')).toHaveCount(2);
  const host = graph.locator('[data-node="acme/host#1"]');
  const peer = graph.locator('[data-node="acme/fleet2#5"]');
  await expect(host).toHaveAttribute('data-in-band', `${LOCAL} · acme/host #1`);
  await expect(peer).toHaveAttribute('data-in-band', `${PEER} · acme/fleet2 #5 · peer`);
  // The peer's counts: Q1.1 merged of Q1.1, Q1.2 and Q1.4.
  await expect(peer).toContainText('1/3 merged');

  const edge = graph.locator('path[data-from="acme/fleet2#5"][data-to="acme/host#1"]');
  await expect(edge).toHaveCount(1);
  await expect(graph.locator('path[data-from]')).toHaveCount(1);

  await host.click();
  const panel = page.getByRole('region', { name: 'Program detail' });
  await expect(panel).toContainText('acme/host#1');
  await expect(panel).toContainText('Depends on acme/fleet2#5');
  expect(errors).toEqual([]);
});

test('All fleets: Workers group by fleet, and the peer has no action button', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Workers');
  const local = group(page, LOCAL);
  const peer = group(page, PEER);
  await expect(local.getByRole('heading', { name: `${LOCAL} · acme/host #1`, level: 3 })).toBeVisible();
  await expect(peer.getByRole('heading', { name: `${PEER} · acme/fleet2 #5 · peer`, level: 3 })).toBeVisible();

  await expect(local.getByRole('article', { name: /^worker / })).toHaveCount(3);
  await expect(local.getByRole('article', { name: 'worker a', exact: true }).getByRole('button', { name: 'Stop' })).toBeVisible();

  // The peer's workers, from its packages' worker labels: a (Q1.2) and b (Q1.4).
  await expect(peer.getByRole('article', { name: /^worker / })).toHaveCount(2);
  await expect(peer.getByRole('article', { name: 'worker a', exact: true })).toContainText('Q1.2 #52');
  await expect(peer.getByRole('article', { name: 'worker b', exact: true })).toContainText('Q1.4 #54');
  await expect(peer.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('All fleets: Alarms group by fleet, and the peer has no action button', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Alarms');
  const local = group(page, LOCAL);
  const peer = group(page, PEER);
  await expect(local.getByRole('button', { name: 'Resume' })).toBeVisible();
  await expect(local.getByRole('table', { name: 'Alarms' })).toBeVisible();

  // The peer's alarms are its newest coordinator summary's.
  await expect(peer).toContainText('20261201T110000Z-bbb');
  const rows = peer.getByRole('table', { name: 'Alarms' }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('stale-pr');
  await expect(rows.nth(0)).toContainText('Q1.4 (#54)');
  await expect(rows.nth(1)).toContainText('budget');
  await expect(peer.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('All fleets: Cycles group by fleet, and the peer has no action button', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Cycles');
  const local = group(page, LOCAL);
  const peer = group(page, PEER);
  await expect(local.getByRole('list', { name: 'Cycle records' }).getByRole('listitem')).toHaveCount(5);

  const summary = peer.getByRole('region', { name: 'Cycle 20261201T110000Z-bbb' });
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('queued 1 · active 1 · merged 1');
  await expect(summary).toContainText('Q1.4 (#54) → worker:b');
  await expect(peer.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('All fleets: Config switches between fleets, and is read-only for the peer', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Config');
  const which = page.getByRole('combobox', { name: 'Config of' });
  await expect(which).toHaveValue(LOCAL);
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();

  await which.selectOption(PEER);
  const peer = page.getByRole('region', { name: `config ${PEER}` });
  await expect(peer).toContainText('read-only');
  await expect(peer).toContainText('acme/fleet2');
  await expect(peer).toContainText('acme/fleet2#5@x');
  // No button but the Merged tile, which only opens the Board.
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('main').getByRole('button')).toHaveAccessibleName(/^Show \d+ merged$/);
  expect(errors).toEqual([]);
});

test('A peer picked alone shows no action button in the app bar', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  const bar = page.getByRole('banner');
  await expect(bar.getByRole('button', { name: 'Run cycle' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Fleet' }).selectOption(PEER);
  await expect(bar.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});
