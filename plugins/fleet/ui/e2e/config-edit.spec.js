// Editing the config (U2.4) against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server and the
// real PUT /api/fleets/:id/config.
//
// As config.spec.js does, this file starts its own e2e/server.js, so its saves
// change only that server's copy of the fixture. doctor is a stub fleet command
// that reads the config it is given and warns when it names no coordinators, as
// the real doctor does; the test makes no tracker call.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const WARN = 'coordinators: not set; fleet trusts agent-ready, cell:* and worker:* from any account';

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
let stubDir = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stubDir = mkdtempSync(join(tmpdir(), 'fleet-ui-config-edit-e2e-'));
  const stub = join(stubDir, 'fleet-stub.js');
  writeFileSync(stub, `
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv[0] !== 'doctor') process.exit(64);
const c = JSON.parse(fs.readFileSync(argv[argv.indexOf('--config') + 1], 'utf8'));
process.stdout.write('ok    gh (gh): gh version 2.0.0\\n');
if (Array.isArray(c.coordinators) && c.coordinators.length) process.stdout.write('ok    coordinators: ' + c.coordinators.join(', ') + '\\n');
else process.stdout.write(${JSON.stringify(`WARN  ${WARN}\n`)});
process.exit(0);
`);

  const port = await freePort();
  server = spawn(process.execPath, [join(uiDir, 'e2e', 'server.js')], {
    cwd: uiDir,
    env: { ...process.env, FLEET_UI_E2E_PORT: String(port), FLEET_UI_FLEET_BIN: stub },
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
  if (stubDir) rmSync(stubDir, { recursive: true, force: true });
});

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  // A refused save is a 422 the page shows; the browser logs the failed request too.
  page.on('console', msg => { if (msg.type() === 'error' && !/status of 422/.test(msg.text())) errors.push(msg.text()); });
  return errors;
}

// Opens the Config view; returns the config file's path, as the view shows it.
async function openConfig(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Config' }).click();
  await expect(page.getByRole('heading', { name: 'Config', level: 2 })).toBeVisible();
  const file = page.getByText(/\/fleet\/fleet\.config\.json$/);
  await expect(file).toBeVisible();
  return (await file.textContent()).trim();
}

const backups = file => readdirSync(dirname(file)).filter(n => n.startsWith(`${basename(file)}.bak-`));

test('an invalid edit is refused with the validator\'s message, and the file is unchanged', async ({ page }) => {
  const errors = watchErrors(page);
  const file = await openConfig(page);
  const before = readFileSync(file, 'utf8');
  await page.getByRole('button', { name: 'Edit' }).click();
  const form = page.getByRole('form', { name: 'Config' });
  await form.getByRole('textbox', { name: 'epic', exact: true }).fill('-1');
  await page.getByRole('button', { name: 'Save & run doctor' }).click();
  await expect(page.getByText(/422 fleet config: epic must be a positive issue number/)).toBeVisible();
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(backups(file)).toEqual([]);
  // Discard drops the edit.
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(form.getByRole('textbox', { name: 'epic', exact: true })).toHaveValue('1');
  await expect(form.getByRole('textbox', { name: 'epic', exact: true })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('adding a coordinator in the form and saving clears the doctor warning', async ({ page }) => {
  const errors = watchErrors(page);
  const file = await openConfig(page);
  const before = readFileSync(file, 'utf8');
  expect(JSON.parse(before).coordinators).toBeUndefined();

  const panel = page.getByRole('region', { name: 'Doctor' });
  await expect(panel.getByRole('listitem').filter({ hasText: WARN })).toHaveCount(1);
  const section = page.getByRole('region', { name: 'Coordinators' });
  await expect(section.getByRole('alert')).toContainText('coordinators is not set');

  await page.getByRole('button', { name: 'Edit' }).click();
  await section.getByRole('textbox', { name: 'New coordinator' }).fill('octo');
  await section.getByRole('button', { name: 'Add coordinator' }).click();
  await expect(section.getByRole('textbox', { name: 'coordinators[0]', exact: true })).toHaveValue('octo');
  await page.getByRole('button', { name: 'Save & run doctor' }).click();

  await expect(page.getByText(/^saved; the old file is at /)).toBeVisible();
  await expect(panel.getByText('doctor passed')).toBeVisible();
  await expect(panel.getByRole('listitem').filter({ hasText: 'coordinators: octo' })).toHaveCount(1);
  await expect(panel.getByRole('listitem').filter({ hasText: WARN })).toHaveCount(0);
  await expect(section.getByRole('alert')).toHaveCount(0);
  await expect(section.getByRole('textbox', { name: 'coordinators[0]', exact: true })).toHaveValue('octo');

  // On disk: the file holds the change and nothing else; the old file is the backup.
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...JSON.parse(before), coordinators: ['octo'] });
  const baks = backups(file);
  expect(baks).toHaveLength(1);
  expect(readFileSync(join(dirname(file), baks[0]), 'utf8')).toBe(before);
  expect(existsSync(`${file}.tmp`)).toBe(false);
  expect(errors).toEqual([]);
});
