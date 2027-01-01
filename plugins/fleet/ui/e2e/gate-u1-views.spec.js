// UV1 gate: the six read-only views against one served fixture fleet, through
// the real fleet-ui server and its session token. Phase 2 does not dispatch
// until this passes.
//
// Unlike the per-view specs, this file does not go through e2e/server.js and
// does not derive its answers from the fixture at test time. It
//   1. sets up the ui fixture fleet (tests/fixtures/ui/setup.sh) in a temp dir,
//   2. builds the UI to a temp dir,
//   3. starts bin/fleet-ui.js on the fixture config with the fixture's stub gh,
//      and tests/fixtures/uv1/doctor-stub.js as the fleet command doctor runs,
//   4. opens the URL fleet-ui prints,
// and checks each view against the fixed answer in tests/fixtures/uv1/.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');
const uv1Dir = join(fleetDir, 'tests', 'fixtures', 'uv1');
const expected = JSON.parse(readFileSync(join(uv1Dir, 'expected.json'), 'utf8'));
const criticalPath = JSON.parse(readFileSync(join(uv1Dir, 'critical-path.json'), 'utf8')).chain;

const VIEWS = ['Board', 'Dependencies', 'Workers', 'Alarms', 'Cycles', 'Config'];

// One server for the whole file, so assertion 7's request log covers every view.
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
let outDir = null;
let server = null;
let url = null;
let token = null;
// Every request any page in this file made, for assertion 7. Recorded when the
// request is sent: a Request whose page has closed can no longer be queried.
// headers() is the page-provided set (it omits only cookie headers), so it
// carries the Authorization header the app's fetch sets.
const requests = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-uv1-'));
  const fixture = join(work, 'fx');
  outDir = join(work, 'dist');

  // Worker a's session is live for as long as this Playwright worker runs.
  const setup = spawnSync('bash', [join(fleetDir, 'tests', 'fixtures', 'ui', 'setup.sh'), fixture, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);

  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });

  const port = await freePort();
  server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fixture, 'fleet', 'fleet.config.json'), '--port', String(port)], {
    env: {
      ...process.env,
      GH_BIN: join(fixture, 'bin', 'gh'),
      GH_STUB_ROOT: join(fixture, 'gh-root'),
      FLEET_UI_DIST: outDir,
      FLEET_UI_FLEET_BIN: join(uv1Dir, 'doctor-stub.js'),
    },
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
  token = url.split('#token=')[1];
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
  if (work) rmSync(work, { recursive: true, force: true });
});

test.beforeEach(({ page }) => {
  page.on('request', req => requests.push({ method: req.method(), url: req.url(), auth: req.headers().authorization ?? null }));
});

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

async function open(page, view) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view }).click();
  await expect(page.getByRole('heading', { name: view, level: 2 })).toBeVisible();
}

test('1. Board: each fixture package in its column', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'Board');
  // G0.6: the cell:blocked packages (P1.8, P1.12), the fault (P1.9) and the
  // launch-trust one (P1.5) are in Blocked, in no other column. Merged is a
  // collapsed section; its toggle opens it.
  const BLOCKED = ['P1.5', 'P1.8', 'P1.9', 'P1.12'];
  const board = { Blocked: BLOCKED };
  for (const [column, ids] of Object.entries(expected.board)) board[column] = ids.filter(id => !BLOCKED.includes(id));
  await page.getByRole('region', { name: 'Merged', exact: true }).getByRole('button', { name: /^Show Merged \(\d+\)$/ }).click();
  for (const [column, ids] of Object.entries(board)) {
    const cards = page.getByRole('region', { name: column, exact: true }).getByRole('article');
    await expect(cards, column).toHaveCount(ids.length);
    for (const id of ids) await expect(page.getByRole('region', { name: column, exact: true }).getByRole('article', { name: id, exact: true }), `${id} in ${column}`).toBeVisible();
  }
  for (const id of expected.notOnBoard) await expect(page.getByRole('article', { name: id, exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('2. Dependencies: one SVG path per fixture edge, and the critical path', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'Dependencies');
  const graph = page.getByRole('group', { name: 'Dependency graph' });
  await expect(graph).toBeVisible();

  await expect(graph.locator('path[data-from]')).toHaveCount(expected.edges.length);
  for (const e of expected.edges) {
    await expect(graph.locator(`path[data-from="${e.from}"][data-to="${e.to}"]`), `${e.from} -> ${e.to}`).toHaveCount(1);
  }

  await expect(page.getByText(`Critical path: ${criticalPath.join(' → ')}`)).toBeVisible();
  const critical = await graph.locator('[data-node][data-critical="true"]').evaluateAll(ns => ns.map(n => n.getAttribute('data-node')));
  expect(critical.sort()).toEqual([...criticalPath].sort());
  await expect(graph.locator('path[data-critical="true"]')).toHaveCount(criticalPath.length - 1);
  for (let i = 1; i < criticalPath.length; i++) {
    await expect(graph.locator(`path[data-from="${criticalPath[i - 1]}"][data-to="${criticalPath[i]}"]`)).toHaveAttribute('data-critical', 'true');
  }
  expect(errors).toEqual([]);
});

test('3. Workers: each fixture worker with its package, and the log tail of worker a', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'Workers');
  await expect(page.getByRole('article', { name: /^worker / })).toHaveCount(expected.workers.length);
  for (const w of expected.workers) {
    await expect(page.getByRole('article', { name: `worker ${w.id}`, exact: true }), `worker ${w.id}`).toContainText(w.package);
  }

  const { worker, lines } = expected.logTail;
  await page.getByRole('article', { name: `worker ${worker}`, exact: true }).getByRole('button', { name: 'Show log and worktree' }).click();
  const tail = page.getByRole('region', { name: `worker ${worker} detail` }).getByTestId('log-tail');
  await expect(tail).toBeVisible();
  await expect.poll(() => tail.evaluate(el => el.textContent)).toBe(lines.join('\n'));
  expect(errors).toEqual([]);
});

