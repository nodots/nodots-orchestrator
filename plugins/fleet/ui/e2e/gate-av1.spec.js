// AV1: the gate of program A, Phase 1 (the fix is a button). Each package proved
// its own route and its own button; this file proves that the operator clears
// every kind of item from the Now page with no terminal, in one browser session
// on one fleet, and that the write routes refuse what they must (the refusals,
// one by one, are tests/gate-av1.test.sh).
//
// The fixture is tests/fixtures/av1/setup.sh (see its header): the fleet av1
// starts with one item of each kind, latched, decide (N3.4 parked on an ask),
// ci-red (V1.2, a head with 60 workflow runs), merge (V1.1) and stalled (V2.1),
// and nothing else that needs the operator. The gh is the stub of
// tests/stubs/gh.js behind fixtures/ui/gh, which logs every write; the claude is
// tests/stubs/claude.sh, and every worker a cycle launches stays alive.
//
// The spec clears them in the order a person would: the latch (resume), the
// ask (answer), the green PR (Merge), the red PR (Rerun failed checks, then Send
// back) and, last, the stalled package by Run cycle, which is also the cycle that
// takes the sent-back and the answered packages back to their workers. It ends at
// `Nothing needs you`. No step runs a command outside the page: the only reads of
// files outside the page are the stub's logs and the fleet's state, as evidence.
//
// This file starts its own fleet-ui, which runs the real bin/fleet.js. The tests
// share one fixture and run in order; a failure stops the rest.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { build } from 'vite';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');
const setupScript = join(fleetDir, 'tests', 'fixtures', 'av1', 'setup.sh');

test.describe.configure({ mode: 'serial' });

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

let work = null;
let fx = null;
let server = null;
let url = null;

