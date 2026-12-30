// G0.7: accept workspace trust from the UI, against the fixture fleet
// (plugins/fleet/tests/fixtures/ui/) through the real fleet-ui server.
//
// The fixture's newest cycle record holds a launch-trust alarm. From its Fix
// link in the Alarms view, the Trust page accepts trust for target acme/api,
// and the flag is in the file the server's CLAUDE_CONFIG_FILE names: a temp
// file e2e/server.js makes and removes, never the real ~/.claude.json.
//
// Like alarms.spec.js, this file starts its own e2e/server.js on a free
// loopback port: the accept writes a file, and no other spec shares it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const REAL = join(homedir(), '.claude.json');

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
// The trust file the server answered, kept for the check after it stops.
let trustFile = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const port = await freePort();
  // The operator's own CLAUDE_CONFIG_FILE, if any, is not passed on: the
  // server must choose its temp file with nothing naming one.
  const env = { ...process.env, FLEET_UI_E2E_PORT: String(port) };
  delete env.CLAUDE_CONFIG_FILE;
  server = spawn(process.execPath, [join(uiDir, 'e2e', 'server.js')], { cwd: uiDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function stopServer() {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
}
test.afterAll(stopServer);

// GET /api/fleets/<id>/trust with the session token, as the page reads it.
async function readTrust(fleetId) {
  const { origin, hash } = new URL(url);
  const token = new URLSearchParams(hash.slice(1)).get('token');
  const res = await fetch(`${origin}/api/fleets/${encodeURIComponent(fleetId)}/trust`, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return res.json();
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

test('from the Alarms view\'s Fix link, accept trust: the temp CLAUDE_CONFIG_FILE has the flag', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  const nav = page.getByRole('navigation', { name: 'Views' });
  // Trust is not in the nav: the Fix link is the way in.
  await expect(nav.getByRole('button')).toHaveCount(7);
  await expect(nav.getByRole('button', { name: /trust/i })).toHaveCount(0);
  await nav.getByRole('button', { name: 'Alarms' }).click();
  await expect(page.getByRole('heading', { name: 'Alarms', level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'launch-trust #15' }).click();
  await page.getByRole('region', { name: 'Alarm detail' }).getByRole('link', { name: 'Fix: accept workspace trust' }).click();
  await expect(page.getByRole('heading', { name: 'Trust', level: 2 })).toBeVisible();
  const params = new URLSearchParams(new URL(page.url()).hash.slice(1));
  expect(params.get('view')).toBe('trust');
  const fleetId = params.get('fleet');
  expect(fleetId).toBeTruthy();

  // What the server reads: a temp file, not the real ~/.claude.json.
  const before = await readTrust(fleetId);
  trustFile = before.file;
  expect(resolve(trustFile)).not.toBe(resolve(REAL));
  expect(resolve(trustFile).startsWith(`${resolve(tmpdir())}/`)).toBe(true);
  const api = before.targets.find(t => t.repo === 'acme/api');
  expect(api.trusted).toBe(false);
  expect(api.error).toBeNull();
  expect(JSON.parse(readFileSync(trustFile, 'utf8'))).toEqual({});

  const row = page.locator('tr[data-repo="acme/api"]');
  await expect(row).toHaveAttribute('data-trusted', 'false');
  await expect(row).toContainText(api.key);
  await expect(row).toContainText('Not trusted');

  await row.getByRole('button', { name: 'Accept trust for acme/api' }).click();
  const dialog = page.getByRole('dialog', { name: 'Accept trust for acme/api?' });
  await expect(dialog).toContainText(api.key);
  await expect(dialog).toContainText(trustFile);
  await expect(dialog).toContainText(`projects[${JSON.stringify(api.key)}].hasTrustDialogAccepted`);
  await expect(dialog).toContainText('permissions.allow');

  // Cancel writes nothing.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(JSON.parse(readFileSync(trustFile, 'utf8'))).toEqual({});

  await row.getByRole('button', { name: 'Accept trust for acme/api' }).click();
  await dialog.getByRole('button', { name: 'Accept trust' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveAttribute('data-trusted', 'true');
  await expect(row.getByRole('button')).toHaveCount(0);
  // The other target is as it was.
  await expect(page.locator('tr[data-repo="acme/web"]')).toHaveAttribute('data-trusted', 'false');

  // The flag is in the temp file, under the key the dialog named, and nowhere else.
  expect(JSON.parse(readFileSync(trustFile, 'utf8'))).toEqual({ projects: { [api.key]: { hasTrustDialogAccepted: true } } });
  // acceptTrust's backup of the file as it was, beside it: also not in the home directory.
  const backups = readdirSync(dirname(trustFile)).filter(n => n.startsWith(`${basename(trustFile)}.bak-`));
  expect(backups).toHaveLength(1);
  expect((await readTrust(fleetId)).targets.find(t => t.repo === 'acme/api').trusted).toBe(true);

  // A refresh opens the same page, with the target trusted.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Trust', level: 2 })).toBeVisible();
  await expect(page.locator('tr[data-repo="acme/api"]')).toHaveAttribute('data-trusted', 'true');
  expect(errors).toEqual([]);
});

test('the server removes its temp trust file when it stops', async () => {
  expect(trustFile, 'the accept test ran first and read the file\'s path').toBeTruthy();
  expect(existsSync(trustFile)).toBe(true);
  await stopServer();
  expect(existsSync(trustFile)).toBe(false);
  expect(existsSync(dirname(trustFile))).toBe(false);
});
