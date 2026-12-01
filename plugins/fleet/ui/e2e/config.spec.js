// The Config view against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// As board.spec.js does, this file starts its own e2e/server.js and reads the
// printed URL. The doctor panel runs `doctor` on the fleet command named by
// FLEET_UI_FLEET_BIN; here that is a stub written to a temp directory, so the
// test makes no tracker call and knows each line doctor prints.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(uiDir, '..', 'tests', 'fixtures', 'ui');

// The fixture config's own keys, as leaf paths (targets[0].repo, workers.a.mode).
const fixtureConfig = JSON.parse(readFileSync(join(fixtureDir, 'fleet', 'fleet.config.json'), 'utf8'));
function leafPaths(value, prefix = '') {
  if (Array.isArray(value) && value.length) return value.flatMap((v, i) => leafPaths(v, `${prefix}[${i}]`));
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
    return Object.keys(value).flatMap(k => leafPaths(value[k], prefix ? `${prefix}.${k}` : k));
  }
  return [prefix];
}

const DOCTOR_LINES = [
  ['ok', 'gh (gh): gh version 2.0.0'],
  ['warn', 'coordinators: not set; fleet trusts agent-ready, cell:* and worker:* from any account'],
  ['fail', 'label cell:queued: run bootstrap-github-labels.sh'],
];
const PREFIX = { ok: 'ok   ', warn: 'WARN ', fail: 'FAIL ' };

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
let stubCalls = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stubDir = mkdtempSync(join(tmpdir(), 'fleet-ui-config-e2e-'));
  stubCalls = join(stubDir, 'calls.log');
  writeFileSync(stubCalls, '');
  const stub = join(stubDir, 'fleet-stub.js');
  writeFileSync(stub, [
    `require('fs').appendFileSync(${JSON.stringify(stubCalls)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    ...DOCTOR_LINES.map(([level, text]) => `process.stdout.write(${JSON.stringify(`${PREFIX[level]} ${text}\n`)});`),
    'process.exit(1);',
  ].join('\n'));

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
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

async function openConfig(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Config' }).click();
  await expect(page.getByRole('heading', { name: 'Config', level: 2 })).toBeVisible();
}

test('the fixture config has the keys this test expects, and no coordinators', () => {
  expect(Object.keys(fixtureConfig)).toEqual(['repo', 'epic', 'targets', 'workers', 'worktreesDir', 'stateDir']);
  expect(fixtureConfig.coordinators).toBeUndefined();
});

test('every key of the fixture config is shown, in a disabled field', async ({ page }) => {
  const errors = watchErrors(page);
  await openConfig(page);
  const form = page.getByRole('form', { name: 'Config' });
  await expect(form).toBeVisible();
  for (const path of leafPaths(fixtureConfig)) {
    const field = form.getByRole('textbox', { name: path, exact: true });
    await expect(field, path).toBeVisible();
    await expect(field, path).toBeDisabled();
  }
  await expect(form.getByRole('textbox', { name: 'repo', exact: true })).toHaveValue('acme/host');
  await expect(form.getByRole('textbox', { name: 'workers.jack.mode', exact: true })).toHaveValue('external');
  // A relative path is shown resolved, with the file's own value beside it.
  await expect(form.getByRole('textbox', { name: 'targets[0].localPath', exact: true })).toHaveValue(/\/fleet\/api$/);
  await expect(form.getByText('in the file: ./api')).toBeVisible();
  for (const title of ['Program', 'Coordinators', 'Targets', 'Workers', 'Models and sessions', 'Escalation', 'Review', 'Paths']) {
    await expect(form.getByRole('region', { name: title })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('a config without coordinators shows the warning', async ({ page }) => {
  const errors = watchErrors(page);
  await openConfig(page);
  const section = page.getByRole('region', { name: 'Coordinators' });
  await expect(section.getByRole('alert')).toContainText('coordinators is not set: fleet trusts agent-ready, cell:* and worker:* from any account');
  expect(errors).toEqual([]);
});

test('the JSON tab shows the file as written', async ({ page }) => {
  const errors = watchErrors(page);
  await openConfig(page);
  await page.getByRole('tab', { name: 'JSON' }).click();
  expect(JSON.parse(await page.getByLabel('File JSON').textContent())).toEqual(fixtureConfig);
  expect(JSON.parse(await page.getByLabel('Loaded JSON').textContent()).coordinators).toEqual([]);
  expect(errors).toEqual([]);
});

test('the doctor panel shows each line of the doctor run with its level', async ({ page }) => {
  const errors = watchErrors(page);
  await openConfig(page);
  const panel = page.getByRole('region', { name: 'Doctor' });
  await expect(panel.getByText('doctor failed (exit 1)')).toBeVisible();
  const items = panel.getByRole('listitem');
  await expect(items).toHaveCount(DOCTOR_LINES.length);
  for (const [i, [level, text]] of DOCTOR_LINES.entries()) {
    await expect(items.nth(i)).toHaveText(`${level}${text}`);
  }
  // The stub ran as doctor --config <the fixture config>. How often is the
  // route test's to prove (ui-config-route.test.sh), not a timing here.
  const calls = readFileSync(stubCalls, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  expect(calls.length).toBeGreaterThanOrEqual(1);
  for (const c of calls) {
    expect(c.slice(0, 2)).toEqual(['doctor', '--config']);
    expect(c[2]).toMatch(/\/fleet\/fleet\.config\.json$/);
  }
  expect(errors).toEqual([]);
});