const HOST = () => join(fx, 'gh-root', 'acme__av1');
const TARGET = () => join(fx, 'gh-root', 'acme__v-api');
const CONFIG = () => join(fx, 'av1', 'av1.config.json');
const STATE = () => join(fx, 'av1', 'state', 'state.json');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const writes = repo => (existsSync(join(repo, 'writes.log')) ? readFileSync(join(repo, 'writes.log'), 'utf8').split('\n').filter(Boolean) : []);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-av1-'));
  fx = join(work, 'fx');
  const setup = spawnSync('bash', [setupScript, fx], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/av1/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
  const envOut = spawnSync('bash', [setupScript, '--env', fx], { encoding: 'utf8' });
  if (envOut.status !== 0) throw new Error(`fixtures/av1/setup.sh --env exited ${envOut.status}: ${envOut.stderr || envOut.error}`);
  const fixtureEnv = Object.fromEntries(envOut.stdout.trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);

  // No user default (a notifier, a terminal) reaches a cycle.
  writeFileSync(join(work, 'user.json'), '{}\n');
  const env = {
    ...process.env,
    ...fixtureEnv,
    FLEET_USER_CONFIG: join(work, 'user.json'),
    FLEET_UI_DIST: outDir,
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.FLEET_CONFIG;
  delete env.FLEET_UI_FLEET_BIN;
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CLAUDECODE;
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', CONFIG(), '--port', String(await freePort())], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', c => { stderr += c; });
  url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fleet-ui printed no URL in 30 s; stderr:\n${stderr}`)), 30_000);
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
  // The workers the cycle launched sleep on their own: end each one's group.
  if (fx && existsSync(STATE())) {
    for (const s of Object.values(json(STATE()).sessions || {})) {
      if (!s.pid) continue;
      try { process.kill(-s.pid, 'SIGTERM'); } catch { /* already gone */ }
      try { process.kill(s.pid, 'SIGTERM'); } catch { /* already gone */ }
    }
  }
  if (work) rmSync(work, { recursive: true, force: true });
});

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

const needs = page => page.getByRole('region', { name: /^Needs you/ });
const items = page => needs(page).locator('li[data-kind]');
const itemOf = (page, key) => needs(page).locator(`li[data-key="${key}"]`);
const keys = page => items(page).evaluateAll(all => all.map(li => li.getAttribute('data-key')));
const count = (page, n) => expect(needs(page).getByRole('heading', { level: 3, name: `Needs you (${n})` })).toBeVisible();

// The five items of the fixture, in the order of the page: the latch, the
// decision, then the red PR, the green one and the stalled package.
const ITEMS = [
  { key: 'av1/latched', kind: 'latched' },
  { key: 'av1/ask:N3.4-a', kind: 'decide' },
  { key: 'av1/ci-red:13', kind: 'ci-red' },
  { key: 'av1/merge:12', kind: 'merge' },
  { key: 'av1/stalled:7', kind: 'stalled' },
];
const H11 = '1'.repeat(40);

async function openNow(page) {
  await page.goto(`${url}&view=now`);
  await expect(page.getByRole('heading', { name: 'Now', level: 2 })).toBeVisible();
}

// The dialog of an action: confirm it, wait for its result and close it, which
// makes the page read again.
async function runDialog(page, button, { fill, result = /Exit code 0/ } = {}) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  if (fill) await dialog.getByRole('textbox', { name: fill.label }).fill(fill.text);
  await dialog.getByRole('button', { name: button, exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Result' })).toContainText(result, { timeout: 120_000 });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
}

test('Start: one item of each kind, each with the buttons that clear it', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  await count(page, 5);
  expect(await items(page).evaluateAll(all => all.map(li => ({ key: li.getAttribute('data-key'), kind: li.getAttribute('data-kind') })))).toEqual(ITEMS);
  await expect(page).toHaveTitle('(5) Nodots Agent Fleet');
  await expect(page.getByText('Nothing needs you', { exact: true })).toHaveCount(0);

  await expect(itemOf(page, 'av1/latched').getByRole('button')).toHaveText(['Open the unblock wizard']);
  const ask = itemOf(page, 'av1/ask:N3.4-a');
  await expect(ask.getByRole('group', { name: 'Options of N3.4-a' }).getByRole('button')).toHaveCount(4);
  await expect(itemOf(page, 'av1/ci-red:13').getByRole('group', { name: 'Actions of V1.2' }).getByRole('button')).toHaveText(['Send back to worker', 'Rerun failed checks']);
  await expect(itemOf(page, 'av1/merge:12').getByRole('group', { name: 'Actions of V1.1' }).getByRole('button')).toHaveText(['Merge']);
  await expect(itemOf(page, 'av1/merge:12').getByRole('link', { name: 'Open PR' })).toHaveAttribute('href', 'https://example.invalid/acme/v-api/pull/110');
  await expect(itemOf(page, 'av1/stalled:7').getByRole('group', { name: 'Actions of V2.1' }).getByRole('button')).toHaveText(['Run cycle', 'Open worker']);
  expect(errors).toEqual([]);
});

test('Latched: the wizard resumes the fleet, with a reason, and the item leaves', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await openNow(page);
  await count(page, 5);
  expect(json(STATE()).latched).not.toBeNull();
  await itemOf(page, 'av1/latched').getByRole('button', { name: 'Open the unblock wizard' }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  await wizard.getByRole('tab', { name: 'latched', exact: true }).click();
  const latch = page.getByRole('tabpanel', { name: 'latched' });
  await expect(latch.getByRole('radio', { name: 'Resume (recommended)' })).toBeChecked();
  await latch.getByRole('textbox', { name: 'Note (required)' }).fill('AV1 gate: read the last reports');
  await wizard.getByRole('button', { name: 'Preview' }).click();
  await expect(latch.getByRole('list', { name: 'Plan' }).getByRole('listitem')).toHaveText([/^record: /, 'resume: fleet resume --reason "AV1 gate: read the last reports"']);
  await wizard.getByRole('button', { name: 'Apply' }).click();
  await wizard.getByRole('tab', { name: 'latched', exact: true }).click();
  await expect(latch.getByText('Applied: record, resume.')).toBeVisible({ timeout: 30_000 });
  await wizard.getByRole('button', { name: 'Close' }).click();
  await expect(wizard).toBeHidden();

  expect(json(STATE()).latched).toBeNull();
  expect(json(STATE()).resumes.at(-1).reason).toBe('AV1 gate: read the last reports');
  await count(page, 4);
  expect(await keys(page)).toEqual(ITEMS.filter(i => i.kind !== 'latched').map(i => i.key));
  expect(errors).toEqual([]);
});

test('Decide: the answer to the parked ask, previewed and applied, and the item leaves', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await openNow(page);
  await count(page, 4);
  await itemOf(page, 'av1/ask:N3.4-a').getByRole('button', { name: /^\(c\) relaunch on a branch/ }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  const step = page.getByRole('tabpanel', { name: 'N3.4-a' });
  await expect(step.getByRole('radio', { name: /^\(c\) relaunch on a branch/ })).toBeChecked();
  await step.getByRole('textbox', { name: /^Note/ }).fill('stack it on both branches');
  await wizard.getByRole('button', { name: 'Preview' }).click();
  await expect(step.getByRole('list', { name: 'Plan' }).getByRole('listitem')).toHaveText([/^record: comment on acme\/av1#1: N3\.4-a decided/, /^unpark: /, /^rework: /]);
  await wizard.getByRole('button', { name: 'Apply' }).click();
  await expect(step.getByText('Applied: record, unpark, rework.')).toBeVisible({ timeout: 30_000 });
  await wizard.getByRole('button', { name: 'Close' }).click();
  await expect(wizard).toBeHidden();

  await count(page, 3);
  expect(await keys(page)).toEqual(['av1/ci-red:13', 'av1/merge:12', 'av1/stalled:7']);
  // The epic holds each decision once: the latch's record (Resume) and this one.
  const epic = json(join(HOST(), 'comments.json'))['acme/av1#1'];
  expect(epic.filter(c => /^N3\.4-a decided \(coordinator coordinator, /.test(c.body))).toHaveLength(1);
  expect(epic.filter(c => /^latched decided /.test(c.body)).length).toBeLessThanOrEqual(1);
  expect(json(join(TARGET(), 'comments.json'))['acme/v-api#40']).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('Merge: the green PR is merged at the head seen, and the item leaves', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  await count(page, 3);
  const merge = itemOf(page, 'av1/merge:12');
  await merge.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Pull request')).toContainText('acme/v-api#110');
  await expect(dialog.getByLabel('Pull request')).toContainText(H11);
  await expect(dialog.getByLabel('Pull request')).toContainText('SUCCESS (3 pass, 0 fail, 0 pending)');
  expect(writes(TARGET()).filter(l => /^merge /.test(l))).toEqual([]);
  await runDialog(page, 'Merge');
  expect(writes(TARGET()).filter(l => /^merge /.test(l))).toEqual([`merge acme/v-api 110 --merge --match-head-commit ${H11}`]);
  expect(json(join(TARGET(), 'prs.json')).find(p => p.number === 110).state).toBe('MERGED');
  await count(page, 2);
  expect(await keys(page)).toEqual(['av1/ci-red:13', 'av1/stalled:7']);
  expect(errors).toEqual([]);
});

test('Red PR: Rerun failed checks reads all 60 runs of the head, then Send back posts the note and the marker', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await openNow(page);
  await count(page, 2);
  const red = itemOf(page, 'av1/ci-red:13');
  await expect(red.getByRole('link', { name: 'PR #120' })).toHaveAttribute('href', 'https://example.invalid/acme/v-api/pull/120');
  const head = json(join(TARGET(), 'prs.json')).find(p => p.number === 120).headRefOid;

  // A head with 60 runs: the list is over 4096 characters, and each failed run is rerun once.
  const failed = Array.from({ length: 60 }, (_, i) => ['success', 'failure', 'success', 'timed_out', 'success', 'cancelled', 'success', 'startup_failure', 'success'][i % 9]).filter(c => c !== 'success').length;
  await red.getByRole('button', { name: 'Rerun failed checks' }).click();
  await runDialog(page, 'Rerun failed checks');
  const reruns = writes(TARGET()).filter(l => /^rerun /.test(l));
  expect(reruns).toHaveLength(failed);
  expect(new Set(reruns).size).toBe(failed);
  expect(reruns).toContain('rerun acme/v-api 7059');
  // The checks have not run again in the stub: the item stays, and says what it is.
  await count(page, 2);
  await expect(red.getByText('1 check failed, and no worker session is live')).toBeVisible();

  // Send back: the note is required, and the comment is the note, a blank line and the marker.
  await red.getByRole('button', { name: 'Send back to worker' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Send back', exact: true })).toBeDisabled();
  await runDialog(page, 'Send back', { fill: { label: /^Note/, text: 'the second check fails on a null title; handle it' } });
  const comments = json(join(TARGET(), 'comments.json'))['acme/v-api#120'];
  expect(comments).toHaveLength(1);
  expect(comments[0].body).toBe(`the second check fails on a null title; handle it\n\nREWORK: coordinator @ ${head}\n`);
  // It waits for the next cycle, which is not run from here.
  await expect(red.getByText('sent back, waits for the next cycle')).toBeVisible();
  await expect(red.getByRole('button')).toHaveCount(0);
  await count(page, 2);
  expect(errors).toEqual([]);
});

test('Stalled: Run cycle takes the sent-back, the answered and the stalled packages back to workers, and nothing needs you', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const config0 = digest(CONFIG());
  await openNow(page);
  await count(page, 2);
  expect(await keys(page)).toEqual(['av1/ci-red:13', 'av1/stalled:7']);
  const stalled = itemOf(page, 'av1/stalled:7');
  await expect(stalled.getByText('no live worker session, and no activity for over 30 minutes')).toBeVisible();
  await stalled.getByRole('button', { name: 'Run cycle' }).click();
  await runDialog(page, 'Run cycle');

  // The page read again when the dialog closed: all three packages have a live worker.
  await count(page, 0);
  await expect(needs(page).getByText('Nothing needs you', { exact: true })).toBeVisible();
  await expect(items(page)).toHaveCount(0);
  await expect(page).toHaveTitle('Nodots Agent Fleet');
  const sessions = json(STATE()).sessions;
  // The stalled and the sent-back packages have a live worker; the answered one was unparked.
  for (const issue of [7, 13]) {
    expect(sessions[issue], `the session of #${issue}`).toMatchObject({ status: 'running' });
    expect(Number.isSafeInteger(sessions[issue].pid)).toBe(true);
  }
  expect(sessions[13].attempt).toBe(2);
  expect(sessions[4].status).not.toBe('parked');
  // The fleet said nothing vanished, and no route added an allow rule.
  expect(JSON.stringify(json(STATE()))).not.toMatch(/vanish/i);
  expect(json(STATE()).packageAllow || {}).toEqual({});
  expect(digest(CONFIG())).toBe(config0);
  expect(readFileSync(CONFIG(), 'utf8')).not.toContain('"allow"');

  // And it stays that way after a reload.
  await page.reload();
  await count(page, 0);
  await expect(needs(page).getByText('Nothing needs you', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
