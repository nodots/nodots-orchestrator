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
  return page.getByRole('list', { name: 'Cycle records' });
}

test('the fixture has the five cycle records this test expects', () => {
  expect(fixtureCycles.map(c => c.cycleId)).toEqual([
    '20261128T080000Z-0005', '20261127T080000Z-0004', '20261126T080000Z-0003', '20261125T080000Z-0002', '20261124T080000Z-0001',
  ]);
});

test('the list shows the five cycle records newest first, with outcome and streak', async ({ page }) => {
  const errors = watchErrors(page);
  const list = await openCycles(page);
  const rows = list.getByRole('button');
  await expect(rows).toHaveCount(fixtureCycles.length);
  for (const [i, c] of fixtureCycles.entries()) {
    const row = rows.nth(i);
    await expect(row).toHaveAccessibleName(c.cycleId);
    await expect(row).toContainText(`${c.outcome} · streak ${c.streak}`);
  }
  expect(errors).toEqual([]);
});

test('the chart has one point per record; the outcome filter narrows the list; the detail shows the selected record', async ({ page }) => {
  const errors = watchErrors(page);
  const list = await openCycles(page);
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  for (const name of ['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued']) {
    await expect(chart.getByRole('figure', { name }).getByTestId('point')).toHaveCount(fixtureCycles.length);
  }
  // Blocked: every fixture record carries counts.blocked 1, titled by its cycle id, oldest first.
  const blockedPoints = chart.getByRole('figure', { name: 'Blocked' }).getByTestId('point');
  for (const [i, c] of [...fixtureCycles].reverse().entries()) {
    await expect(blockedPoints.nth(i).locator('title')).toHaveText(`${c.cycleId}: 1`);
  }

  // The newest record is selected: latched, with its alarms.
  const newest = page.getByRole('region', { name: 'Cycle 20261128T080000Z-0005' });
  await expect(newest.getByRole('region', { name: 'Latched' })).toContainText('3 consecutive cycles without movement');
  await expect(newest.getByRole('region', { name: 'Alarms' })).toContainText('escalation-cap (#13)');
  await expect(newest.getByRole('region', { name: 'Movement' })).toHaveCount(0);

  await page.getByLabel('Outcome').selectOption('movement');
  await expect(list.getByRole('button')).toHaveCount(1);
  const first = page.getByRole('region', { name: 'Cycle 20261124T080000Z-0001' });
  await expect(first.getByRole('region', { name: 'Movement' })).toContainText('P1.1 (#11): merged acme/api#101');
  await expect(first.getByRole('region', { name: 'Counts' })).toContainText('WIP free 0/2');
  await expect(first.getByRole('region', { name: 'Latched' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

const SERIES_NAMES = ['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued'];

// The chart figures' boxes, in series order, once the view has its records.
async function figureBoxes(page) {
  await openCycles(page);
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart.getByRole('figure')).toHaveCount(SERIES_NAMES.length);
  const boxes = [];
  for (const name of SERIES_NAMES) {
    const figure = chart.getByRole('figure', { name });
    boxes.push({ figure: await figure.boundingBox(), baseline: await figure.getByTestId('baseline').boundingBox() });
  }
  return boxes;
}

test('at 1920 px the charts fill the content width, two to a row, above the filter, the list and the detail', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const boxes = await figureBoxes(page);
  const mainWidth = await page.locator('main').evaluate(el => {
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  });
  for (const { figure, baseline } of boxes) {
    expect(figure.width).toBeGreaterThanOrEqual(0.45 * mainWidth);
    expect(figure.height).toBeGreaterThanOrEqual(200);
    expect(baseline.width).toBeGreaterThanOrEqual(0.9 * figure.width);
  }
  // Two per row: the first two share a top, the next two share a lower one.
  expect(boxes[1].figure.y).toBe(boxes[0].figure.y);
  expect(boxes[3].figure.y).toBe(boxes[2].figure.y);
  expect(boxes[2].figure.y).toBeGreaterThan(boxes[0].figure.y);
  // The grid sits above the outcome filter, the list and the detail.
  const gridBottom = Math.max(...boxes.map(b => b.figure.y + b.figure.height));
  for (const below of [
    page.getByLabel('Outcome'),
    page.getByRole('list', { name: 'Cycle records' }),
    page.getByRole('region', { name: 'Cycle 20261128T080000Z-0005' }),
  ]) expect((await below.boundingBox()).y).toBeGreaterThan(gridBottom);
  expect(errors).toEqual([]);
});

test('at 1000 px each chart has its own row', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1000, height: 1080 });
  const boxes = await figureBoxes(page);
  for (const [i, { figure }] of boxes.entries()) {
    expect(figure.height).toBeGreaterThanOrEqual(200);
    if (i > 0) expect(figure.y).toBeGreaterThanOrEqual(boxes[i - 1].figure.y + boxes[i - 1].figure.height);
  }
  expect(errors).toEqual([]);
});
