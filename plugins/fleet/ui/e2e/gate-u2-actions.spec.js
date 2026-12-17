// UV2 gate, browser half: Run cycle, Stop and Dispatch each show their result,
// and each runs the fleet command once, with the argv in
// plugins/fleet/tests/fixtures/uv2/argv.expected.json.
//
// Like actions.spec.js, this file starts its own e2e/server.js on a free
// loopback port, with the fixture fleet of U0.3 and fixtures/uv2/fleet-stub.cjs
// as $FLEET_UI_FLEET_BIN, and reads the URL, session token in its fragment,
// from its output. The stub records each argv and changes nothing, so Stop
// signals no process and Dispatch launches no worker.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const uv2 = join(uiDir, '..', 'tests', 'fixtures', 'uv2');
const EXPECTED = JSON.parse(readFileSync(join(uv2, 'argv.expected.json'), 'utf8'));
const CYCLE_ID = '20261201T120000Z-uv2a';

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
let callsFile = null;

const calls = () => readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

// The stub ran exactly once since the test began, with argv.expected.json's argv
// for the action; @CONFIG@ is the fixture's config file, wherever server.js put it.
function expectOneRun(action) {
  const runs = calls();
  expect(runs).toHaveLength(1);
  const config = runs[0][runs[0].length - 1];
  expect(config).toMatch(/\/fleet\/fleet\.config\.json$/);
  expect(runs[0]).toEqual(EXPECTED[action].map(s => (s === '@CONFIG@' ? config : s)));
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-e2e-uv2-'));
  callsFile = join(work, 'calls.jsonl');
  writeFileSync(callsFile, '');
  const port = await freePort();
  server = spawn(process.execPath, [join(uiDir, 'e2e', 'server.js')], {
    cwd: uiDir,
    env: { ...process.env, FLEET_UI_E2E_PORT: String(port), FLEET_UI_FLEET_BIN: join(uv2, 'fleet-stub.cjs'), STUB_CALLS: callsFile },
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

test.beforeEach(() => writeFileSync(callsFile, ''));

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

test('Run cycle shows the cycle\'s result', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  const bar = page.getByRole('banner');
  await bar.getByRole('button', { name: 'Run cycle' }).click();
  const dialog = page.getByRole('dialog', { name: 'Run cycle' });
  await dialog.getByRole('button', { name: 'Run cycle' }).click();

  const result = dialog.getByRole('region', { name: 'Result' });
  await expect(result.getByText('Outcome: MOVEMENT')).toBeVisible({ timeout: 30_000 });
  await expect(result.getByText(`Cycle ${CYCLE_ID}`)).toBeVisible();
  await expect(result.getByText('Exit code 0')).toBeVisible();
  expectOneRun('cycle');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test('Stop shows the stop\'s result on the worker card', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  const a = page.getByRole('article', { name: 'worker a', exact: true });
  await a.getByRole('button', { name: 'Stop' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stop worker a' });
  await dialog.getByLabel('Reason').fill('UV2 gate: stop P1.2');
  await dialog.getByRole('button', { name: 'Stop' }).click();

  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(a.getByRole('alert')).toHaveText('fleet stop: #12 stopped by the UV2 stub; agent-ready removed');
  expectOneRun('stop');
  expect(errors).toEqual([]);
});

test('Dispatch shows the launch\'s result on the card', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  const card = page.getByRole('article', { name: 'P1.4', exact: true });
  await card.getByRole('button', { name: 'Dispatch P1.4' }).click();

  await expect(card.getByRole('status')).toHaveText(`dispatched in cycle ${CYCLE_ID}`, { timeout: 30_000 });
  expectOneRun('launch');
  expect(errors).toEqual([]);
});
