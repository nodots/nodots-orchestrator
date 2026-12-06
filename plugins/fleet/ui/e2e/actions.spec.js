// Dry run, Run cycle and Resume (U2.1b) against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server and
// U2.1's action routes.
//
// The fleet command those routes run is a stub ($FLEET_UI_FLEET_BIN), written
// to a temp directory: a real `fleet cycle --apply` on the fixture would launch
// a worker for its launchable package. The stub records its argv, one JSON line
// per run, and prints what the real command prints: a cycle report as JSON for
// `cycle --json`, a line for `resume`. `cycle --apply` waits for a release file,
// so the test can see the progress before the result.
//
// Like board.spec.js, this file starts its own e2e/server.js on a free loopback
// port and reads the URL, session token in its fragment, from its output.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');

const CYCLE_ID = '20261201T120000Z-e2e1';
const STUB = `const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\\n');
const report = apply => JSON.stringify({ cycleId: ${JSON.stringify(CYCLE_ID)}, dryRun: !apply, outcome: apply ? 'movement' : 'exhaustion', alarms: apply ? [] : [{ code: 'latched' }] }) + '\\n';
if (argv[0] === 'cycle' && argv.includes('--apply')) {
  const started = Date.now();
  const wait = () => {
    if (fs.existsSync(process.env.STUB_RELEASE)) { process.stdout.write(report(true)); process.stderr.write('cycle: 1 launched\\n'); process.exit(0); }
    if (Date.now() - started > 60000) { process.stderr.write('stub: never released\\n'); process.exit(70); }
    setTimeout(wait, 50);
  };
  wait();
} else if (argv[0] === 'cycle') {
  process.stdout.write(report(false));
  process.exit(0);
} else if (argv[0] === 'resume') {
  process.stdout.write('latch cleared; reason recorded.\\n');
  process.exit(0);
} else process.exit(64);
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
let callsFile = null;
let releaseFile = null;

// The stub's runs so far, each its argv without the trailing --config <file>.
function calls() {
  if (!existsSync(callsFile)) return [];
  return readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(l => {
    const argv = JSON.parse(l);
    expect(argv.slice(-2, -1)).toEqual(['--config']);
    return argv.slice(0, -2);
  });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-e2e-actions-'));
  const stub = join(work, 'fleet-stub.cjs');
  writeFileSync(stub, STUB);
  callsFile = join(work, 'calls.jsonl');
  releaseFile = join(work, 'release');
  const port = await freePort();
  server = spawn(process.execPath, [join(uiDir, 'e2e', 'server.js')], {
    cwd: uiDir,
    env: { ...process.env, FLEET_UI_E2E_PORT: String(port), FLEET_UI_FLEET_BIN: stub, STUB_CALLS: callsFile, STUB_RELEASE: releaseFile },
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

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

async function openFleet(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
}

test('Run cycle confirms, shows progress, then the cycle\'s outcome', async ({ page }) => {
  const errors = watchErrors(page);
  await openFleet(page);
  const before = calls().length;

  const bar = page.getByRole('banner');
  await expect(bar.getByRole('button', { name: 'Run cycle' })).toBeEnabled();
  await bar.getByRole('button', { name: 'Run cycle' }).click();
  const dialog = page.getByRole('dialog', { name: 'Run cycle' });
  await expect(dialog).toContainText('fleet cycle --apply on fleet');
  // Cancel runs nothing.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(calls()).toHaveLength(before);

  await bar.getByRole('button', { name: 'Run cycle' }).click();
  await dialog.getByRole('button', { name: 'Run cycle' }).click();
  await expect(dialog.getByRole('progressbar', { name: 'running cycle' })).toBeVisible();
  await expect.poll(() => calls().length).toBe(before + 1);
  expect(calls()[before]).toEqual(['cycle', '--apply', '--json']);
  await expect(dialog.getByRole('button')).toHaveCount(0);

  writeFileSync(releaseFile, '');
  const result = dialog.getByRole('region', { name: 'Result' });
  await expect(result.getByText('Outcome: MOVEMENT')).toBeVisible();
  await expect(result.getByText(`Cycle ${CYCLE_ID}`)).toBeVisible();
  await expect(result.getByText('Exit code 0')).toBeVisible();
  await expect(dialog.getByRole('progressbar')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test('Dry run confirms, then shows the dry run\'s outcome', async ({ page }) => {
  const errors = watchErrors(page);
  await openFleet(page);
  const before = calls().length;

  await page.getByRole('banner').getByRole('button', { name: 'Dry run' }).click();
  const dialog = page.getByRole('dialog', { name: 'Dry run' });
  await expect(dialog).toContainText('changes nothing');
  expect(calls()).toHaveLength(before);
  await dialog.getByRole('button', { name: 'Dry run' }).click();

  const result = dialog.getByRole('region', { name: 'Result' });
  await expect(result.getByText('Outcome: EXHAUSTION')).toBeVisible();
  await expect(result.getByText('Alarms: latched')).toBeVisible();
  expect(calls().slice(before)).toEqual([['cycle', '--json']]);
  expect(errors).toEqual([]);
});

test('Resume cannot be sent without a reason, and sends the one given', async ({ page }) => {
  const errors = watchErrors(page);
  await openFleet(page);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Alarms' }).click();
  await expect(page.getByRole('heading', { name: 'Alarms', level: 2 })).toBeVisible();
  const before = calls().length;

  await page.getByRole('main').getByRole('button', { name: 'Resume' }).click();
  const dialog = page.getByRole('dialog', { name: 'Resume' });
  const send = dialog.getByRole('button', { name: 'Resume' });
  const reason = dialog.getByRole('textbox', { name: 'Reason' });
  await expect(send).toBeDisabled();
  await reason.fill('   ');
  await expect(send).toBeDisabled();
  expect(calls()).toHaveLength(before);

  const text = 'read the last three reports; the gh outage is over';
  await reason.fill(text);
  await send.click();
  const result = dialog.getByRole('region', { name: 'Result' });
  await expect(result.getByText('Exit code 0')).toBeVisible();
  await expect(result).toContainText('latch cleared; reason recorded.');
  expect(calls().slice(before)).toEqual([['resume', '--reason', text]]);
  expect(errors).toEqual([]);
});
