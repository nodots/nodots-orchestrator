// B0.7: the view nav collapses to an icon rail, at 1920x1080, against the
// fixture fleet of U0.3 through the real fleet-ui server. Collapsed, the nav is
// at most 64 px wide and main gains at least 130 px; each view is still a
// button named by its label, and selecting one shows that view.
//
// Like board.spec.js, this file starts its own e2e/server.js on a free loopback
// port and reads the URL, session token in its fragment, from its output.
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = ['Now', 'Board', 'Dependencies', 'Workers', 'Alarms', 'Cycles', 'Config'];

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

test.use({ viewport: { width: 1920, height: 1080 } });

const width = async locator => (await locator.boundingBox()).width;

test('collapsed, the nav is a rail at most 64 px wide and main gains at least 130 px', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  // Now is the default view; open the Board.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();

  const bar = page.getByRole('banner');
  const nav = page.getByRole('navigation', { name: 'Views' });
  const main = page.getByRole('main');

  // The toggle is in neither the nav nor the app bar.
  await expect(bar.getByRole('button', { name: /navigation/ })).toHaveCount(0);
  const collapse = page.getByRole('button', { name: 'Collapse navigation' });
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('button')).toHaveText(VIEWS);
  const navBefore = await width(nav);
  const mainBefore = await width(main);

  await collapse.click();
  const expand = page.getByRole('button', { name: 'Expand navigation' });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toHaveAttribute('data-collapsed', 'true');
  // The width animates; wait for it to settle.
  await expect.poll(() => width(nav)).toBeLessThanOrEqual(64);
  await expect.poll(async () => (await width(main)) - mainBefore).toBeGreaterThanOrEqual(130);

  // Every view is a button named by its label, and selecting one shows it.
  await expect(nav.getByRole('button')).toHaveCount(VIEWS.length);
  for (const name of VIEWS) {
    await nav.getByRole('button', { name }).click();
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  }
  await nav.getByRole('button', { name: 'Board' }).hover();
  await expect(page.getByRole('tooltip', { name: 'Board' })).toBeVisible();

  await expand.click();
  await expect(page.getByRole('button', { name: 'Collapse navigation' })).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('button')).toHaveText(VIEWS);
  await expect.poll(() => width(nav)).toBe(navBefore);
  await expect.poll(() => width(main)).toBe(mainBefore);
  expect(errors).toEqual([]);
});
