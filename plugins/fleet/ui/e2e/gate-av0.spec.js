// AV0: the gate of program A, Phase 0 (one view that says what needs the
// operator, what runs and what changed). Each package proved its own unit; this
// file proves the seams between them, in one browser session on five fleets, so
// a page that says "nothing needs you" while something does is caught here.
//
// The fixture is tests/fixtures/av0/setup.sh (see its header): alpha, latched,
// with a parked ask and a live session; bravo, with a green [READY] PR, a red
// one with no session, a held package whose dependency is merged, another whose
// is not, and a BLOCKER.md fleet cannot read; calm, with nothing open; broken,
// whose tracker read fails; and drop-lab, a drop fleet with one alarm. The gh is
// the stub of tests/stubs/gh.js behind fixtures/ui/gh, one directory per repo.
//
// What is asserted is items, their order and their links, never the absence of
// a button on a local fleet: Phase 1 adds buttons there. A drop fleet's item has
// no button, and that is asserted.
//
// This file starts its own fleet-ui, which runs the real bin/fleet.js: the
// answer below is the real `fleet unblock apply`. It runs last but for the
// checks that read what it wrote, because it changes the fixture.
/* global window */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');
const setupScript = join(fleetDir, 'tests', 'fixtures', 'av0', 'setup.sh');

const DROP = 'drop-lab';
const FLEETS = ['alpha', 'bravo', 'calm', 'broken', DROP];

