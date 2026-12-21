// N0.5: the Workers view against the ui-tmux fixture fleet
// (plugins/fleet/tests/fixtures/ui-tmux/), through the real fleet-ui server.
// Worker a's running session carries a tmux terminal record, so its card shows
// `fleet attach P1.2` and the tmux target; worker b's closed session carries one
// too, and its card shows neither.
//
// Like workers.spec.js, this file starts its own e2e/server.js on a free
// loopback port, here with FLEET_E2E_SETUP naming the ui-tmux setup script, and
// reads the printed URL, which carries the session token.
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const setupScript = join(uiDir, '..', 'tests', 'fixtures', 'ui-tmux', 'setup.sh');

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
    env: { ...process.env, FLEET_UI_E2E_PORT: String(port), FLEET_E2E_SETUP: setupScript },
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
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

async function openWorkers(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  await expect(page.getByRole('heading', { name: 'Workers', level: 2 })).toBeVisible();
}

test('a running tmux worker shows fleet attach <id>, its tmux target and a copy button', async ({ page }) => {
  const errors = watchErrors(page);
  await openWorkers(page);
  const a = page.getByRole('article', { name: 'worker a', exact: true });
  await expect(a.getByText('running', { exact: true })).toBeVisible();
  await expect(a.getByText('fleet attach P1.2', { exact: true })).toBeVisible();
  await expect(a.getByText('fleet-P1.2:0', { exact: true })).toBeVisible();
  await expect(a.getByRole('button', { name: 'Copy fleet attach P1.2' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the copy button puts the attach command on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const errors = watchErrors(page);
  await openWorkers(page);
  const a = page.getByRole('article', { name: 'worker a', exact: true });
  await a.getByRole('button', { name: 'Copy fleet attach P1.2' }).click();
  await expect(a.getByText('copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('fleet attach P1.2');
  expect(errors).toEqual([]);
});

test('an ended tmux session shows no attach line', async ({ page }) => {
  const errors = watchErrors(page);
  await openWorkers(page);
  const b = page.getByRole('article', { name: 'worker b', exact: true });
  await expect(b).toContainText('session closed (pr) after 4h 30m');
  await expect(b).not.toContainText('fleet attach');
  await expect(b.getByRole('button', { name: /^Copy/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});
