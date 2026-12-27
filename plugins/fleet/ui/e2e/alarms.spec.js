// The Alarms view against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// Like board.spec.js, this file starts its own e2e/server.js on a free loopback
// port and reads the URL, session token in its fragment, from its output.
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const stateDir = join(uiDir, '..', 'tests', 'fixtures', 'ui', 'fleet', 'state');

// The expected alarms, read from the fixture's own cycle records: one in the
// newest record is open, one only in older records is resolved.
const records = readdirSync(join(stateDir, 'cycles'))
  .filter(n => n.endsWith('.json'))
  .map(n => JSON.parse(readFileSync(join(stateDir, 'cycles', n), 'utf8')))
  .sort((a, b) => String(a.cycleId).localeCompare(String(b.cycleId)));
const keyOf = a => `${a.code}#${a.issue === undefined ? '' : a.issue}`;
const newestKeys = new Set(records[records.length - 1].alarms.map(keyOf));
const allAlarms = new Map();
for (const rec of records) for (const a of rec.alarms) allAlarms.set(keyOf(a), a);
const expectedOpen = [...allAlarms.values()].filter(a => newestKeys.has(keyOf(a)));
const expectedResolved = [...allAlarms.values()].filter(a => !newestKeys.has(keyOf(a)));
const cyclesOpen = a => records.filter(r => r.alarms.some(x => keyOf(x) === keyOf(a))).length;
const fixtureState = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));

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

async function openAlarms(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Alarms' }).click();
  await expect(page.getByRole('heading', { name: 'Alarms', level: 2 })).toBeVisible();
}

const rowCodes = page => page.getByRole('table', { name: 'Alarms' }).locator('tbody tr').evaluateAll(rs => rs.map(r => r.getAttribute('data-code')));

test('the fixture has the alarms and the latch this test expects', () => {
  expect(expectedOpen.map(a => a.code)).toEqual(['unlaunchable', 'escalation-cap', 'latched', 'launch-trust']);
  expect(expectedResolved.map(a => a.code).sort()).toEqual(['pulls-failed', 'wip-cap', 'worker-vanished']);
  expect(fixtureState.latched && fixtureState.latched.reason).toBeTruthy();
});

test('open and resolved alarms match the fixture', async ({ page }) => {
  const errors = watchErrors(page);
  await openAlarms(page);

  await expect(page.getByRole('tab', { name: `Open (${expectedOpen.length})` })).toBeVisible();
  expect((await rowCodes(page)).sort()).toEqual(expectedOpen.map(a => a.code).sort());
  for (const a of expectedOpen) {
    const row = page.locator(`tr[data-code="${a.code}"]`);
    await expect(row.locator('td').nth(3)).toHaveText(String(cyclesOpen(a)));
  }
  await expect(page.locator('tr[data-code="unlaunchable"]')).toContainText('P1.8 (#18)');

  await page.getByRole('tab', { name: `Resolved (${expectedResolved.length})` }).click();
  await expect(page.locator('tr[data-code="pulls-failed"]')).toBeVisible();
  expect((await rowCodes(page)).sort()).toEqual(expectedResolved.map(a => a.code).sort());
  expect(errors).toEqual([]);
});

test('a latched fixture state shows the latch with its reason', async ({ page }) => {
  const errors = watchErrors(page);
  await openAlarms(page);
  const latch = page.getByRole('region', { name: 'Latch' });
  await expect(latch).toContainText('Latched');
  await expect(latch).toContainText(fixtureState.latched.reason);
  await expect(latch).toContainText(fixtureState.latched.at);
  await expect(latch).toContainText(`Streak: ${fixtureState.streak}`);
  expect(errors).toEqual([]);
});

test('the kind filter and the detail panel', async ({ page }) => {
  const errors = watchErrors(page);
  await openAlarms(page);
  await page.getByLabel('Kind').selectOption('halt');
  await expect(page.locator('tr[data-code="unlaunchable"]')).toHaveCount(0);
  expect(await rowCodes(page)).toEqual(['latched']);
  await page.getByLabel('Kind').selectOption('decision');
  await expect(page.locator('tr[data-code="latched"]')).toHaveCount(0);
  expect(await rowCodes(page)).toEqual(['escalation-cap']);

  await page.getByRole('button', { name: 'escalation-cap #13' }).click();
  const panel = page.getByRole('region', { name: 'Alarm detail' });
  const cap = expectedOpen.find(a => a.code === 'escalation-cap');
  await expect(panel).toContainText('needs a decision');
  await expect(panel).toContainText('failed maxEscalations times');
  await expect(panel).toContainText(cap.detail);
  await expect(panel).toContainText(`Open ${cyclesOpen(cap)} cycles`);
  expect(errors).toEqual([]);
});