// One file's runs share the server and the fixture, and the answer changes both:
// the tests run in order, and a failure stops the rest.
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

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-av0-'));
  fx = join(work, 'fx');
  const setup = spawnSync('bash', [setupScript, fx, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/av0/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
  const envOut = spawnSync('bash', [setupScript, '--env', fx], { encoding: 'utf8' });
  if (envOut.status !== 0) throw new Error(`fixtures/av0/setup.sh --env exited ${envOut.status}: ${envOut.stderr || envOut.error}`);
  const fixtureEnv = Object.fromEntries(envOut.stdout.trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);

  // No user default (a notifier, a terminal) reaches the apply, and no trust
  // is read from or written to the real ~/.claude.json.
  writeFileSync(join(work, 'user.json'), '{}\n');
  writeFileSync(join(work, 'claude.json'), '{}\n');
  const env = {
    ...process.env,
    ...fixtureEnv,
    FLEET_USER_CONFIG: join(work, 'user.json'),
    CLAUDE_CONFIG_FILE: join(work, 'claude.json'),
    FLEET_UI_DIST: outDir,
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.FLEET_CONFIG;
  delete env.FLEET_UI_FLEET_BIN;
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CLAUDECODE;
  const args = [join(fleetDir, 'bin', 'fleet-ui.js')];
  for (const f of FLEETS.filter(id => id !== DROP)) args.push('--config', join(fx, f, `${f}.config.json`));
  args.push('--drop', `${join(fx, 'drop')}#lab`, '--port', String(await freePort()));
  server = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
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

const token = () => new URLSearchParams(new URL(url).hash.slice(1)).get('token');
const origin = () => new URL(url).origin;

// A GET of the API with the session token, as the page sends it.
async function api(path) {
  const res = await fetch(`${origin()}${path}`, { headers: { Authorization: `Bearer ${token()}` } });
  expect(res.status, `GET ${path}`).toBe(200);
  return res.json();
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // A fleet whose tracker read fails answers 502 on purpose: the browser logs
  // that load, and the page shows the error. Any other console error is a defect.
  page.on('console', m => { if (m.type() === 'error' && !/status of 502/.test(m.text())) errors.push(m.text()); });
  return errors;
}

const params = page => Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.slice(1)));
const needs = page => page.getByRole('region', { name: /^Needs you/ });
const items = page => needs(page).locator('li[data-kind]');
const itemOf = (page, key) => needs(page).locator(`li[data-key="${key}"]`);
const statusOf = (page, id) => page.getByRole('region', { name: `status of fleet ${id}`, exact: true });
const linesOf = (page, id) => statusOf(page, id).locator('li').allInnerTexts();
const fleetPicker = page => page.getByRole('combobox', { name: 'Fleet', exact: true });

async function openNow(page) {
  await page.goto(`${url}&view=now`);
  await expect(page.getByRole('heading', { name: 'Now', level: 2 })).toBeVisible();
  await expect(fleetPicker(page)).toHaveText('All fleets');
  await expect(needs(page).getByRole('heading', { level: 3 })).toHaveText(/^Needs you \(\d+\)$/);
}

// The seven items of the fixture, in the order of the page: latched, then the
// decisions (oldest first, those with no time last, in the order of the fleets),
// then the unread BLOCKER.md, the red PR, the green one.
const ITEMS = [
  { key: 'alpha/latched', fleet: 'alpha', kind: 'latched' },
  { key: 'alpha/ask:N3.4-a', fleet: 'alpha', kind: 'decide' },
  { key: 'bravo/held:14', fleet: 'bravo', kind: 'decide' },
  { key: `${DROP}/alarm:stale-pr#12`, fleet: DROP, kind: 'decide' },
  { key: 'bravo/blocker-unread:16', fleet: 'bravo', kind: 'blocker-unread' },
  { key: 'bravo/ci-red:13', fleet: 'bravo', kind: 'ci-red' },
  { key: 'bravo/merge:12', fleet: 'bravo', kind: 'merge' },
];

test('Needs you: the five states of #559 and the drop fleet\'s alarm are seven items, in order, and the count is the items', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  await expect(needs(page).getByRole('heading', { name: `Needs you (${ITEMS.length})` })).toBeVisible();
  await expect(items(page)).toHaveCount(ITEMS.length);
  expect(await items(page).evaluateAll(all => all.map(li => ({ key: li.getAttribute('data-key'), fleet: li.getAttribute('data-fleet'), kind: li.getAttribute('data-kind') })))).toEqual(ITEMS);
  await expect(page).toHaveTitle(`(${ITEMS.length}) Nodots Agent Fleet`);
  expect(params(page)).toEqual({ view: 'now' });

  // The five rows of #559.
  const latched = itemOf(page, 'alpha/latched');
  await expect(latched).toContainText('Fleet latched');
  await expect(latched.getByRole('button', { name: 'Open the unblock wizard' })).toHaveCount(1);

  const held = itemOf(page, 'bravo/held:14');
  await expect(held.getByText('B1.3 is open without agent-ready.')).toBeVisible();
  await expect(held.getByRole('link', { name: 'issue 14' })).toHaveAttribute('href', 'https://github.com/acme/bravo/issues/14');
  // B1.4 waits for B1.2, which is not merged: it needs nobody yet, so it is no item.
  await expect(itemOf(page, 'bravo/held:15')).toHaveCount(0);
  await expect(needs(page).getByText('B1.4')).toHaveCount(0);

  const green = itemOf(page, 'bravo/merge:12');
  await expect(green.getByRole('link', { name: 'PR #110' })).toHaveAttribute('href', 'https://example.invalid/acme/b-api/pull/110');
  await expect(green).toContainText('B1.1');
  const red = itemOf(page, 'bravo/ci-red:13');
  await expect(red.getByRole('link', { name: 'PR #120' })).toHaveAttribute('href', 'https://example.invalid/acme/b-api/pull/120');
  await expect(red.getByText('1 check failed, and no worker session is live')).toBeVisible();
  await expect(red).toContainText('B1.2');

  const unread = itemOf(page, 'bravo/blocker-unread:16');
  await expect(unread).toContainText('B1.5');
  await expect(unread.getByText(/^BLOCKER\.md is not in a form fleet recognizes: /)).toBeVisible();
  await expect(unread.getByLabel('BLOCKER.md of B1.5')).toContainText('I could not finish this package.');

  // The parked ask: its question, and its options with the recommended one first.
  const ask = itemOf(page, 'alpha/ask:N3.4-a');
  await expect(ask.getByText('How does N3.4 proceed?')).toBeVisible();
  await expect(ask.getByRole('link', { name: 'issue 4' })).toHaveAttribute('href', 'https://github.com/acme/alpha/issues/4');
  const options = ask.getByRole('group', { name: 'Options of N3.4-a' }).getByRole('button');
  await expect(options).toHaveCount(4);
  await expect(options.first()).toHaveText(/\(recommended\)$/);

  // The same state, by the API the page reads.
  const inbox = await api('/api/inbox');
  expect(inbox.fleets.filter(f => f.error === null).map(f => f.id).sort()).toEqual(['alpha', 'bravo', 'calm', DROP]);
  expect(inbox.fleets.find(f => f.id === 'broken').error).toBeTruthy();
  expect(errors).toEqual([]);
});

