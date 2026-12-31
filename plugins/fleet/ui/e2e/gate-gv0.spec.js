/* global document, window, getComputedStyle */
// GV0: the gate of program G, Phase 0 (a Board you can read at a glance). Each
// package proved its own unit; this file proves the seams between them, in one
// browser session on two fleets, light and dark.
//
// The fixture is tests/fixtures/ui-g/setup.sh: the ui fixture fleet ("fleet",
// acme/host #1, 30 packages added to its Backlog) and a second fleet ("ops",
// acme/ops #7, color purple) whose O1.1 is in Blocked on a launch-trust alarm,
// because its target's clone is not trusted in the temp CLAUDE_CONFIG_FILE.
// This file starts its own fleet-ui on both configs, with that fixture's env,
// as e2e/fleet-of-fleets.spec.js starts one with a peer. The trust test
// accepts trust from the Board and runs a real `fleet cycle --apply` on ops,
// with the gh and claude stubs, so it runs last but for the server checks.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { test, expect } from '@playwright/test';
import { PALETTE } from '../src/palette.js';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(uiDir, '..');
const setupScript = join(fleetDir, 'tests', 'fixtures', 'ui-g', 'setup.sh');
const REAL = join(homedir(), '.claude.json');

const FLEET = 'fleet';
const OPS = 'ops';
const LABEL = { [FLEET]: `${FLEET} (acme/host #1)`, [OPS]: `${OPS} (acme/ops #7)` };

