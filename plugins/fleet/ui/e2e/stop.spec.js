// The Stop action in the Workers view (U2.2), end to end: the real fleet-ui
// server on the fixture fleet of U0.3 (plugins/fleet/tests/fixtures/ui/), and
// the real `fleet stop` it runs.
//
// e2e/server.js makes itself worker a's live process, so a stop would kill the
// server. This file sets up its own copy of the fixture instead, with a
// detached `sleep` as worker a's process: it leads its own process group, as a
// launched worker does, so the stop signals nothing else. It builds the UI,
// starts bin/fleet-ui.js on that copy, and reads the printed URL.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');

let work = null;
let worker = null;
let server = null;
let url = null;
let fx = null;

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-stop-'));
  fx = join(work, 'fx');
  worker = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
  const setup = spawnSync('bash', [join(fleetDir, 'tests', 'fixtures', 'ui', 'setup.sh'), fx, String(worker.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fx, 'fleet', 'fleet.config.json'), '--port', '0'], {
    env: { ...process.env, GH_BIN: join(fx, 'bin', 'gh'), GH_STUB_ROOT: join(fx, 'gh-root'), FLEET_UI_DIST: outDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', c => { stderr += c; });
  url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fleet-ui printed no URL in 60 s; stderr:\n${stderr}`)), 60_000);
    createInterface({ input: server.stdout }).on('line', line => {
      if (/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/.test(line)) { clearTimeout(timer); resolve(line); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`fleet-ui exited ${code} before printing a URL; stderr:\n${stderr}`)); });
  });
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
  if (worker) { try { process.kill(-worker.pid, 'SIGKILL'); } catch { /* already gone */ } }
  if (work) rmSync(work, { recursive: true, force: true });
});

test('Stop from the Workers view stops the fixture worker and shows stopped', async ({ page }) => {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });

  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  const a = page.getByRole('article', { name: 'worker a', exact: true });
  await expect(a.getByText('running', { exact: true })).toBeVisible();
  expect(alive(worker.pid)).toBe(true);

  await a.getByRole('button', { name: 'Stop' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stop worker a' });
  await expect(dialog).toContainText(`P1.2 #12 (pid ${worker.pid})`);
  await expect(dialog.getByRole('button', { name: 'Stop' })).toBeDisabled();
  await dialog.getByLabel('Reason').fill('stopped from the e2e test');
  await dialog.getByRole('button', { name: 'Stop' }).click();

  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(a.getByText('stopped', { exact: true })).toBeVisible();
  await expect(a).toContainText(/fleet stop: P1\.2 \(#12, pid \d+\) stopped with SIGTERM; agent-ready removed/);
  await expect(a).toContainText(/stopped by the coordinator at .*: stopped from the e2e test/);
  await expect(a.getByRole('button', { name: 'Stop' })).toHaveCount(0);

  // The worker is gone, the session records the stop, and the issue is held and commented.
  await expect.poll(() => alive(worker.pid)).toBe(false);
  const state = JSON.parse(readFileSync(join(fx, 'fleet', 'state', 'state.json'), 'utf8'));
  expect(state.sessions[12].stopRequested).toMatchObject({ reason: 'stopped from the e2e test' });
  const comments = JSON.parse(readFileSync(join(fx, 'gh-root', 'acme__host', 'comments.json'), 'utf8'));
  expect(comments['acme/host#12'].map(c => c.body)).toContain('Stopped by the coordinator: stopped from the e2e test');
  const labels = JSON.parse(readFileSync(join(fx, 'gh-root', 'acme__host', 'labels.json'), 'utf8'));
  expect(labels['12']).not.toContain('agent-ready');
  expect(errors).toEqual([]);
});
