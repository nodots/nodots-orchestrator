// The Board and the app shell against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// The page needs the session token fleet-ui prints, and Playwright's webServer
// does not hand its output to a test, so this file starts its own e2e/server.js
// on a second free loopback port and reads the printed URL from it.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(uiDir, '..', 'tests', 'fixtures', 'ui');

// The expected Board, read from the fixture's own issues: the epic's packages
// (a **Part of** #1 line), each in the column of its cell: label.
const COLUMN = {
  'cell:queued': 'Queued',
  'cell:active': 'Active',
  'cell:blocked': 'Active',
  'cell:awaiting-review': 'Awaiting review',
  'cell:merged': 'Merged',
};
const issues = JSON.parse(readFileSync(join(fixtureDir, 'gh-root', 'acme__host', 'issues.json'), 'utf8'));
const fixturePackages = issues
  .filter(i => /\*\*Part of\*\* #1\b/.test(i.body))
  .map(i => {
    const cell = i.labels.find(l => l.startsWith('cell:'));
    const worker = i.labels.find(l => l.startsWith('worker:'));
    return { id: i.title.split(' ')[0], issue: i.number, state: i.state, cell, column: COLUMN[cell], worker: worker ? worker.slice('worker:'.length) : null };
  });
// The Board shows no closed issue unless it merged (P1.11 is closed and queued).
const boardPackages = fixturePackages.filter(p => p.state !== 'CLOSED' || p.cell === 'cell:merged');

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

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

test('the fixture has the packages this test expects', () => {
  expect(fixturePackages.map(p => p.id)).toEqual(['P1.1', 'P1.2', 'P1.3', 'P1.4', 'P1.5', 'P1.6', 'P1.7', 'P1.8', 'P1.9', 'P1.10', 'P1.11', 'P1.12']);
  for (const p of fixturePackages) expect(p.column, `${p.id} ${p.cell}`).toBeTruthy();
});

test('the token leaves the address bar, and every API call carries it', async ({ page }) => {
  const token = url.split('#token=')[1];
  const apiCalls = [];
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) apiCalls.push(req); });
  const errors = watchErrors(page);

  await page.goto(url);

  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Merged' }).getByRole('article', { name: 'P1.1' })).toBeVisible();

  expect(page.url()).not.toContain('token');
  expect(page.url()).not.toContain(token);
  expect(apiCalls.length).toBeGreaterThanOrEqual(3);
  for (const req of apiCalls) expect(await req.headerValue('authorization'), req.url()).toBe(`Bearer ${token}`);
  expect(errors).toEqual([]);
});

test('the Board shows each fixture package in the column of its cell label, with worker, PR and stamp', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();

  for (const p of boardPackages) {
    const card = page.getByRole('region', { name: p.column }).getByRole('article', { name: p.id, exact: true });
    await expect(card, `${p.id} in ${p.column}`).toBeVisible();
    await expect(card).toContainText(`#${p.issue}`);
    await expect(card).toContainText(p.worker ? `worker ${p.worker}` : 'no worker');
    if (p.cell === 'cell:blocked') await expect(card.getByText('blocked', { exact: true })).toBeVisible();
  }
  // Q9.1 is a package of another epic in the same host repo.
  await expect(page.getByRole('article', { name: 'Q9.1' })).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'P1.11', exact: true })).toHaveCount(0);

  // PR and stamp, from the fixture's PRs and comments.
  const merged = page.getByRole('region', { name: 'Merged' }).getByRole('article', { name: 'P1.1', exact: true });
  await expect(merged.getByRole('link', { name: 'acme/api#101' })).toHaveAttribute('href', 'https://example.invalid/acme/api/pull/101');
  await expect(merged).toContainText('stamp api-ci-412 @ 1111111 (current)');
  const review = page.getByRole('region', { name: 'Awaiting review' }).getByRole('article', { name: 'P1.3', exact: true });
  await expect(review.getByRole('link', { name: 'acme/web#201' })).toBeVisible();
  await expect(review).toContainText('stamp web-ci-81 @ 2222222 (current)');
  await expect(review).toContainText('attempt 2 · tier strongest');
  const release = page.getByRole('region', { name: 'Active' }).getByRole('article', { name: 'P1.8', exact: true });
  await expect(release.getByRole('link', { name: 'acme/web#202 (draft)' })).toBeVisible();
  await expect(release).toContainText('stamp web-ci-90 @ 7777777 (stale)');
  const active = page.getByRole('region', { name: 'Active' }).getByRole('article', { name: 'P1.2', exact: true });
  await expect(active).toContainText('no PR');
  await expect(active).toContainText('attempt 1 · tier default');
  const reports = page.getByRole('region', { name: 'Queued' }).getByRole('article', { name: 'P1.5', exact: true });
  await expect(reports).toContainText('waits on P1.2');

  // Summary tiles, from the same packages.
  await expect(page.getByRole('group', { name: 'Packages' }).getByTestId('tile-value')).toHaveText(String(boardPackages.length));
  await expect(page.getByRole('group', { name: 'Launchable' }).getByTestId('tile-value')).toHaveText('1');
  expect(errors).toEqual([]);
});