test('Status: each fleet names its headline, what it is stuck on and what waits for what, and its last line is the count of Needs you', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  for (const id of FLEETS) await expect(statusOf(page, id)).toBeVisible();

  const count = async id => items(page).evaluateAll((all, f) => all.filter(li => li.getAttribute('data-fleet') === f).length, id);
  const last = async id => { const lines = await linesOf(page, id); return lines[lines.length - 1]; };
  const head = id => statusOf(page, id).locator('h3');

  // alpha: stopped by the latch; the ask it is stuck on, and the worker's answer
  // to it recommended; the live worker.
  await expect(head('alpha')).toContainText('Stopped: 3 consecutive cycles without movement');
  const alpha = await linesOf(page, 'alpha');
  expect(alpha).toContainEqual('0 of 2 merged; left: N3.4, A2.1');
  expect(alpha.some(l => /^N3\.4 is stuck: How does N3\.4 proceed\?/.test(l))).toBe(true);
  expect(alpha.some(l => /^The worker recommends for N3\.4: /.test(l))).toBe(true);
  expect(alpha.some(l => /^A2\.1 runs, attempt 1, \d+ min$/.test(l))).toBe(true);
  expect(await count('alpha')).toBe(2);
  expect(await last('alpha')).toBe('2 for you');

  // bravo: stuck on three decisions; B1.4 waits for B1.2.
  await expect(head('bravo')).toContainText('Stuck on 3 decisions');
  const bravo = await linesOf(page, 'bravo');
  expect(bravo.some(l => /^1 of 6 merged; left: B1\.1, B1\.2, B1\.3, B1\.4, B1\.5$/.test(l))).toBe(true);
  expect(bravo).toContainEqual('B1.3 is stuck: B1.3 is open without agent-ready.');
  expect(bravo).toContainEqual('Fleet recommends for B1.3: Add agent-ready now');
  expect(bravo).toContainEqual('B1.2 is stuck: 1 check failed, and no worker session is live');
  expect(bravo.some(l => /^B1\.5 is stuck: BLOCKER\.md is not in a form fleet recognizes: /.test(l))).toBe(true);
  expect(bravo).toContainEqual('B1.4 waits for B1.2');
  expect(await count('bravo')).toBe(4);
  expect(await last('bravo')).toBe('4 for you');

  // calm: nothing for the operator, and it says so.
  await expect(head('calm')).toContainText(/Idle: /);
  expect(await count('calm')).toBe(0);
  expect(await last('calm')).toBe('Nothing for you to do');

  // broken: it cannot be read, and it does not say nothing is for the operator.
  await expect(head('broken')).toContainText('Cannot be read:');
  expect(await count('broken')).toBe(0);
  expect(await last('broken')).toBe('Not known whether anything is for you');

  // the drop fleet: stuck on its alarm, read from its snapshot.
  const drop = await linesOf(page, DROP);
  expect(drop).toContainEqual('D1.2 is stuck: PR acme/svc#7 has had no push for 3 days');
  expect(await count(DROP)).toBe(1);
  expect(await last(DROP)).toBe('1 for you');

  // "<n> for you" takes the operator to that fleet's first item.
  await statusOf(page, 'bravo').getByRole('button', { name: '4 for you' }).click();
  await expect(itemOf(page, 'bravo/held:14')).toBeFocused();
  expect(errors).toEqual([]);
});

