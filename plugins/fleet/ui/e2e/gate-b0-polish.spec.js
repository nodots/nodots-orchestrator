// BV0 gate: every program B change holds in one browser session, against the
// fixture fleet of U0.3 (plugins/fleet/tests/fixtures/ui/) through the real
// fleet-ui server, in light and dark mode. Each B0 package proved its own unit;
// this file proves the seams between them:
//   - the Backlog column (B0.1) and compact cards (B0.3) under the nav rail
//     (B0.7), after a reload from the URL (B0.8);
//   - the five Cycles charts in the full-width grid (B0.2, B0.4), reached by
//     the rail, with outcome and record in the URL (B0.9);
//   - Back keeping the rail (B0.8), the token never in the hash (B0.8);
//   - the running worker's Activity (B0.10) under the rail;
//   - the branded title (B0.5) and the header buttons' contrast (B0.6).
//
// Like the B0 per-package specs, this file starts its own e2e/server.js on a
// free loopback port and reads the URL, session token in its fragment, from
// its output: that server gives worker a its session transcript.
/* global window */ // read inside page.evaluate, in the browser
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(uiDir, '..', 'tests', 'fixtures', 'ui');

// The fixture's cycle records, newest first; the second with outcome alarm.
const cyclesDir = join(fixtureDir, 'fleet', 'state', 'cycles');
const fixtureCycles = readdirSync(cyclesDir)
  .filter(n => n.endsWith('.json'))
  .map(n => JSON.parse(readFileSync(join(cyclesDir, n), 'utf8')))
  .sort((a, b) => b.cycleId.localeCompare(a.cycleId));
const alarmCycles = fixtureCycles.filter(c => c.outcome === 'alarm');
const SECOND_ALARM = alarmCycles[1].cycleId;

// Worker a's session transcript (B0.10), and the Bash command it ran.
const state = JSON.parse(readFileSync(join(fixtureDir, 'fleet', 'state', 'state.json'), 'utf8'));
const transcript = readFileSync(join(fixtureDir, 'claude', 'projects', '-fixture-worktrees-api-p1-2', `${state.sessions[12].sessionId}.jsonl`), 'utf8')
  .split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
const bashCommand = transcript
  .flatMap(e => (e.type === 'assistant' && Array.isArray(e.message && e.message.content) ? e.message.content : []))
  .find(c => c.type === 'tool_use' && c.name === 'Bash').input.command;

const SERIES = ['Merged', 'Awaiting review', 'Active', 'Blocked', 'Queued'];
const BUTTONS = ['Dry run', 'Run cycle', 'Close fleet'];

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

test.use({ viewport: { width: 1920, height: 1080 } });

// Page errors, console errors, and every API response's path and status.
function watch(page) {
  const errors = [];
  const api = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', r => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith('/api/')) api.push([path, r.status()]);
  });
  return { errors, api };
}

const hashParams = page => page.evaluate(() => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1))));
const rawHash = page => page.evaluate(() => window.location.hash);
const nav = page => page.getByRole('navigation', { name: 'Views' });
const queued = page => page.getByRole('region', { name: 'Queued', exact: true });

// Every state the spec visits: no package falls outside the Board's columns.
async function noOrphans(page) {
  await expect(page.getByRole('region', { name: 'No column' })).toHaveCount(0);
}

// The mode the page is in matches the emulated color scheme.
async function inMode(page, mode) {
  const toggle = page.getByRole('checkbox', { name: 'Dark mode' });
  if (mode === 'dark') await expect(toggle).toBeChecked();
  else await expect(toggle).not.toBeChecked();
}

async function collapse(page) {
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(nav(page)).toHaveAttribute('data-collapsed', 'true');
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toHaveAttribute('aria-expanded', 'false');
}

async function expectRail(page) {
  await expect(nav(page)).toHaveAttribute('data-collapsed', 'true');
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await nav(page).boundingBox()).width).toBeLessThanOrEqual(64);
}

// Each Queued card's height, the Dispatch button's box excluded (as board.spec.js).
const queuedCardHeights = page => queued(page).getByRole('article').evaluateAll(articles => articles.map(a => {
  const button = a.querySelector('button[aria-label^="Dispatch "]');
  let dispatch = 0;
  if (button) {
    const box = button.parentElement;
    dispatch = box.getBoundingClientRect().height + parseFloat(box.ownerDocument.defaultView.getComputedStyle(box).marginTop);
  }
  return { id: a.getAttribute('aria-label'), height: a.getBoundingClientRect().height - dispatch };
}));

