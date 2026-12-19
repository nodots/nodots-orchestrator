// UW: the unblock wizard in the browser, against the real fleet-ui server on
// the unblock fixture fleet (tests/fixtures/ui-unblock/setup.sh): one parked
// ask (the real N3.4 BLOCKER.md, PR #40 open), one escalation-cap and one held
// package. The gh is tests/stubs/gh.js, the git remote a bare repo.
//
// This file starts its own fleet-ui. $FLEET_UI_FLEET_BIN is a recorder: it
// appends each argv to a log, then runs the real bin/fleet.js with it, except
// `cycle --apply`, which it answers with a report and does not run (a real
// cycle would launch a worker). So preview and apply are the real
// `fleet unblock apply`, and the spec checks both the recorded commands and
// what they wrote.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');
const BRANCH = 'feat/n3-4-queues-admin-names';

const RECORDER = `const fs = require('fs');
const { spawnSync } = require('child_process');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.REC_CALLS, JSON.stringify(argv) + '\\n');
if (argv[0] === 'cycle' && argv.includes('--apply')) {
  process.stdout.write(JSON.stringify({ cycleId: '20261218T090000Z-e2e', dryRun: false, outcome: 'movement', alarms: [] }) + '\\n');
  process.exit(0);
}
const r = spawnSync(process.execPath, [process.env.REC_FLEET, ...argv], { stdio: 'inherit' });
process.exit(r.status === null ? 70 : r.status);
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

let work = null;
let fx = null;
let server = null;
let url = null;
let callsFile = null;

// The recorded runs, each its argv without the trailing --config <file>.
function calls() {
  if (!existsSync(callsFile)) return [];
  return readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map(l => {
    const argv = JSON.parse(l);
    expect(argv.slice(-2)).toEqual(['--config', join(fx, 'fleet.config.json')]);
    return argv.slice(0, -2);
  });
}
const comments = key => (JSON.parse(readFileSync(join(fx, 'gh', 'comments.json'), 'utf8'))[key] || []).map(c => c.body);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-unblock-'));
  fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(fleetDir, 'tests', 'fixtures', 'ui-unblock', 'setup.sh'), fx], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui-unblock/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });

  const recorder = join(work, 'fleet-rec.cjs');
  writeFileSync(recorder, RECORDER);
  callsFile = join(work, 'calls.jsonl');
  const env = {
    ...process.env,
    GH_BIN: join(fx, 'bin', 'gh'),
    GH_STUB_DIR: join(fx, 'gh'),
    GH_STUB_REMOTE: join(fx, 'remote.git'),
    FLEET_STUB_LOGIN: 'coordinator',
    FLEET_UI_DIST: outDir,
    FLEET_UI_FLEET_BIN: recorder,
    REC_FLEET: join(fleetDir, 'bin', 'fleet.js'),
    REC_CALLS: callsFile,
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.FLEET_CONFIG;
  const port = await freePort();
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fx, 'fleet.config.json'), '--port', String(port)], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  if (work) rmSync(work, { recursive: true, force: true });
});

// One step: the choice, the note, Preview (the plan shown), Apply (the result shown).
async function decide(page, stepName, { option, note, plan }) {
  const step = page.getByRole('tabpanel', { name: stepName });
  if (option) await step.getByRole('radio', { name: option }).check();
  if (note) await step.getByRole('textbox', { name: /^Note/ }).fill(note);
  await step.getByRole('button', { name: 'Preview' }).click();
  const planList = step.getByRole('list', { name: 'Plan' });
  await expect(planList).toBeVisible();
  await expect(planList.getByRole('listitem')).toHaveText(plan);
  await step.getByRole('button', { name: 'Apply' }).click();
  await expect(step.getByText(/^Applied: /)).toBeVisible({ timeout: 30_000 });
  return step;
}

test('walk the parked ask, the escalation-cap and the held package; preview, apply, then Run cycle', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const before = execFileSync('git', ['--git-dir', join(fx, 'remote.git'), 'rev-parse', BRANCH], { encoding: 'utf8' }).trim();

  await page.goto(url);
  const bar = page.getByRole('banner');
  await bar.getByRole('button', { name: 'Unblock (3 blocked)' }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  await expect(wizard.getByRole('tab')).toHaveCount(4);
  for (const [i, name] of ['N3.4-a', 'P2.2 escalation-cap', 'P2.3 held', 'Run cycle'].entries()) await expect(wizard.getByRole('tab').nth(i)).toHaveAccessibleName(name);
  // Opening the wizard ran no fleet command: the list is a read.
  expect(calls()).toEqual([]);

  // 1. The parked ask: the recommendation (b, split) preselected.
  const ask = page.getByRole('tabpanel', { name: 'N3.4-a' });
  await expect(ask.getByText('How does N3.4 proceed?')).toBeVisible();
  await expect(ask.getByRole('radio', { name: /^\(b\) split N3\.4 now .* \(recommended\)$/ })).toBeChecked();
  await expect(ask.getByText('Decide by: the next N3.4 dispatch')).toBeVisible();
  const step1 = await decide(page, 'N3.4-a', {
    note: 'six of eight locations need neither dependency',
    plan: [/^record: comment on acme\/host#1: N3\.4-a decided \(coordinator coordinator, /, /^unpark: git rm .*BLOCKER\.md, commit it alone, plain push$/, /^rework: comment on acme\/api#40: REWORK: coordinator @ <the pushed head sha>$/],
  });
  const after = execFileSync('git', ['--git-dir', join(fx, 'remote.git'), 'rev-parse', BRANCH], { encoding: 'utf8' }).trim();
  expect(after).not.toBe(before);
  await expect(step1.getByText(`unpark: commit ${after}`)).toBeVisible();
  await expect(step1.getByRole('link', { name: 'https://example.invalid/40#c' })).toBeVisible();
  expect(comments('acme/api#40')).toEqual([`REWORK: coordinator @ ${after}`]);

  // 2. The escalation-cap: raise maxEscalations.
  await wizard.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('tabpanel', { name: 'P2.2 escalation-cap' }).getByRole('radio', { name: /\(recommended\)$/ })).toHaveAccessibleName('Re-cut it as a new package (by hand, in the issue) (recommended)');
  await decide(page, 'P2.2 escalation-cap', {
    option: 'Raise maxEscalations from 2 to 3',
    note: 'the runner was flaky, not the package',
    plan: [/^record: comment on acme\/host#1: P2\.2 escalation-cap decided/, 'config: set maxEscalations from 2 to 3 in the fleet config (backup kept)'],
  });
  expect(JSON.parse(readFileSync(join(fx, 'fleet.config.json'), 'utf8')).maxEscalations).toBe(3);

  // 3. The held package: add agent-ready.
  await wizard.getByRole('button', { name: 'Next' }).click();
  const held = page.getByRole('tabpanel', { name: 'P2.3 held' });
  await expect(held.getByText('Depends on: N3.4 (#4) merging first.')).toBeVisible();
  await expect(held.getByRole('radio', { name: 'Keep held (recommended)' })).toBeChecked();
  await decide(page, 'P2.3 held', {
    option: 'Add agent-ready now',
    note: 'N3.4 is decided; P2.3 may start',
    plan: [/^record: comment on acme\/host#1: P2\.3 hold decided/, 'label: add agent-ready to acme/host#6'],
  });
  expect(readFileSync(join(fx, 'gh', 'writes.log'), 'utf8')).toContain('edit 6 +agent-ready');

  // 4. Run cycle.
  await wizard.getByRole('button', { name: 'Next' }).click();
  const last = page.getByRole('tabpanel', { name: 'Run cycle' });
  await expect(last.getByText('3 of 3 items applied.')).toBeVisible();
  await last.getByRole('button', { name: 'Run cycle' }).click();
  const confirm = page.getByRole('dialog', { name: 'Run cycle' });
  await confirm.getByRole('button', { name: 'Run cycle' }).click();
  await expect(confirm.getByRole('button', { name: 'Close' })).toBeVisible({ timeout: 30_000 });

  const note = n => ['--note', n];
  expect(calls()).toEqual([
    ['unblock', 'apply', '--item', 'ask:N3.4-a', '--option', 'b', ...note('six of eight locations need neither dependency')],
    ['unblock', 'apply', '--item', 'ask:N3.4-a', '--option', 'b', ...note('six of eight locations need neither dependency'), '--apply'],
    ['unblock', 'apply', '--item', 'alarm:escalation-cap#5', '--option', 'raise', ...note('the runner was flaky, not the package')],
    ['unblock', 'apply', '--item', 'alarm:escalation-cap#5', '--option', 'raise', ...note('the runner was flaky, not the package'), '--apply'],
    ['unblock', 'apply', '--item', 'held:6', '--option', 'ready', ...note('N3.4 is decided; P2.3 may start')],
    ['unblock', 'apply', '--item', 'held:6', '--option', 'ready', ...note('N3.4 is decided; P2.3 may start'), '--apply'],
    ['cycle', '--apply', '--json'],
  ]);
  expect(comments('acme/host#1')).toHaveLength(3);
  expect(errors).toEqual([]);
});