test('Negative: the drop fleet\'s item has no button, and a POST to its apply route is a 403 that changes nothing', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  const alarm = itemOf(page, `${DROP}/alarm:stale-pr#12`);
  await expect(alarm).toContainText('PR acme/svc#7 has had no push for 3 days');
  await expect(alarm).toContainText('D1.2');
  await expect(alarm.getByRole('button')).toHaveCount(0);
  await expect(alarm.getByText(/^Decided on lab-box, the machine this fleet runs on\.$/)).toBeVisible();

  const headers = { Authorization: `Bearer ${token()}`, Origin: origin(), 'Content-Type': 'application/json' };
  const body = { item: 'alarm:stale-pr#12', option: 'ack', note: 'AV0 gate' };
  for (const action of ['apply', 'preview']) {
    const r = await page.request.fetch(`${origin()}/api/fleets/${DROP}/unblock/${action}`, { method: 'POST', headers, data: body });
    expect(r.status(), `POST ${action}`).toBe(403);
    expect((await r.json()).error, `POST ${action}`).toContain('read-only');
  }
  // Still there, and still one item.
  await page.reload();
  await expect(needs(page).getByRole('heading', { name: `Needs you (${ITEMS.length})` })).toBeVisible();
  await expect(itemOf(page, `${DROP}/alarm:stale-pr#12`)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('Negative: a fleet whose tracker read fails shows its error, and the other fleets show their items', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  const alert = needs(page).getByRole('alert').filter({ hasText: /^broken: not read: / });
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText('no stub directory for acme/broken');
  // The count says the items there are, not "nothing"; the seven are all shown.
  await expect(needs(page).getByRole('heading', { name: `Needs you (${ITEMS.length})` })).toBeVisible();
  await expect(items(page)).toHaveCount(ITEMS.length);
  await expect(page.getByText('Nothing needs you', { exact: true })).toHaveCount(0);
  // Picked alone, the broken fleet is not "nothing needs you" either.
  await fleetPicker(page).click();
  await page.getByRole('listbox', { name: 'Fleet' }).locator('[role="option"][data-value="broken"]').click();
  await expect(needs(page).getByRole('heading', { level: 3 })).toHaveText('Needs you');
  await expect(needs(page).getByRole('alert')).toContainText('broken: not read: ');
  await expect(page.getByText('Nothing needs you', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Negative: a fleet with nothing open says Nothing needs you, with a count of none', async ({ page }) => {
  const errors = watchErrors(page);
  await openNow(page);
  await fleetPicker(page).click();
  await page.getByRole('listbox', { name: 'Fleet' }).locator('[role="option"][data-value="calm"]').click();
  await expect(fleetPicker(page)).toContainText('calm');
  await expect(needs(page).getByRole('heading', { name: 'Needs you (0)' })).toBeVisible();
  await expect(needs(page).getByText('Nothing needs you', { exact: true })).toBeVisible();
  await expect(items(page)).toHaveCount(0);
  await expect(page).toHaveTitle('Nodots Agent Fleet');
  expect(await linesOf(page, 'calm')).toContain('Nothing for you to do');
  expect(errors).toEqual([]);
});

test('Answer on Now: the choice, previewed and applied, is on the epic, in the journal and in Since you last looked, and the item leaves with no reload', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await openNow(page);
  await expect(items(page)).toHaveCount(ITEMS.length);
  // A reload would lose this.
  await page.evaluate(() => { window.av0Mark = 'kept'; });
  const since = page.getByRole('region', { name: 'Since you last looked' });
  await expect(since.locator('li[data-kind="answered"]')).toHaveCount(0);

  await itemOf(page, 'alpha/ask:N3.4-a').getByRole('button', { name: /^\(c\) relaunch on a branch/ }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  await expect(wizard.getByRole('tab', { name: 'N3.4-a' })).toHaveAttribute('aria-selected', 'true');
  const step = page.getByRole('tabpanel', { name: 'N3.4-a' });
  await expect(step.getByRole('radio', { name: /^\(c\) relaunch on a branch/ })).toBeChecked();
  await step.getByRole('textbox', { name: /^Note/ }).fill('stack it on both branches');
  await wizard.getByRole('button', { name: 'Preview' }).click();
  await expect(step.getByRole('list', { name: 'Plan' }).getByRole('listitem')).toHaveText([/^record: comment on acme\/alpha#1: N3\.4-a decided/, /^unpark: /, /^rework: /]);
  await wizard.getByRole('button', { name: 'Apply' }).click();
  await expect(step.getByText('Applied: record, unpark, rework.')).toBeVisible({ timeout: 30_000 });
  await wizard.getByRole('button', { name: 'Close' }).click();
  await expect(wizard).toBeHidden();

  // The item leaves; the rest stay; the page was not reloaded.
  const left = ITEMS.filter(i => i.key !== 'alpha/ask:N3.4-a');
  await expect(needs(page).getByRole('heading', { name: `Needs you (${left.length})` })).toBeVisible();
  expect(await items(page).evaluateAll(all => all.map(li => li.getAttribute('data-key')))).toEqual(left.map(i => i.key));
  await expect(page).toHaveTitle(`(${left.length}) Nodots Agent Fleet`);
  expect(await page.evaluate(() => window.av0Mark)).toBe('kept');
  await expect.poll(() => linesOf(page, 'alpha').then(l => l[l.length - 1])).toBe('1 for you');

  // On the epic, by the stub: the decision, and the REWORK on the PR.
  const comments = JSON.parse(readFileSync(join(fx, 'gh-root', 'acme__alpha', 'comments.json'), 'utf8'));
  expect(comments['acme/alpha#1']).toHaveLength(1);
  expect(comments['acme/alpha#1'][0].body).toMatch(/^N3\.4-a decided \(coordinator coordinator, /);
  const pulls = JSON.parse(readFileSync(join(fx, 'gh-root', 'acme__a-api', 'comments.json'), 'utf8'));
  expect(pulls['acme/a-api#40']).toHaveLength(1);

  // In the journal of the fleet.
  const journal = await api('/api/fleets/alpha/journal?issue=4');
  const answered = journal.events.filter(e => e.type === 'answered');
  expect(answered).toHaveLength(1);
  expect(answered[0]).toMatchObject({ key: 'ask:N3.4-a', issue: 4, package: 'N3.4' });

  // In Since you last looked: the page reads the activity again after the wizard.
  const line = since.locator('li[data-kind="answered"]');
  await expect(line).toHaveCount(1);
  await expect(line).toContainText('alpha');
  await expect(line).toContainText('N3.4');
  await expect(line.getByRole('link', { name: 'issue 4' })).toHaveAttribute('href', 'https://github.com/acme/alpha/issues/4');
  await expect(since.getByTestId('since-summary')).toContainText('1 answered');
  const activity = await api('/api/activity');
  expect(activity.events.filter(e => e.kind === 'answered').map(e => `${e.fleet}/${e.ref}`)).toEqual(['alpha/ask:N3.4-a']);
  expect(errors).toEqual([]);
});
