/* global window, getComputedStyle */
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

// The Fleet picker is an MUI Select (G0.11): a click opens its list, and an
// entry carries its fleet id (All fleets: "*") as data-value.
const fleetPicker = page => page.getByRole('combobox', { name: 'Fleet', exact: true });
const fleetOptions = page => page.getByRole('listbox', { name: 'Fleet' }).getByRole('option');
const fleetOption = (page, value) => page.getByRole('listbox', { name: 'Fleet' }).locator(`[role="option"][data-value="${value}"]`);
async function pickFleet(page, value) {
  await fleetPicker(page).click();
  await fleetOption(page, value).click();
  await expect(page.getByRole('listbox', { name: 'Fleet' })).toBeHidden();
}

async function openAll(page, view) {
  await page.goto(`${url}&view=board`);
  await fleetPicker(page).click();
  await expect(fleetOptions(page)).toHaveText([`${LOCAL} (acme/host #1)`, `${PEER} (acme/fleet2 #5)`, 'All fleets']);
  await fleetOption(page, '*').click();
  await expect(page.getByRole('listbox', { name: 'Fleet' })).toBeHidden();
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

test('All fleets: Cycles is one set of charts over the fleets, and the peer is named, not charted', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Cycles');
  // One set of charts: the local fleet's five records, the peer adds none.
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart).toHaveCount(1);
  await expect(chart.getByRole('figure', { name: 'Queued' }).getByTestId('point')).toHaveCount(5);
  await expect(page.getByRole('region', { name: `fleet ${LOCAL}`, exact: true })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Cycle records' })).toHaveCount(0);

  await expect(page.getByText(`not in the charts: ${PEER}`)).toBeVisible();
  await expect(page.getByRole('region', { name: /^Cycle / })).toHaveCount(0);
  await expect(chart.getByRole('button')).toHaveCount(0);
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
  await page.goto(`${url}&view=board`);
  const bar = page.getByRole('banner');
  await expect(bar.getByRole('button', { name: 'Run cycle' })).toBeVisible();
  await pickFleet(page, PEER);
  await expect(bar.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// G0.11: the fleet color, on the two fleets this file serves. Colors are read
// as the browser computed them ("rgb(r, g, b)").
const css = (locator, property) => locator.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
const dotIn = locator => locator.locator('[data-fleet-dot]');
const band = page => page.locator('[data-fleet-band]');

test('G0.11: the picker has a dot per fleet, in two colors, and none for All fleets', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  await expect(fleetPicker(page)).toHaveAccessibleName('Fleet');
  // The picked fleet, its dot beside its name, in the closed picker.
  await expect(fleetPicker(page)).toHaveText(`${LOCAL} (acme/host #1)`);
  await expect(dotIn(fleetPicker(page))).toBeVisible();
  const picked = await css(dotIn(fleetPicker(page)), 'background-color');

  await fleetPicker(page).click();
  await expect(fleetOptions(page)).toHaveText([`${LOCAL} (acme/host #1)`, `${PEER} (acme/fleet2 #5)`, 'All fleets']);
  await expect(dotIn(fleetOption(page, LOCAL))).toBeVisible();
  await expect(dotIn(fleetOption(page, PEER))).toBeVisible();
  await expect(dotIn(fleetOption(page, '*'))).toHaveCount(0);
  const local = await css(dotIn(fleetOption(page, LOCAL)), 'background-color');
  const peer = await css(dotIn(fleetOption(page, PEER)), 'background-color');
  expect(local).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
  expect(peer).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
  expect(local).toBe(picked);
  // The test tells two fleets apart only if their colors differ.
  expect(peer).not.toBe(local);
  // A dot is round, 10 px across. Its computed size is read, not its box: the
  // list is still growing open, and scales what it holds.
  for (const property of ['width', 'height']) expect(await css(dotIn(fleetOption(page, PEER)), property)).toBe('10px');
  expect(await css(dotIn(fleetOption(page, PEER)), 'border-top-left-radius')).toBe('50%');
  expect(errors).toEqual([]);
});

test('G0.11: in All fleets a card\'s stripe matches its fleet\'s dot, on the Board and on Workers; no band', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  await fleetPicker(page).click();
  const dot = {
    [LOCAL]: await css(dotIn(fleetOption(page, LOCAL)), 'background-color'),
    [PEER]: await css(dotIn(fleetOption(page, PEER)), 'background-color'),
  };
  expect(dot[LOCAL]).not.toBe(dot[PEER]);
  await fleetOption(page, '*').click();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  await expect(band(page)).toHaveCount(0);

  // The Board: every card of a fleet has the stripe, and its fleet chip the dot.
  for (const id of [LOCAL, PEER]) {
    const chip = page.locator('.MuiChip-root').filter({ hasText: new RegExp(`^fleet ${id}$`) });
    const cards = page.getByRole('article').filter({ has: chip });
    await expect(cards.first()).toBeVisible();
    const n = await cards.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i += 1) {
      const card = cards.nth(i);
      expect(await css(card, 'border-left-color')).toBe(dot[id]);
      expect(await css(card, 'border-left-width')).toBe('4px');
      expect(await css(card, 'border-left-style')).toBe('solid');
      // The other borders are the card's own outline.
      expect(await css(card, 'border-top-width')).toBe('1px');
      await expect(dotIn(card)).toBeVisible();
      expect(await css(dotIn(card), 'background-color')).toBe(dot[id]);
    }
  }

  // Workers: the group's heading has the dot beside the name, its cards the stripe.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  for (const [id, label] of [[LOCAL, `${LOCAL} · acme/host #1`], [PEER, `${PEER} · acme/fleet2 #5 · peer`]]) {
    const g = group(page, id);
    await expect(g.getByRole('heading', { name: label, level: 3 })).toBeVisible();
    await expect(dotIn(g)).toHaveCount(1);
    expect(await css(dotIn(g), 'background-color')).toBe(dot[id]);
    // The dot is beside the name: on the heading's line, to its left.
    const d = await dotIn(g).boundingBox();
    const h = await g.getByRole('heading', { name: label, level: 3 }).boundingBox();
    expect(d.x + d.width).toBeLessThanOrEqual(h.x);
    expect(d.y).toBeGreaterThanOrEqual(h.y);
    expect(d.y + d.height).toBeLessThanOrEqual(h.y + h.height);
    const cards = g.getByRole('article', { name: /^worker / });
    await expect(cards.first()).toBeVisible();
    const n = await cards.count();
    for (let i = 0; i < n; i += 1) {
      expect(await css(cards.nth(i), 'border-left-color')).toBe(dot[id]);
      expect(await css(cards.nth(i), 'border-left-width')).toBe('4px');
    }
  }
  await expect(band(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('G0.11: picked from the keyboard, one fleet shows a 4 px band in its color under the app bar, and its cards the stripe', async ({ page }) => {
  const errors = watchErrors(page);
  await openAll(page, 'Board');
  await expect(band(page)).toHaveCount(0);
  const hash = () => page.evaluate(() => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1))));
  expect((await hash()).fleet).toBe('*');

  // Enter opens the list on the picked entry (All fleets, the last); Home
  // moves to the first, the local fleet; Enter picks it.
  await fleetPicker(page).focus();
  await page.keyboard.press('Enter');
  await expect(fleetOption(page, '*')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(fleetOption(page, LOCAL)).toBeFocused();
  const local = await css(dotIn(fleetOption(page, LOCAL)), 'background-color');
  const peer = await css(dotIn(fleetOption(page, PEER)), 'background-color');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox', { name: 'Fleet' })).toBeHidden();
  await expect(fleetPicker(page)).toHaveText(`${LOCAL} (acme/host #1)`);
  await expect(fleetPicker(page)).toBeFocused();
  expect((await hash()).fleet).toBe(LOCAL);

  const bar = page.getByRole('banner');
  await expect(bar.getByRole('button', { name: 'Run cycle' })).toBeVisible();
  await expect(band(page)).toBeVisible();
  expect(await css(band(page), 'background-color')).toBe(local);
  const b = await band(page).boundingBox();
  const a = await bar.boundingBox();
  expect(b.height).toBe(4);
  expect(b.y).toBe(a.y + a.height);
  expect(b.x).toBe(a.x);
  expect(b.width).toBe(a.width);
  // The band moves nothing: the page under the app bar starts where the bar ends.
  const main = await page.getByRole('main').boundingBox();
  expect(main.y).toBe(a.y + a.height);
  // One fleet: the stripe, and no fleet chip to put a dot on.
  const card = page.getByRole('region', { name: 'Queued' }).getByRole('article').first();
  await expect(card).toBeVisible();
  expect(await css(card, 'border-left-color')).toBe(local);
  await expect(dotIn(card)).toHaveCount(0);

  // ArrowDown from the local fleet is the peer: its band is its own color.
  await page.keyboard.press('Enter');
  await expect(fleetOption(page, LOCAL)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(fleetPicker(page)).toHaveText(`${PEER} (acme/fleet2 #5)`);
  expect((await hash()).fleet).toBe(PEER);
  await expect(band(page)).toBeVisible();
  expect(await css(band(page), 'background-color')).toBe(peer);
  // Back returns to the local fleet: a pick is a history entry, as before.
  await page.goBack();
  await expect(fleetPicker(page)).toHaveText(`${LOCAL} (acme/host #1)`);
  expect(await css(band(page), 'background-color')).toBe(local);
  expect(errors).toEqual([]);
});

test.describe('G0.11: dark mode', () => {
  test.use({ colorScheme: 'dark' });

  test('the stripe, the dot and the band take the palette\'s dark values', async ({ browser, page }) => {
    const errors = watchErrors(page);
    await page.goto(`${url}&view=board`);
    await expect(page.getByRole('checkbox', { name: 'Dark mode' })).toBeChecked();
    await expect(band(page)).toBeVisible();
    const dark = await css(band(page), 'background-color');
    expect(await css(dotIn(fleetPicker(page)), 'background-color')).toBe(dark);
    const card = page.getByRole('region', { name: 'Queued' }).getByRole('article').first();
    await expect(card).toBeVisible();
    expect(await css(card, 'border-left-color')).toBe(dark);

    // The same fleet in light mode has another value.
    const context = await browser.newContext({ colorScheme: 'light' });
    const lightPage = await context.newPage();
    await lightPage.goto(`${url}&view=board`);
    await expect(band(lightPage)).toBeVisible();
    expect(await css(band(lightPage), 'background-color')).not.toBe(dark);
    await context.close();
    expect(errors).toEqual([]);
  });
});
