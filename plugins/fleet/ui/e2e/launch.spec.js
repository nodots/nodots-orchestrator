// Dispatch (U2.3) against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// As in dependencies.spec.js, this file starts its own e2e/server.js on a free
// loopback port and reads the printed URL, session token in its fragment. The
// server runs the fleet command as $FLEET_UI_FLEET_BIN: here a stub that
// records its argv and answers as `fleet launch <issue> --apply` does, so a
// click goes through the real route and runner and launches nothing.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');

const STUB = `const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\\n');
if (argv[0] !== 'launch') process.exit(64);
const n = Number(argv[1]);
process.stdout.write(JSON.stringify({ cycleId: '20261201T000000Z-e2e1', launched: [{ issue: n }], alarms: [], dryRun: !argv.includes('--apply') }, null, 2) + '\\n');
`;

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
let work = null;
let calls = null;

// The stub's runs so far, each its argv.
const stubCalls = () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-launch-e2e-'));
  const stub = join(work, 'fleet-stub.cjs');
  calls = join(work, 'calls.log');
  writeFileSync(stub, STUB);
  writeFileSync(calls, '');
  const port = await freePort();
  server = spawn(process.execPath, [join(uiDir, 'e2e', 'server.js')], {
    cwd: uiDir,
    env: { ...process.env, FLEET_UI_E2E_PORT: String(port), FLEET_UI_FLEET_BIN: stub, STUB_CALLS: calls },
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
  if (work) rmSync(work, { recursive: true, force: true });
});

test.beforeEach(() => writeFileSync(calls, ''));

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

async function openBoard(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
}

const card = (page, id) => page.getByRole('article', { name: id, exact: true });
const dispatchButtons = page => page.getByRole('button', { name: /^Dispatch / });

test('Board: Dispatch appears on the launchable card only', async ({ page }) => {
  const errors = watchErrors(page);
  await openBoard(page);
  // P1.4 is the fixture's one launchable package.
  await expect(dispatchButtons(page)).toHaveCount(1);
  await expect(card(page, 'P1.4').getByRole('button', { name: 'Dispatch P1.4' })).toBeVisible();
  // Queued, but not launchable: a dependency unmerged, no worker: label, an
  // external worker, an unreadable SCOPE.json, a session.
  for (const id of ['P1.5', 'P1.6', 'P1.7', 'P1.9', 'P1.10']) {
    await expect(card(page, id)).toBeVisible();
    await expect(card(page, id).getByRole('button', { name: /^Dispatch/ })).toHaveCount(0);
  }
  expect(stubCalls()).toEqual([]);
  expect(errors).toEqual([]);
});

test('Board: Dispatch runs fleet launch <issue> --apply once', async ({ page }) => {
  const errors = watchErrors(page);
  await openBoard(page);
  const button = card(page, 'P1.4').getByRole('button', { name: 'Dispatch P1.4' });
  await button.click();
  await expect(card(page, 'P1.4').getByRole('status')).toHaveText('dispatched in cycle 20261201T000000Z-e2e1');
  await expect(button).toBeDisabled();
  const runs = stubCalls();
  expect(runs).toHaveLength(1);
  expect(runs[0].slice(0, 4)).toEqual(['launch', '14', '--apply', '--config']);
  expect(runs[0][4]).toMatch(/fleet\.config\.json$/);
  expect(errors).toEqual([]);
});

test('Dependencies: the side panel offers Dispatch for the launchable package only', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Dependencies' }).click();
  const graph = page.getByRole('group', { name: 'Dependency graph' });
  await expect(graph).toBeVisible();
  await expect(dispatchButtons(page)).toHaveCount(0);

  for (const id of ['P1.5', 'P1.7', 'P1.2']) {
    await graph.getByRole('button', { name: id, exact: true }).click();
    await expect(page.getByRole('complementary', { name: id })).toBeVisible();
    await expect(dispatchButtons(page)).toHaveCount(0);
  }

  await graph.getByRole('button', { name: 'P1.4, launchable' }).click();
  await expect(page.getByRole('complementary', { name: 'P1.4' })).toBeVisible();
  await page.getByRole('button', { name: 'Dispatch P1.4' }).click();
  await expect(page.getByRole('status')).toHaveText('dispatched in cycle 20261201T000000Z-e2e1');
  expect(stubCalls().map(a => a.slice(0, 3))).toEqual([['launch', '14', '--apply']]);
  expect(errors).toEqual([]);
});

test('the server refuses a package that is not launchable with 409, and runs nothing', async ({ request }) => {
  const base = new URL(url).origin;
  const token = new URL(url).hash.replace(/^#token=/, '');
  const res = await request.post(`${base}/api/fleets/fleet/actions/launch`, {
    headers: { Authorization: `Bearer ${token}`, Origin: base, 'Content-Type': 'application/json' },
    data: { issue: 15 },
  });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toContain('not merged');
  expect(stubCalls()).toEqual([]);
});