test('4. Alarms: the open alarms, and the resolved ones under Resolved', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'Alarms');
  const codes = () => page.getByRole('table', { name: 'Alarms' }).locator('tbody tr').evaluateAll(rs => rs.map(r => r.getAttribute('data-code')).sort());

  await expect(page.getByRole('tab', { name: `Open (${expected.alarms.open.length})` })).toBeVisible();
  await expect.poll(codes).toEqual(expected.alarms.open);

  await page.getByRole('tab', { name: `Resolved (${expected.alarms.resolved.length})` }).click();
  await expect.poll(codes).toEqual(expected.alarms.resolved);
  expect(errors).toEqual([]);
});

test('5. Cycles: the five charts, one point per record, oldest first', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Cycles' }).click();
  const chart = page.getByRole('region', { name: 'Counts per cycle' });
  await expect(chart.getByRole('figure')).toHaveCount(5);
  const points = chart.getByRole('figure', { name: 'Queued' }).getByTestId('point');
  await expect(points).toHaveCount(expected.cycles.length);
  for (const [i, id] of [...expected.cycles].reverse().entries()) await expect(points.nth(i).locator('title')).toContainText(`${id}:`);
  await expect(page.getByRole('list', { name: 'Cycle records' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('6. Config: the epic, WIP cap and workers; the doctor panel with the stubbed lines', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'Config');
  const form = page.getByRole('form', { name: 'Config' });
  for (const [path, value] of Object.entries(expected.config.fields)) {
    await expect(form.getByRole('textbox', { name: path, exact: true }), path).toHaveValue(value);
  }
  await expect(form.getByRole('textbox', { name: 'wipCap', exact: true })).toHaveAccessibleDescription('not in the file');

  const panel = page.getByRole('region', { name: 'Doctor' });
  await expect(panel.getByText(expected.doctor.verdict)).toBeVisible();
  const items = panel.getByRole('listitem');
  await expect(items).toHaveCount(expected.doctor.lines.length);
  for (const [i, [level, text]] of expected.doctor.lines.entries()) await expect(items.nth(i)).toHaveText(`${level}${text}`);
  expect(errors).toEqual([]);
});

test('7. no request went without the Authorization header, save the page load itself', async ({ page, request }) => {
  // One more walk through every view in a single page, on top of tests 1-6.
  const errors = watchErrors(page);
  for (const view of VIEWS) await open(page, view);
  await page.waitForLoadState('networkidle');

  // The browser loads the document and its bundle before the page's script can
  // read the token, so those cannot carry it: they must be GETs of / or of a
  // file in the build. Everything else must carry the session token.
  const built = new Set(readdirSync(outDir, { recursive: true }).map(f => `/${String(f).split('\\').join('/')}`));
  const origin = new URL(url).origin;
  const api = requests.filter(r => new URL(r.url).pathname.startsWith('/api/'));
  expect(api.length, 'API calls seen').toBeGreaterThanOrEqual(VIEWS.length);
  const bad = [];
  for (const { method, url: reqUrl, auth } of requests) {
    const u = new URL(reqUrl);
    if (u.origin !== origin) { bad.push(`${method} ${reqUrl}: another origin`); continue; }
    if (auth === `Bearer ${token}`) continue;
    const isPageLoad = method === 'GET' && !u.pathname.startsWith('/api/') && (u.pathname === '/' || built.has(u.pathname));
    if (!isPageLoad) bad.push(`${method} ${u.pathname}: authorization ${JSON.stringify(auth)}`);
  }
  expect(bad).toEqual([]);

  // And the server holds the API to it: no token, no answer.
  const res = await request.get(`${origin}/api/fleets`);
  expect(res.status()).toBe(401);
  expect(errors).toEqual([]);
});