// One file's runs share the server and the fixture, and the trust test changes
// both: the tests run in order, and a failure stops the rest.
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
let serverEnv = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), 'fleet-ui-gv0-'));
  fx = join(work, 'fx');
  const setup = spawnSync('bash', [setupScript, fx, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui-g/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
  const envOut = spawnSync('bash', [setupScript, '--env', fx], { encoding: 'utf8' });
  if (envOut.status !== 0) throw new Error(`fixtures/ui-g/setup.sh --env exited ${envOut.status}: ${envOut.stderr || envOut.error}`);
  const fixtureEnv = Object.fromEntries(envOut.stdout.trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  if (!existsSync(join(outDir, 'index.html'))) throw new Error(`the UI build wrote no ${join(outDir, 'index.html')}`);

  serverEnv = { ...process.env, ...fixtureEnv, FLEET_UI_DIST: outDir };
  delete serverEnv.GH_TOKEN;
  delete serverEnv.GITHUB_TOKEN;
  delete serverEnv.CLAUDE_CONFIG_DIR;
  delete serverEnv.CLAUDECODE;
  const port = await freePort();
  server = spawn(process.execPath, [
    join(fleetDir, 'bin', 'fleet-ui.js'),
    '--config', join(fx, 'fleet', 'fleet.config.json'),
    '--config', join(fx, 'ops', 'ops.config.json'),
    '--port', String(port),
  ], { env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function stopServer() {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
}

test.afterAll(async () => {
  await stopServer();
  if (work) rmSync(work, { recursive: true, force: true });
});

// A GET of the API with the session token, as the page sends it.
async function api(path) {
  const { origin, hash } = new URL(url);
  const token = new URLSearchParams(hash.slice(1)).get('token');
  const res = await fetch(`${origin}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status, `GET ${path}`).toBe(200);
  return res.json();
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

const fleetPicker = page => page.getByRole('combobox', { name: 'Fleet', exact: true });
const fleetOption = (page, value) => page.getByRole('listbox', { name: 'Fleet' }).locator(`[role="option"][data-value="${value}"]`);
async function pickFleet(page, value) {
  await fleetPicker(page).click();
  await fleetOption(page, value).click();
  await expect(page.getByRole('listbox', { name: 'Fleet' })).toBeHidden();
}
async function openBoard(page, fleet) {
  await page.goto(`${url}&view=board`);
  await pickFleet(page, fleet);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
}

const css = (locator, property) => locator.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
const dotIn = locator => locator.locator('[data-fleet-dot]');
const band = page => page.locator('[data-fleet-band]');
const column = (page, name) => page.getByRole('region', { name, exact: true });
// In All fleets, the cards of one fleet: those whose fleet chip names it.
const fleetChip = (page, id) => page.locator('.MuiChip-root').filter({ hasText: new RegExp(`^fleet ${id}$`) });
const cardsOf = (scope, page, id) => scope.getByRole('article').filter({ has: fleetChip(page, id) });

// "#rrggbb" -> "rgb(r, g, b)", as the browser computes a color.
function rgbOf(hex) {
  const n = parseInt(hex.replace(/^#/, ''), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
function parseRgb(text) {
  const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(text);
  if (!m) throw new Error(`not a computed color: ${text}`);
  return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
}
// WCAG 2 contrast ratio of two opaque colors.
function contrast(x, y) {
  const lum = ({ r, g, b }) => {
    const c = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  const [hi, lo] = [lum(x), lum(y)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
// The background a card is seen on: its own, or the first opaque one above it.
const cardBackground = card => card.evaluate(el => {
  for (let e = el; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor;
    if (bg && bg !== 'transparent' && !/^rgba\(.*, 0\)$/.test(bg)) return bg;
  }
  return getComputedStyle(document.documentElement).backgroundColor;
});

// The Blocked column of All fleets, before the trust test: each fleet's
// blocked (cell:blocked), fault and launch-trust packages, with the decision
// kind each waits on (Board.jsx blockedDecision).
const BLOCKED = [
  { fleet: FLEET, id: 'P1.5', kind: 'trust', decision: /^\.\/api is not a trusted workspace/ },
  // P1.8's unlaunchable alarm is an item of the fleet's unblock list, so the
  // card settles on `ask` once that read has answered (`alarm` only until then).
  { fleet: FLEET, id: 'P1.8', kind: 'ask', decision: /^SCOPE\.json block is not valid JSON$/ },
  { fleet: FLEET, id: 'P1.9', kind: 'issue', decision: /^SCOPE\.json: / },
  { fleet: FLEET, id: 'P1.12', kind: 'none', decision: /^blocked: no recorded reason$/ },
  { fleet: OPS, id: 'O1.1', kind: 'trust', decision: /\/ops\/tools is not a trusted workspace/ },
  { fleet: OPS, id: 'O1.2', kind: 'none', decision: /^blocked: no recorded reason$/ },
  { fleet: OPS, id: 'O1.3', kind: 'issue', decision: /^unknown label cell:paused$/ },
];

test('Seam, columns and data: in All fleets, Blocked holds both fleets\' blocked, fault and launch-trust packages, each with its decision and last activity', async ({ page }) => {
  const errors = watchErrors(page);
  await openBoard(page, '*');
  const blocked = column(page, 'Blocked');
  await expect(blocked.getByRole('heading', { level: 3 })).toHaveText(`Blocked (${BLOCKED.length})`);
  await expect(blocked.getByRole('article')).toHaveCount(BLOCKED.length);
  for (const b of BLOCKED) {
    const card = blocked.getByRole('article', { name: b.id, exact: true });
    await expect(card, `${b.id} is in Blocked`).toHaveCount(1);
    await expect(card.locator('.MuiChip-root').filter({ hasText: new RegExp(`^fleet ${b.fleet}$`) })).toHaveCount(1);
    const decision = card.locator('[data-line="decision"]');
    await expect(decision).toHaveAttribute('data-kind', b.kind);
    const text = (await decision.locator('[data-decision]').innerText()).trim();
    expect(text.length, `${b.id}'s decision text`).toBeGreaterThan(0);
    if (b.decision) expect(text).toMatch(b.decision);
    // Its last activity: a line with a time in it.
    const activity = card.locator('[data-line="activity"]');
    await expect(activity, `${b.id}'s last activity`).toBeVisible();
    await expect(activity.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d\d-\d\dT/);
  }
  // The launch-trust card's link is the Trust page of its own fleet.
  await expect(blocked.getByRole('link', { name: 'Fix O1.1: accept workspace trust' })).toHaveAttribute('href', /view=trust/);
  await expect(blocked.getByRole('link', { name: 'Fix O1.1: accept workspace trust' })).toHaveAttribute('href', /fleet=ops/);
  expect(errors).toEqual([]);
});

test('Seam, color: each card\'s stripe matches its fleet\'s dot; one fleet picked shows its band, in the color GET /api/fleets gives', async ({ page }) => {
  const errors = watchErrors(page);
  const { fleets } = await api('/api/fleets');
  const color = Object.fromEntries(fleets.map(f => [f.id, f.color]));
  expect(Object.keys(color).sort()).toEqual([FLEET, OPS]);
  expect(color[OPS]).toBe('purple');
  expect(color[FLEET]).not.toBe(color[OPS]);

  await page.goto(`${url}&view=board`);
  await expect(page.getByRole('checkbox', { name: 'Dark mode' })).not.toBeChecked();
  await fleetPicker(page).click();
  const dot = {
    [FLEET]: await css(dotIn(fleetOption(page, FLEET)), 'background-color'),
    [OPS]: await css(dotIn(fleetOption(page, OPS)), 'background-color'),
  };
  for (const id of [FLEET, OPS]) expect(dot[id], `${id}'s dot is its color`).toBe(rgbOf(PALETTE[color[id]].light));
  await fleetOption(page, '*').click();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  await expect(band(page)).toHaveCount(0);
  for (const id of [FLEET, OPS]) {
    const cards = cardsOf(page, page, id);
    await expect(cards.first()).toBeVisible();
    const n = await cards.count();
    expect(n).toBeGreaterThan(1);
    for (let i = 0; i < n; i += 1) expect(await css(cards.nth(i), 'border-left-color'), `${id} card ${i}`).toBe(dot[id]);
  }

  for (const id of [FLEET, OPS]) {
    await pickFleet(page, id);
    await expect(fleetPicker(page)).toHaveText(LABEL[id]);
    await expect(band(page)).toBeVisible();
    expect(await css(band(page), 'background-color')).toBe(rgbOf(PALETTE[color[id]].light));
    expect(await css(band(page), 'background-color')).toBe(dot[id]);
    const card = page.getByRole('article').first();
    await expect(card).toBeVisible();
    expect(await css(card, 'border-left-color')).toBe(dot[id]);
  }
  expect(errors).toEqual([]);
});

test('Seam, layout: 30 cards in one column at 1280×720 scroll under a header that stays; compact after a reload; the Merged tile opens Merged', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBoard(page, FLEET);
  const backlog = column(page, 'Backlog');
  const header = backlog.getByRole('heading', { level: 3 });
  await expect(header).toHaveText('Backlog (30)');
  await expect(backlog.getByRole('article')).toHaveCount(30);

  // The column fits the window, and its cards scroll inside it.
  const box = await backlog.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(720);
  const scroller = backlog.locator('[data-column-scroll]');
  const dims = await scroller.evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight, overflow: getComputedStyle(el).overflowY }));
  expect(dims.overflow).toBe('auto');
  expect(dims.scroll).toBeGreaterThan(dims.client);
  const headerBefore = await header.boundingBox();
  const lastCard = backlog.getByRole('article').last();
  await expect(lastCard).not.toBeInViewport();
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(lastCard).toBeInViewport();
  expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  // The page did not scroll: the column did, and its header is where it was.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await header.boundingBox()).toEqual(headerBefore);
  await expect(header).toBeInViewport();

  // Compact cards: the switch writes cards=compact; a reload keeps it.
  const blocked = column(page, 'Blocked');
  await expect(blocked.locator('[data-line="decision"]').first()).toBeVisible();
  await page.getByRole('checkbox', { name: 'Compact cards' }).check();
  await expect.poll(() => new URLSearchParams(new URL(page.url()).hash.slice(1)).get('cards')).toBe('compact');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Compact cards' })).toBeChecked();
  await expect(blocked.getByRole('article').first()).toBeVisible();
  await expect(page.locator('[data-line="decision"]')).toHaveCount(0);
  await expect(page.locator('[data-line="run"]')).toHaveCount(0);
  await expect(page.locator('[data-line="waits"]')).toHaveCount(0);
  await expect(backlog.getByRole('article')).toHaveCount(30);

  // The Merged tile opens the Merged section, scrolled into view.
  const merged = page.getByRole('region', { name: 'Merged', exact: true });
  await expect(merged.getByRole('button', { name: /^Show Merged \(\d+\)$/ })).toBeVisible();
  await page.getByRole('button', { name: /^Show \d+ merged$/ }).click();
  await expect(merged.getByRole('button', { name: /^Hide Merged \(\d+\)$/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(merged.getByRole('article', { name: 'P1.1', exact: true })).toBeInViewport();
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('merged')).toBe('1');
  expect(errors).toEqual([]);
});

test('Light and dark: every fleet color meets 3:1 against the card background', async ({ browser }) => {
  const { fleets } = await api('/api/fleets');
  for (const mode of ['light', 'dark']) {
    const context = await browser.newContext({ colorScheme: mode });
    const page = await context.newPage();
    const errors = watchErrors(page);
    await openBoard(page, '*');
    const darkMode = page.getByRole('checkbox', { name: 'Dark mode' });
    if (mode === 'dark') await expect(darkMode).toBeChecked();
    else await expect(darkMode).not.toBeChecked();
    for (const f of fleets) {
      const cards = cardsOf(page, page, f.id);
      await expect(cards.first()).toBeVisible();
      const n = await cards.count();
      for (let i = 0; i < n; i += 1) {
        const stripe = await css(cards.nth(i), 'border-left-color');
        expect(stripe, `${mode}: ${f.id} card ${i} is its palette color`).toBe(rgbOf(PALETTE[f.color][mode]));
        const bg = parseRgb(await cardBackground(cards.nth(i)));
        expect(bg.a).toBe(1);
        const ratio = contrast(parseRgb(stripe), bg);
        expect(ratio, `${mode}: ${f.id} (${f.color}) ${stripe} on ${JSON.stringify(bg)}`).toBeGreaterThanOrEqual(3);
      }
    }
    expect(errors, `${mode}: console errors`).toEqual([]);
    await context.close();
  }
});

test('Seam, trust: from the launch-trust card\'s link, accept trust; the temp file has the flag; after a cycle the alarm is gone and the card leaves Blocked', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const trustFile = join(fx, 'claude.json');
  expect(JSON.parse(readFileSync(trustFile, 'utf8'))).toEqual({});
  const before = await api(`/api/fleets/${OPS}/alarms`);
  expect(before.open.map(a => `${a.code}#${a.issue}`)).toEqual(['launch-trust#71']);

  await openBoard(page, '*');
  await column(page, 'Blocked').getByRole('link', { name: 'Fix O1.1: accept workspace trust' }).click();
  await expect(page.getByRole('heading', { name: 'Trust', level: 2 })).toBeVisible();
  const params = new URLSearchParams(new URL(page.url()).hash.slice(1));
  expect(params.get('view')).toBe('trust');
  expect(params.get('fleet')).toBe(OPS);

  const trust = await api(`/api/fleets/${OPS}/trust`);
  expect(resolve(trust.file)).toBe(resolve(trustFile));
  const tools = trust.targets.find(t => t.repo === 'acme/tools');
  expect(tools.trusted).toBe(false);
  const row = page.locator('tr[data-repo="acme/tools"]');
  await expect(row).toHaveAttribute('data-trusted', 'false');
  await row.getByRole('button', { name: 'Accept trust for acme/tools' }).click();
  const dialog = page.getByRole('dialog', { name: 'Accept trust for acme/tools?' });
  await expect(dialog).toContainText(trustFile);
  await dialog.getByRole('button', { name: 'Accept trust' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveAttribute('data-trusted', 'true');
  expect(JSON.parse(readFileSync(trustFile, 'utf8'))).toEqual({ projects: { [tools.key]: { hasTrustDialogAccepted: true } } });

  // A cycle on ops: the real `fleet cycle --apply`, from the app bar.
  await expect(fleetPicker(page)).toHaveText(LABEL[OPS]);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(column(page, 'Blocked').getByRole('article', { name: 'O1.1', exact: true })).toHaveCount(1);
  const bar = page.getByRole('banner');
  await bar.getByRole('button', { name: 'Run cycle' }).click();
  const run = page.getByRole('dialog', { name: 'Run cycle' });
  await expect(run).toContainText(`fleet cycle --apply on fleet ${OPS}?`);
  await run.getByRole('button', { name: 'Run cycle' }).click();
  const result = run.getByRole('region', { name: 'Result' });
  await expect(result.getByText('Outcome: MOVEMENT')).toBeVisible({ timeout: 90_000 });
  await expect(result.getByText('Exit code 0')).toBeVisible();
  await run.getByRole('button', { name: 'Close' }).click();
  await expect(run).toBeHidden();

  const after = await api(`/api/fleets/${OPS}/alarms`);
  expect(after.open).toEqual([]);
  expect(after.resolved.map(a => `${a.code}#${a.issue}`)).toEqual(['launch-trust#71']);
  const blocked = column(page, 'Blocked');
  await expect(blocked.getByRole('article', { name: 'O1.1', exact: true })).toHaveCount(0);
  await expect(blocked.getByRole('article')).toHaveCount(2);
  const queued = column(page, 'Queued').getByRole('article', { name: 'O1.1', exact: true });
  await expect(queued).toHaveCount(1);
  await expect(queued.locator('[data-line="run"]')).toHaveText('worker c · attempt 1 · tier default');
  expect(errors).toEqual([]);
});

test('Negative: the server and its cycle read and write the temp trust file, never the real ~/.claude.json', async () => {
  const trustFile = join(fx, 'claude.json');
  expect(serverEnv.CLAUDE_CONFIG_FILE).toBe(trustFile);
  expect(resolve(trustFile)).not.toBe(resolve(REAL));
  expect(resolve(trustFile).startsWith(`${resolve(tmpdir())}/`)).toBe(true);
  // The environment the running server has, where the OS shows it.
  const environ = `/proc/${server.pid}/environ`;
  if (existsSync(environ)) {
    const env = readFileSync(environ, 'utf8').split('\0');
    expect(env).toContain(`CLAUDE_CONFIG_FILE=${trustFile}`);
  }
  for (const id of [FLEET, OPS]) expect(resolve((await api(`/api/fleets/${id}/trust`)).file)).toBe(resolve(trustFile));
  // The cycle launched the claude stub, never a real claude.
  expect(readFileSync(join(fx, 'claude-log', 'O1.1.1.env'), 'utf8')).toContain('FLEET_PACKAGE=O1.1');
});
