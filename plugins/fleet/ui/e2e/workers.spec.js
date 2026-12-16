// The Workers view against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// Like board.spec.js, this file starts its own e2e/server.js on a free loopback
// port and reads the printed URL, which carries the session token.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(uiDir, '..', 'tests', 'fixtures', 'ui');

// What each worker shows, read from the fixture's own state.json and config.
const config = JSON.parse(readFileSync(join(fixtureDir, 'fleet', 'fleet.config.json'), 'utf8'));
const state = JSON.parse(readFileSync(join(fixtureDir, 'fleet', 'state', 'state.json'), 'utf8'));
const logLines = readFileSync(join(fixtureDir, 'fleet', 'state', 'logs', '12-1.log'), 'utf8').split('\n').filter(Boolean);
// Worker a's session transcript (B0.10): its events, and the Bash command it ran.
const transcript = readFileSync(join(fixtureDir, 'claude', 'projects', '-fixture-worktrees-api-p1-2', `${state.sessions[12].sessionId}.jsonl`), 'utf8')
  .split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
const transcriptEvents = transcript.flatMap(e => (Array.isArray(e.message && e.message.content) ? e.message.content : [])
  .filter(c => (e.type === 'assistant' && (c.type === 'text' || c.type === 'tool_use')) || (e.type === 'user' && c.type === 'tool_result')));
const bashCommand = transcriptEvents.find(c => c.type === 'tool_use' && c.name === 'Bash').input.command;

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

async function openWorkers(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  await expect(page.getByRole('heading', { name: 'Workers', level: 2 })).toBeVisible();
}

test('the fixture has the workers and sessions this test expects', () => {
  expect(Object.entries(config.workers).map(([id, w]) => `${id}:${w.mode}`)).toEqual(['a:local', 'b:local', 'jack:external']);
  expect(state.sessions[12]).toMatchObject({ worker: 'a', id: 'P1.2', status: 'running', attempt: 1 });
  expect(state.sessions[13]).toMatchObject({ worker: 'b', id: 'P1.3', status: 'closed', attempt: 2 });
  expect(logLines.length).toBeGreaterThan(1);
});

test('each fixture worker shows its package, state and attempt', async ({ page }) => {
  const errors = watchErrors(page);
  await openWorkers(page);
  const cards = page.getByRole('article', { name: /^worker / });
  await expect(cards).toHaveCount(3);

  const a = page.getByRole('article', { name: 'worker a', exact: true });
  await expect(a.getByText('running', { exact: true })).toBeVisible();
  await expect(a).toContainText('P1.2 #12 · P1.2 API layer');
  await expect(a).toContainText('attempt 1 · tier default');
  // Started 2026-11-27T21:00Z, so far past the fixture's 120 min timeout.
  await expect(a).toContainText(/elapsed \d+h \d{2}m of 120m \(over\)/);
  await expect(a).toContainText('dispatch 1 · default · 2026-11-27T21:00:00.000Z');

  const b = page.getByRole('article', { name: 'worker b', exact: true });
  await expect(b.getByText('assigned', { exact: true })).toBeVisible();
  await expect(b).toContainText('P1.3 #13 · P1.3 Web client');
  await expect(b).toContainText('attempt 2 · tier strongest');
  await expect(b).toContainText('session closed (pr) after 4h 30m');
  await expect(b).toContainText('dispatch 2 · strongest · no PR after a clean exit');
  // The fixture's session records carry no spend.
  await expect(page.getByText(/spent \$/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('an external worker shows its branch and PR and no session data', async ({ page }) => {
  const errors = watchErrors(page);
  await openWorkers(page);
  const jack = page.getByRole('article', { name: 'worker jack', exact: true });
  await expect(jack.getByText('assigned', { exact: true })).toBeVisible();
  await expect(jack.getByText('external', { exact: true })).toBeVisible();
  await expect(jack).toContainText('P1.6 #16 · P1.6 Partner sync');
  await expect(jack).toContainText('branch feat/p1-6');
  await expect(jack).toContainText('no PR');
  await expect(jack).toContainText("fleet cannot see an external worker's session");
  await expect(jack).not.toContainText('elapsed');
  await expect(jack).not.toContainText('attempt ');
  await expect(jack.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the log tail shows the fixture log\'s last lines, and the worktree its state', async ({ page }) => {
  const errors = watchErrors(page);
  await openWorkers(page);
  await page.getByRole('article', { name: 'worker a', exact: true }).getByRole('button', { name: 'Show log and worktree' }).click();
  const panel = page.getByRole('region', { name: 'worker a detail' });
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('log-tail')).toHaveText(logLines.join('\n'));
  // toHaveText normalizes whitespace; the line breaks are checked on the raw text.
  expect(await panel.getByTestId('log-tail').evaluate(el => el.textContent)).toBe(logLines.join('\n'));
  await expect(panel).toContainText(/worktrees\/api-p1-2 on feat\/p1-2/);
  await expect(panel).toContainText(/last commit [0-9a-f]{7} fixture: acme\/api/);
  await expect(panel).toContainText('worktree clean');

  // Worker b's session left no log and no worktree in the fixture.
  await page.getByRole('article', { name: 'worker b', exact: true }).getByRole('button', { name: 'Show log and worktree' }).click();
  const pb = page.getByRole('region', { name: 'worker b detail' });
  await expect(pb).toContainText(/no log file at .*logs\/13-2\.log/);
  await expect(pb).toContainText(/no worktree at .*worktrees\/web-p1-3/);
  expect(errors).toEqual([]);
});

test('the running worker\'s Activity section shows the fixture transcript\'s Bash command', async ({ page }) => {
  const errors = watchErrors(page);
  await openWorkers(page);
  await page.getByRole('article', { name: 'worker a', exact: true }).getByRole('button', { name: 'Show log and worktree' }).click();
  const panel = page.getByRole('region', { name: 'worker a detail' });
  await expect(panel.getByRole('heading', { name: 'Activity', level: 4 })).toBeVisible();
  const events = panel.getByTestId('activity-event');
  await expect(events).toHaveCount(transcriptEvents.length);
  await expect(events.filter({ hasText: 'tool_use' })).toContainText(`Bash: ${bashCommand}`);
  await expect(events.filter({ hasText: 'tool_result' })).toContainText('tool_result (error)');
  await expect(panel).toContainText('1 line of the transcript was not JSON');
  // The fixture session's pid is the e2e server's, so it is alive: its running commands are listed.
  await expect(panel).toContainText('Running commands');
  await expect(panel).not.toContainText('the session is not alive');
  expect(errors).toEqual([]);
});
