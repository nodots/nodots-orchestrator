// The Cycles view against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// As in board.spec.js, this file starts its own e2e/server.js on a second free
// loopback port and reads the printed URL, session token in its fragment.
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const cyclesDir = join(uiDir, '..', 'tests', 'fixtures', 'ui', 'fleet', 'state', 'cycles');

// The expected list, read from the fixture's own records: newest first by cycle id.
const fixtureCycles = readdirSync(cyclesDir)
  .filter(n => n.endsWith('.json'))
  .map(n => JSON.parse(readFileSync(join(cyclesDir, n), 'utf8')))
  .sort((a, b) => b.cycleId.localeCompare(a.cycleId));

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

async function openCycles(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Cycles' }).click();
  await expect(page.getByRole('region', { name: 'Counts per cycle' })).toBeVisible();
}

// A1.4: the view is the charts; none of the removed parts is on the page.
async function expectNoRecordUi(page) {
  await expect(page.getByRole('list', { name: 'Cycle records' })).toHaveCount(0);
  await expect(page.getByLabel('Outcome')).toHaveCount(0);
  await expect(page.getByRole('region', { name: /^Cycle \d/ })).toHaveCount(0);
  // No button selects a record (the Merged tile, shared by every view, is not one).
  for (const c of fixtureCycles) await expect(page.getByRole('button', { name: c.cycleId })).toHaveCount(0);
}

test('the fixture has the five cycle records this test expects', () => {
  expect(fixtureCycles.map(c => c.cycleId)).toEqual([
    '20261128T080000Z-0005', '20261127T080000Z-0004', '20261126T080000Z-0003', '20261125T080000Z-0002', '20261124T080000Z-0001',
  ]);
});

test('the chart has one point per record, and the page has no list, no filter and no record detail', async ({ page }) => {
  const errors = watchErrors(page);
  await openCycles(page);
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  for (const name of ['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued']) {
    await expect(chart.getByRole('figure', { name }).getByTestId('point')).toHaveCount(fixtureCycles.length);
  }
  // Blocked: every fixture record carries counts.blocked 1, titled by its cycle id, oldest first.
  const blockedPoints = chart.getByRole('figure', { name: 'Blocked' }).getByTestId('point');
  for (const [i, c] of [...fixtureCycles].reverse().entries()) {
    await expect(blockedPoints.nth(i).locator('title')).toHaveText(`${c.cycleId}: 1`);
  }

  await expectNoRecordUi(page);
  expect(errors).toEqual([]);
});

const SERIES_NAMES = ['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued'];

// The cards' boxes, in series order, once the view has its records.
async function cardBoxes(page) {
  await openCycles(page);
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart.getByRole('figure')).toHaveCount(SERIES_NAMES.length);
  const boxes = [];
  for (const name of SERIES_NAMES) boxes.push(await chart.getByRole('figure', { name }).boundingBox());
  return boxes;
}

const rows = boxes => [...new Set(boxes.map(b => Math.round(b.y)))].length;

test('at 1440 px the five cards share one row and each is at most 140 px high', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const boxes = await cardBoxes(page);
  expect(rows(boxes)).toBe(1);
  for (const b of boxes) {
    expect(b.height).toBeLessThanOrEqual(140);
    expect(b.height).toBeGreaterThanOrEqual(100);
  }
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width + 15);
  expect(errors).toEqual([]);
});

test('each card shows its newest count; the fixture records carry Blocked 1', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCycles(page);
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart.getByRole('figure', { name: 'Blocked' }).getByTestId('count')).toHaveText('1');
  for (const name of SERIES_NAMES) await expect(chart.getByRole('figure', { name }).getByTestId('label')).toHaveText(name);
});

test('hovering a card and focusing it with the keyboard both show the record\'s count, cycle and time', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCycles(page);
  const card = page.getByRole('region', { name: 'Counts per cycle' }).getByRole('figure', { name: 'Blocked' });
  const newest = fixtureCycles[0];
  await card.hover();
  await expect(card.getByTestId('readout')).toContainText(' · ');
  await expect(card.getByTestId('marker')).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(card.getByTestId('readout')).toHaveCount(0);
  await card.focus();
  await expect(card.getByTestId('readout')).toHaveText(`1 · ${newest.cycleId} · ${newest.at.slice(0, 10)} ${newest.at.slice(11, 16)} UTC`);
  await page.keyboard.press('ArrowLeft');
  await expect(card.getByTestId('readout')).toContainText(fixtureCycles[1].cycleId);
});

test('at 1000 px the cards are three to a row, at 700 px two, and under 600 px one', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  const three = await cardBoxes(page);
  expect(three[1].y).toBe(three[0].y);
  expect(three[2].y).toBe(three[0].y);
  expect(three[3].y).toBeGreaterThan(three[0].y);
  expect(three[3].y).toBe(three[4].y);
  await page.setViewportSize({ width: 700, height: 900 });
  const two = await cardBoxes(page);
  expect(two[1].y).toBe(two[0].y);
  expect(two[2].y).toBeGreaterThan(two[0].y);
  await page.setViewportSize({ width: 500, height: 900 });
  const one = await cardBoxes(page);
  for (let i = 1; i < one.length; i++) expect(one[i].y).toBeGreaterThan(one[i - 1].y);
});

test('at 390 px there is no horizontal scroll', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await cardBoxes(page);
  const { scroll, client } = await page.locator('html').evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(scroll).toBeLessThanOrEqual(client);
  expect(errors).toEqual([]);
});