// The header buttons' contrast, as header-buttons.spec.js measures it.
function parse(css) {
  const m = /^rgba?\(([^)]+)\)$/.exec(css);
  if (!m) throw new Error(`not a computed rgb color: ${css}`);
  const [r, g, b, a = 1] = m[1].split(',').map(Number);
  return [r, g, b, a];
}
const over = ([r, g, b, a], [br, bg, bb]) => [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
function luminance([r, g, b]) {
  const lin = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(fg, bg) {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

for (const mode of ['light', 'dark']) {
  test.describe(`${mode} mode`, () => {
    test.use({ colorScheme: mode });

    test('Board: the rail survives a reload, Backlog is first, and Queued cards are compact with the nav expanded', async ({ page }) => {
      const { errors } = watch(page);
      await page.goto(url);
      // Now is the default view; open the Board.
      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await inMode(page, mode);
      await noOrphans(page);

      await collapse(page);
      expect(await hashParams(page)).toEqual({ view: 'board', nav: 'rail' });
      await page.reload();
      await expect(queued(page)).toBeVisible();
      await expectRail(page);
      await inMode(page, mode);
      await noOrphans(page);

      const headings = page.getByRole('main').getByRole('heading', { level: 3 });
      await expect(headings.first()).toHaveText(/^Backlog \(\d+\)$/);
      await expect(headings.nth(1)).toHaveText(/^Queued \(\d+\)$/);

      await page.getByRole('button', { name: 'Expand navigation' }).click();
      await expect(page.getByRole('button', { name: 'Collapse navigation' })).toHaveAttribute('aria-expanded', 'true');
      await expect(nav(page)).not.toHaveAttribute('data-collapsed', 'true');
      await expect(headings.first()).toHaveText(/^Backlog \(\d+\)$/);
      const heights = await queuedCardHeights(page);
      expect(heights.length, 'Queued cards on the fixture fleet').toBeGreaterThan(0);
      for (const h of heights) expect(h.height, `${h.id} is ${h.height} px tall`).toBeLessThanOrEqual(200);
      await noOrphans(page);
      expect(errors).toEqual([]);
    });

    test('Cycles: by the rail icon, five charts above the list; outcome alarm and the second record survive a reload with the rail', async ({ page }) => {
      const { errors } = watch(page);
      await page.goto(url);
      // Now is the default view; open the Board.
      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await collapse(page);

      await nav(page).getByRole('button', { name: 'Cycles' }).click();
      await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
      await expectRail(page);
      const chart = page.getByRole('region', { name: 'Counts per cycle' });
      const list = page.getByRole('list', { name: 'Cycle records' });
      await expect(chart.getByRole('figure')).toHaveCount(SERIES.length);
      for (const name of SERIES) {
        await expect(chart.getByRole('figure', { name }).getByTestId('point')).toHaveCount(fixtureCycles.length);
      }
      await expect(list.getByRole('button')).toHaveCount(fixtureCycles.length);
      const chartBox = await chart.boundingBox();
      expect((await list.boundingBox()).y, 'the list is below the charts').toBeGreaterThanOrEqual(chartBox.y + chartBox.height);
      await noOrphans(page);

      await page.getByLabel('Outcome').selectOption('alarm');
      await expect(list.getByRole('button')).toHaveCount(alarmCycles.length);
      await list.getByRole('button').nth(1).click();
      await expect(list.getByRole('button', { name: SECOND_ALARM })).toHaveClass(/Mui-selected/);
      expect(await hashParams(page)).toEqual({ view: 'cycles', nav: 'rail', outcome: 'alarm', cycle: SECOND_ALARM });

      await page.reload();
      await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
      await expectRail(page);
      await inMode(page, mode);
      await expect(chart.getByRole('figure')).toHaveCount(SERIES.length);
      await expect(page.getByLabel('Outcome')).toHaveValue('alarm');
      await expect(list.getByRole('button')).toHaveCount(alarmCycles.length);
      await expect(list.getByRole('button', { name: SECOND_ALARM })).toHaveClass(/Mui-selected/);
      await expect(page.getByRole('region', { name: `Cycle ${SECOND_ALARM}` })).toBeVisible();
      expect(await hashParams(page)).toEqual({ view: 'cycles', nav: 'rail', outcome: 'alarm', cycle: SECOND_ALARM });
      await noOrphans(page);
      expect(errors).toEqual([]);
    });

    test('history: Back from Cycles returns to the Board with the rail still collapsed', async ({ page }) => {
      const { errors } = watch(page);
      await page.goto(url);
      // Now is the default view; open the Board.
      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await collapse(page);
      await nav(page).getByRole('button', { name: 'Cycles' }).click();
      await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
      await noOrphans(page);

      await page.goBack();
      await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
      await expect(queued(page)).toBeVisible();
      await expectRail(page);
      expect((await hashParams(page)).view ?? 'board').toBe('board');
      expect((await hashParams(page)).nav).toBe('rail');
      await noOrphans(page);
      expect(errors).toEqual([]);
    });

    test('token: from the printed URL, two view changes and a reload never put the token in the hash, and the API answers after', async ({ page }) => {
      const { errors, api } = watch(page);
      const token = url.split('#token=')[1];
      const noToken = async () => {
        const hash = await rawHash(page);
        expect(new URLSearchParams(hash.slice(1)).has('token'), hash).toBe(false);
        expect(hash).not.toContain(token);
      };
      await page.goto(url);
      // Now is the default view; open the Board.
      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await noToken();
      await noOrphans(page);

      await nav(page).getByRole('button', { name: 'Cycles' }).click();
      await expect(page.getByRole('heading', { name: 'Cycles', level: 2 })).toBeVisible();
      await noToken();
      await nav(page).getByRole('button', { name: 'Workers' }).click();
      await expect(page.getByRole('heading', { name: 'Workers', level: 2 })).toBeVisible();
      await noToken();

      const before = api.length;
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Workers', level: 2 })).toBeVisible();
      await expect(page.getByRole('article', { name: 'worker a', exact: true })).toBeVisible();
      await noToken();
      const after = api.slice(before);
      expect(after.length, 'API calls after the reload').toBeGreaterThan(0);
      expect(after.filter(([, status]) => status >= 400)).toEqual([]);
      expect(api.filter(([, status]) => status >= 400)).toEqual([]);
      expect(errors).toEqual([]);
    });

    test('negative: an unknown view, fleet and cycle open the first fleet\'s Now view with no error', async ({ page, request }) => {
      const { errors, api } = watch(page);
      const token = url.split('#token=')[1];
      const origin = new URL(url).origin;
      const res = await request.get(`${origin}/api/fleets`, { headers: { authorization: `Bearer ${token}` } });
      expect(res.status()).toBe(200);
      const [first] = (await res.json()).fleets;
      expect(first, 'the fixture has a fleet').toBeTruthy();

      await page.goto(`${url}&view=no-such-view&fleet=no-such-fleet&cycle=no-such-cycle`);
      await expect(page.getByRole('heading', { name: 'Now', level: 2 })).toBeVisible();
      await nav(page).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await expect(queued(page).getByRole('article').first()).toBeVisible();
      await inMode(page, mode);
      await expect.poll(async () => (await hashParams(page)).fleet).toBeUndefined();
      expect(api.some(([path]) => path === `/api/fleets/${encodeURIComponent(first.id)}/packages`), `packages of ${first.id} read`).toBe(true);
      expect(api.filter(([path]) => path.includes('no-such-fleet'))).toEqual([]);
      expect(api.filter(([, status]) => status >= 400)).toEqual([]);
      await noOrphans(page);
      expect(errors).toEqual([]);
    });

    test('Workers: under the rail, the running worker\'s detail shows Activity with its Bash command', async ({ page }) => {
      const { errors } = watch(page);
      await page.goto(url);
      // Now is the default view; open the Board.
      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await collapse(page);
      await nav(page).getByRole('button', { name: 'Workers' }).click();
      await expect(page.getByRole('heading', { name: 'Workers', level: 2 })).toBeVisible();
      await expectRail(page);

      const a = page.getByRole('article', { name: 'worker a', exact: true });
      await expect(a.getByText('running', { exact: true })).toBeVisible();
      await a.getByRole('button', { name: 'Show log and worktree' }).click();
      const panel = page.getByRole('region', { name: 'worker a detail' });
      await expect(panel.getByRole('heading', { name: 'Activity', level: 4 })).toBeVisible();
      await expect(panel.getByTestId('activity-event').filter({ hasText: 'tool_use' })).toContainText(`Bash: ${bashCommand}`);
      await noOrphans(page);
      expect(errors).toEqual([]);
    });

    test('the heading reads Nodots Agent Fleet and the three header buttons are at least 4.5:1', async ({ page }) => {
      const { errors } = watch(page);
      await page.goto(url);
      // Now is the default view; open the Board.
      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
      await expect(queued(page)).toBeVisible();
      await inMode(page, mode);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nodots Agent Fleet');

      const bar = page.getByRole('banner');
      const style = el => {
        const s = el.ownerDocument.defaultView.getComputedStyle(el);
        return { color: s.color, backgroundColor: s.backgroundColor };
      };
      const barBg = parse((await bar.evaluate(style)).backgroundColor);
      expect(barBg[3], 'the app bar is opaque').toBe(1);
      for (const name of BUTTONS) {
        const button = bar.getByRole('button', { name });
        await expect(button).toBeEnabled();
        const { color, backgroundColor } = await button.evaluate(style);
        const ownBg = parse(backgroundColor);
        const bg = ownBg[3] === 1 ? ownBg.slice(0, 3) : barBg.slice(0, 3);
        const ratio = contrast(over(parse(color), bg), bg);
        expect(ratio, `${mode}: ${name} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
      await noOrphans(page);
      expect(errors).toEqual([]);
    });
  });
}