test('the first Board column is Backlog, empty on the fixture fleet', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  const headings = page.getByRole('heading', { level: 3 });
  await expect(headings.first()).toHaveText('Backlog (0)');
  await expect(headings.nth(1)).toHaveText(/^Queued \(\d+\)$/);
  await expect(page.getByRole('region', { name: 'No column' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Backlog' }).getByTestId('tile-value')).toHaveText('0');
  expect(errors).toEqual([]);
});

test('at 1920x1080 with the nav expanded, no card is taller than 200 px, not counting the Dispatch button', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Awaiting review' }).getByRole('article', { name: 'P1.3', exact: true }))
    .toContainText('attempt 2 · tier strongest');

  const cards = page.getByRole('region').getByRole('article');
  await expect(cards).toHaveCount(boardPackages.length);
  const heights = await cards.evaluateAll(articles => articles.map(a => {
    const button = a.querySelector('button[aria-label^="Dispatch "]');
    let dispatch = 0;
    if (button) {
      const box = button.parentElement;
      dispatch = box.getBoundingClientRect().height + parseFloat(box.ownerDocument.defaultView.getComputedStyle(box).marginTop);
    }
    return { id: a.getAttribute('aria-label'), height: a.getBoundingClientRect().height - dispatch };
  }));
  expect(heights.some(h => h.height > 0)).toBe(true);
  for (const h of heights) expect(h.height, `${h.id} is ${h.height} px tall`).toBeLessThanOrEqual(200);

  // The PR and the stamp share one line; the PR gives way first, so no stamp,
  // and so no current or stale, is cut off.
  const stamps = await cards.evaluateAll(articles => articles.map(a => {
    const lines = [...a.querySelectorAll('[data-line="pr"]')];
    if (lines.length !== 1) return { id: a.getAttribute('aria-label'), lines: lines.length };
    // The stamp's text element ends inside the line and inside its own box.
    const box = lines[0].lastElementChild;
    const text = box.firstElementChild || box;
    const right = text.getBoundingClientRect().right;
    const clipped = right > lines[0].getBoundingClientRect().right + 0.5 || right > box.getBoundingClientRect().right + 0.5;
    return { id: a.getAttribute('aria-label'), lines: 1, clipped, height: lines[0].getBoundingClientRect().height };
  }));
  for (const s of stamps) {
    expect(s.lines, `${s.id} has one PR line`).toBe(1);
    expect(s.clipped, `${s.id} stamp is clipped`).toBe(false);
    expect(s.height, `${s.id} PR line is one line`).toBeLessThan(30);
  }
  expect(errors).toEqual([]);
});

test('a waits-on line expands to one entry per line with its details toggle', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  const reports = page.getByRole('region', { name: 'Queued' }).getByRole('article', { name: 'P1.5', exact: true });
  const toggle = reports.getByRole('button', { name: 'details' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(reports.getByRole('list')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(reports.getByRole('list').getByRole('listitem')).toHaveText(['P1.2']);
  expect(errors).toEqual([]);
});

test('the nav lists seven views, and each renders without error', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  const nav = page.getByRole('navigation', { name: 'Views' });
  await expect(nav.getByRole('button')).toHaveText(VIEWS);
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  for (const name of VIEWS) {
    await nav.getByRole('button', { name }).click();
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Dry run' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Run cycle' })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('the MUI theme applies under the server Content-Security-Policy', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  const bar = page.locator('header').first();
  await expect(bar).toBeVisible();
  // The theme's primary color, #1f4e79, on the app bar.
  await expect(bar).toHaveCSS('background-color', 'rgb(31, 78, 121)');
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  expect(errors).toEqual([]);
});
