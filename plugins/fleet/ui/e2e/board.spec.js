/* global window, document, getComputedStyle */
// The Board and the app shell against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// The page needs the session token fleet-ui prints, and Playwright's webServer
// does not hand its output to a test, so this file starts its own e2e/server.js
// on a second free loopback port and reads the printed URL from it.
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(uiDir, '..', 'tests', 'fixtures', 'ui');

// The expected Board, read from the fixture's own issues: the epic's packages
// (a **Part of** #1 line), each in the column of its cell: label, unless it is
// blocked (G0.6): a fault, or an open unlaunchable or launch-* alarm in the
// newest cycle record, puts it in Blocked. A merged package is under the
// Merged section, which is no column.
const COLUMN = {
  'cell:queued': 'Queued',
  'cell:active': 'Active',
  'cell:blocked': 'Blocked',
  'cell:awaiting-review': 'Awaiting review',
  'cell:merged': 'Merged',
};
// P1.9's SCOPE.json block is not JSON: the fixture's one fault.
const FAULTS = ['P1.9'];
const cyclesDir = join(fixtureDir, 'fleet', 'state', 'cycles');
const newestCycle = JSON.parse(readFileSync(join(cyclesDir, readdirSync(cyclesDir).filter(f => f.endsWith('.json')).sort().at(-1)), 'utf8'));
const launchAlarmIssues = new Set((newestCycle.alarms || [])
  .filter(a => a.code === 'unlaunchable' || a.code.startsWith('launch-'))
  .map(a => a.issue));
const issues = JSON.parse(readFileSync(join(fixtureDir, 'gh-root', 'acme__host', 'issues.json'), 'utf8'));
const fixturePackages = issues
  .filter(i => /\*\*Part of\*\* #1\b/.test(i.body))
  .map(i => {
    const id = i.title.split(' ')[0];
    const cell = i.labels.find(l => l.startsWith('cell:'));
    const worker = i.labels.find(l => l.startsWith('worker:'));
    const blocked = i.state === 'OPEN' && (FAULTS.includes(id) || launchAlarmIssues.has(i.number));
    return { id, issue: i.number, state: i.state, cell, column: blocked ? 'Blocked' : COLUMN[cell], worker: worker ? worker.slice('worker:'.length) : null };
  });
// The Board shows no closed issue unless it merged (P1.11 is closed and queued).
const boardPackages = fixturePackages.filter(p => p.state !== 'CLOSED' || p.cell === 'cell:merged');

const VIEWS = ['Now', 'Board', 'Dependencies', 'Workers', 'Alarms', 'Cycles', 'Config'];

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

test('the fixture has the packages this test expects', () => {
  expect(fixturePackages.map(p => p.id)).toEqual(['P1.1', 'P1.2', 'P1.3', 'P1.4', 'P1.5', 'P1.6', 'P1.7', 'P1.8', 'P1.9', 'P1.10', 'P1.11', 'P1.12']);
  for (const p of fixturePackages) expect(p.column, `${p.id} ${p.cell}`).toBeTruthy();
  // Blocked holds the two cell:blocked packages, the fault and the launch-alarmed one.
  expect(boardPackages.filter(p => p.column === 'Blocked').map(p => p.id).sort()).toEqual(['P1.12', 'P1.5', 'P1.8', 'P1.9']);
});

// The Merged section is collapsed until its toggle (or the Merged tile) opens it.
const showMerged = page => page.getByRole('region', { name: 'Merged' }).getByRole('button', { name: /^Show Merged \(\d+\)$/ }).click();

test('the token leaves the address bar, and every API call carries it', async ({ page }) => {
  const token = url.split('#token=')[1];
  const apiCalls = [];
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) apiCalls.push(req); });
  const errors = watchErrors(page);

  await page.goto(`${url}&view=board`);
  await expect(page.getByRole('region', { name: 'Active' }).getByRole('article', { name: 'P1.2' })).toBeVisible();

  expect(page.url()).not.toContain('token');
  expect(page.url()).not.toContain(token);
  expect(apiCalls.length).toBeGreaterThanOrEqual(3);
  for (const req of apiCalls) expect(await req.headerValue('authorization'), req.url()).toBe(`Bearer ${token}`);
  expect(errors).toEqual([]);
});

test('the Board shows each fixture package in the column of its cell label, with worker, PR and stamp', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  await showMerged(page);

  for (const p of boardPackages) {
    const card = page.getByRole('region', { name: p.column }).getByRole('article', { name: p.id, exact: true });
    await expect(card, `${p.id} in ${p.column}`).toBeVisible();
    await expect(card).toContainText(`#${p.issue}`);
    // G0.9: the title is the card's first line; a card with no worker and no
    // dispatch has no worker line, and no card prints an empty fact.
    await expect(card.locator('[data-line]').first()).toHaveAttribute('data-line', 'title');
    if (p.worker) await expect(card.locator('[data-line="run"]')).toContainText(`worker ${p.worker}`);
    else await expect(card.locator('[data-line="run"]')).toHaveCount(0);
    await expect(card).not.toContainText('no worker');
    await expect(card).not.toContainText('no PR');
    if (p.cell === 'cell:blocked') await expect(card.getByText('blocked', { exact: true })).toBeVisible();
  }
  // Q9.1 is a package of another epic in the same host repo.
  await expect(page.getByRole('article', { name: 'Q9.1' })).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'P1.11', exact: true })).toHaveCount(0);

  // PR and stamp, from the fixture's PRs and comments.
  const merged = page.getByRole('region', { name: 'Merged' }).getByRole('article', { name: 'P1.1', exact: true });
  await expect(merged.getByRole('link', { name: 'acme/api#101' })).toHaveAttribute('href', 'https://example.invalid/acme/api/pull/101');
  await expect(merged).toContainText('stamp api-ci-412 @ 1111111 (current)');
  const review = page.getByRole('region', { name: 'Awaiting review' }).getByRole('article', { name: 'P1.3', exact: true });
  await expect(review.getByRole('link', { name: 'acme/web#201' })).toBeVisible();
  await expect(review).toContainText('stamp web-ci-81 @ 2222222 (current)');
  await expect(review).toContainText('attempt 2 · tier strongest');
  const release = page.getByRole('region', { name: 'Blocked' }).getByRole('article', { name: 'P1.8', exact: true });
  await expect(release.getByRole('link', { name: 'acme/web#202 (draft)' })).toBeVisible();
  await expect(release).toContainText('stamp web-ci-90 @ 7777777 (stale)');
  const active = page.getByRole('region', { name: 'Active' }).getByRole('article', { name: 'P1.2', exact: true });
  // G0.9: no PR, so no PR line, and no stamp with it.
  await expect(active.locator('[data-line="pr"]')).toHaveCount(0);
  await expect(active).not.toContainText('no stamp');
  await expect(active).toContainText('attempt 1 · tier default');
  const reports = page.getByRole('region', { name: 'Blocked' }).getByRole('article', { name: 'P1.5', exact: true });
  await expect(reports).toContainText('waits on P1.2');

  // Summary tiles, from the same packages.
  await expect(page.getByRole('group', { name: 'Packages' }).getByTestId('tile-value')).toHaveText(String(boardPackages.length));
  await expect(page.getByRole('group', { name: 'Launchable' }).getByTestId('tile-value')).toHaveText('1');
  expect(errors).toEqual([]);
});

test('G0.6: the fixture\'s blocked and fault packages are in Blocked, each naming why; Active holds no blocked package', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  const blocked = page.getByRole('region', { name: 'Blocked' });
  const expected = boardPackages.filter(p => p.column === 'Blocked');
  await expect(blocked.getByRole('article')).toHaveCount(expected.length);
  for (const p of expected) await expect(blocked.getByRole('article', { name: p.id, exact: true })).toBeVisible();
  await expect(blocked.getByRole('heading', { level: 3 })).toHaveText(`Blocked (${expected.length})`);
  await expect(blocked.getByRole('article', { name: 'P1.9', exact: true })).toContainText('SCOPE.json:');
  await expect(blocked.getByRole('article', { name: 'P1.5', exact: true })).toContainText('alarm launch-trust');

  const active = page.getByRole('region', { name: 'Active' });
  await expect(active.getByRole('article', { name: 'P1.2', exact: true })).toBeVisible();
  for (const p of expected) await expect(active.getByRole('article', { name: p.id, exact: true })).toHaveCount(0);
  await expect(active.getByText('blocked', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Blocked' }).getByTestId('tile-value')).toHaveText(String(expected.length));
  expect(errors).toEqual([]);
});

// G0.8: the newest cycle record's launch-trust alarm is on P1.5 (#15), and its
// unlaunchable alarm on P1.8 (#18).
test('G0.8: a Blocked card says what it waits on; the launch-trust card\'s link opens the Trust page for its fleet', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  const blocked = page.getByRole('region', { name: 'Blocked' });
  const trust = newestCycle.alarms.find(a => a.code === 'launch-trust');
  const unlaunchable = newestCycle.alarms.find(a => a.code === 'unlaunchable');
  expect(trust.issue).toBe(15);
  expect(unlaunchable.issue).toBe(18);

  // Every card in Blocked has one decision line, with text.
  const expected = boardPackages.filter(p => p.column === 'Blocked');
  for (const p of expected) {
    const line = blocked.getByRole('article', { name: p.id, exact: true }).locator('[data-line="decision"]');
    await expect(line).toHaveCount(1);
    await expect(line.locator('[data-decision]')).not.toBeEmpty();
  }
  await expect(page.getByRole('region', { name: 'Active' }).locator('[data-line="decision"]')).toHaveCount(0);

  const other = blocked.getByRole('article', { name: 'P1.8', exact: true }).locator('[data-line="decision"]');
  // The unlaunchable alarm is an item of the fleet's unblock list: once that
  // read has answered, the card is an ask, decided in the unblock wizard.
  await expect(other).toHaveAttribute('data-kind', 'ask');
  await expect(other.locator('[data-decision]')).toHaveText(unlaunchable.detail);
  await expect(other.getByRole('button', { name: 'Decide P1.8 unlaunchable' })).toBeVisible();

  // P1.9's SCOPE.json does not parse: its link is its issue on the tracker,
  // the URL the server put on the row.
  const fault = blocked.getByRole('article', { name: 'P1.9', exact: true }).locator('[data-line="decision"]');
  const issueLink = fault.getByRole('link', { name: 'Open issue #19' });
  await expect(issueLink).toHaveAttribute('href', 'https://github.com/acme/host/issues/19');
  await expect(issueLink).toHaveAttribute('target', '_blank');

  const line = blocked.getByRole('article', { name: 'P1.5', exact: true }).locator('[data-line="decision"]');
  await expect(line.locator('[data-decision]')).toHaveText(trust.detail);
  // The fixture's one fleet, as the server lists it.
  const printed = new URL(url);
  const token = new URLSearchParams(printed.hash.slice(1)).get('token');
  const res = await fetch(`${printed.origin}/api/fleets`, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  const { fleets } = await res.json();
  expect(fleets).toHaveLength(1);
  const fleetId = fleets[0].id;
  await line.getByRole('link', { name: 'Fix P1.5: accept workspace trust' }).click();
  await expect(page.getByRole('heading', { name: 'Trust', level: 2 })).toBeVisible();
  const params = new URLSearchParams(new URL(page.url()).hash.slice(1));
  expect(params.get('view')).toBe('trust');
  expect(params.get('fleet')).toBe(fleetId);
  // The Trust page is that fleet's: its targets are listed.
  await expect(page.locator('tr[data-repo="acme/api"]')).toBeVisible();

  // Back is the Board again.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('G0.6: Merged is no column; the Merged tile opens the Board\'s Merged section, and a reload keeps it open', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3 })).toHaveText([/^Backlog/, /^Blocked/, /^Queued/, /^Active/, /^Awaiting review/]);
  const section = page.getByRole('region', { name: 'Merged' });
  await expect(section.getByRole('article')).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Workers' }).click();
  await expect(page.getByRole('heading', { name: 'Workers', level: 2 })).toBeVisible();
  await page.getByRole('group', { name: 'Merged' }).getByRole('button').click();
  await expect(page.getByRole('heading', { name: 'Board', level: 2 })).toBeVisible();
  await expect(section.getByRole('article', { name: 'P1.1', exact: true })).toBeVisible();
  await expect(section).toBeInViewport();
  expect(page.url()).toContain('merged=1');

  await page.reload();
  await expect(page.getByRole('region', { name: 'Merged' }).getByRole('article', { name: 'P1.1', exact: true })).toBeVisible();
  await page.getByRole('region', { name: 'Merged' }).getByRole('button', { name: 'Hide Merged (1)' }).click();
  await expect(page.getByRole('region', { name: 'Merged' }).getByRole('article')).toHaveCount(0);
  expect(page.url()).not.toContain('merged=1');
  expect(errors).toEqual([]);
});

test('the first Board column is Backlog, empty on the fixture fleet', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  const headings = page.getByRole('heading', { level: 3 });
  await expect(headings.first()).toHaveText('Backlog (0)');
  await expect(headings.nth(1)).toHaveText(/^Blocked \(\d+\)$/);
  await expect(page.getByRole('region', { name: 'No column' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Backlog' }).getByTestId('tile-value')).toHaveText('0');
  expect(errors).toEqual([]);
});

test('at 1920x1080 with the nav expanded, no card is taller than 200 px, not counting the Dispatch button', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${url}&view=board`);
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Awaiting review' }).getByRole('article', { name: 'P1.3', exact: true }))
    .toContainText('attempt 2 · tier strongest');
  await showMerged(page);

  const cards = page.getByRole('region').getByRole('article');
  await expect(cards).toHaveCount(boardPackages.length);
  const heights = await cards.evaluateAll(articles => articles.map(a => {
    const button = a.querySelector('button[aria-label^="Dispatch "]');
    let dispatch = 0;
    if (button) {
      const box = button.parentElement;
      dispatch = box.getBoundingClientRect().height + parseFloat(box.ownerDocument.defaultView.getComputedStyle(box).marginTop);
    }
    return { id: a.getAttribute('aria-label'), height: a.getBoundingClientRect().height - dispatch };
  }));
  expect(heights.some(h => h.height > 0)).toBe(true);
  for (const h of heights) expect(h.height, `${h.id} is ${h.height} px tall`).toBeLessThanOrEqual(200);

  // The PR and the stamp share one line; the PR gives way first, so no stamp,
  // and so no current or stale, is cut off. A card with no PR has no such
  // line (G0.9): the fixture has cards of both kinds.
  const withPr = await cards.evaluateAll(articles => articles.filter(a => a.querySelector('[data-line="pr"]')).map(a => a.getAttribute('aria-label')));
  expect(withPr.sort()).toEqual(['P1.1', 'P1.3', 'P1.8']);
  const stamps = await cards.evaluateAll(articles => articles.filter(a => a.querySelector('[data-line="pr"]')).map(a => {
    const lines = [...a.querySelectorAll('[data-line="pr"]')];
    if (lines.length !== 1) return { id: a.getAttribute('aria-label'), lines: lines.length };
    // The stamp's text element ends inside the line and inside its own box.
    const box = lines[0].lastElementChild;
    const text = box.firstElementChild || box;
    const right = text.getBoundingClientRect().right;
    const clipped = right > lines[0].getBoundingClientRect().right + 0.5 || right > box.getBoundingClientRect().right + 0.5;
    return { id: a.getAttribute('aria-label'), lines: 1, clipped, height: lines[0].getBoundingClientRect().height };
  }));
  for (const s of stamps) {
    expect(s.lines, `${s.id} has one PR line`).toBe(1);
    expect(s.clipped, `${s.id} stamp is clipped`).toBe(false);
    expect(s.height, `${s.id} PR line is one line`).toBeLessThan(30);
  }
  expect(errors).toEqual([]);
});

// G0.9: the fixture's last activities (gh-root/*/activity.json, read through
// the server): P1.2 was labeled cell:active at 2026-11-28T08:00:00Z, P1.10
// labeled cell:queued at 06:00:00Z. The page's clock, locale and time zone are
// set here, so the relative and the local text are known.
test.describe('G0.9: last activity', () => {
  test.use({ locale: 'en-GB', timezoneId: 'Asia/Tokyo' });

  test('a fixture card shows its last activity: text, relative time, and the local time in the browser\'s locale and zone', async ({ page }) => {
    const errors = watchErrors(page);
    await page.clock.install({ time: new Date('2026-11-28T08:59:30Z') });
    await page.goto(`${url}&view=board`);

    const line = id => page.getByRole('article', { name: id, exact: true }).locator('[data-line="activity"]');
    const active = line('P1.2');
    await expect(active).toHaveCount(1);
    await expect(active).toBeVisible();
    await expect(active).toHaveText('labeled cell:active · 59 min ago');
    await expect(active.locator('time')).toHaveText('59 min ago');
    await expect(active.locator('time')).toHaveAttribute('datetime', '2026-11-28T08:00:00Z');
    // 08:00 UTC is 17:00 in Tokyo, written as en-GB writes it.
    await expect(active.locator('time')).toHaveAttribute('title', '28 Nov 2026, 17:00');
    await expect(active).toHaveAttribute('title', 'labeled cell:active · 28 Nov 2026, 17:00');
    await expect(line('P1.10')).toHaveText('labeled cell:queued · 2 h ago');

    // Every card on the Board has its row's last activity, on one line.
    const printed = new URL(url);
    const headers = { Authorization: `Bearer ${new URLSearchParams(printed.hash.slice(1)).get('token')}` };
    const { fleets } = await (await fetch(`${printed.origin}/api/fleets`, { headers })).json();
    const res = await fetch(`${printed.origin}/api/fleets/${encodeURIComponent(fleets[0].id)}/packages`, { headers });
    expect(res.status).toBe(200);
    const rows = new Map((await res.json()).packages.map(r => [r.id, r]));
    await showMerged(page);
    let shown = 0;
    for (const p of boardPackages) {
      const row = rows.get(p.id);
      expect(row, p.id).toBeTruthy();
      if (!row.lastActivity) { await expect(line(p.id)).toHaveCount(0); continue; }
      shown += 1;
      await expect(line(p.id)).toContainText(`${row.lastActivity.text} · `);
      await expect(line(p.id).locator('time')).toHaveAttribute('datetime', row.lastActivity.at);
      const box = await line(p.id).boundingBox();
      expect(box.height, `${p.id} last activity is one line`).toBeLessThan(30);
    }
    expect(shown).toBeGreaterThanOrEqual(2);

    // The relative time follows the clock, a minute at a time.
    await page.clock.fastForward('01:00');
    await expect(active).toHaveText('labeled cell:active · 1 h ago');
    await expect(line('P1.10')).toHaveText('labeled cell:queued · 3 h ago');
    expect(errors).toEqual([]);
  });
});

// G0.10: rows added to, or put in place of, the fixture's packages as the page
// reads them, in the shape GET /api/fleets/:id/packages answers
// (src/ui/model.js). The server and its fixture are as they are.
const queuedRow = n => ({
  id: `S${n}`, issue: 9000 + n, title: `S${n} A synthetic queued package, number ${n}`, state: 'OPEN', status: 'cell:queued', worker: 'a',
  package: true, phase: null, branch: null, dependsOn: [], problems: [], pr: null, stamp: null, merged: false, session: false,
  deps: [], depsMerged: true, launchable: false,
  // Later than every fixture activity, a minute apart: S1 is the oldest.
  lastActivity: { text: 'labeled cell:queued', at: `2026-12-01T08:${String(n).padStart(2, '0')}:00Z` },
});
const withPackages = (page, change) => page.route('**/api/fleets/*/packages', async route => {
  const response = await route.fetch();
  const body = await response.json();
  body.packages = change(body.packages);
  await route.fulfill({ response, json: body });
});
const rows = count => Array.from({ length: count }, (_, i) => queuedRow(i + 1));
// What the page and a column's scrolling part measure, in px.
const pageSize = page => page.evaluate(() => ({
  window: window.innerHeight, page: document.documentElement.scrollHeight, scrollY: window.scrollY,
}));
const scrollSize = scroller => scroller.evaluate(el => ({
  scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollTop: el.scrollTop,
  overflowY: getComputedStyle(el).overflowY,
}));

test.describe('G0.10: columns scroll on their own', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('with 30 cards in one column, the column scrolls, the page stays the window\'s height, and the header stays visible at the last card', async ({ page }) => {
    const errors = watchErrors(page);
    await withPackages(page, packages => [...packages.filter(p => p.status !== 'cell:queued'), ...rows(30).reverse()]);
    await page.goto(`${url}&view=board`);
    const queued = page.getByRole('region', { name: 'Queued' });
    const heading = queued.getByRole('heading', { level: 3 });
    const scroller = queued.locator('[data-column-scroll]');
    const cards = queued.getByRole('article');
    await expect(heading).toHaveText('Queued (30)');
    await expect(cards).toHaveCount(30);
    // Oldest activity first, whatever order the rows came in.
    await expect(cards.first()).toHaveAttribute('aria-label', 'S1');
    await expect(cards.last()).toHaveAttribute('aria-label', 'S30');

    // The column is as tall as the window leaves it, and no taller: the page
    // is the window's height, and the column ends above the Merged toggle.
    await expect.poll(async () => (await pageSize(page)).page).toBe(720);
    expect(await pageSize(page)).toEqual({ window: 720, page: 720, scrollY: 0 });
    const before = await scrollSize(scroller);
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    expect(before.clientHeight).toBeGreaterThan(100);
    expect(before.overflowY).toBe('auto');
    expect(before.scrollTop).toBe(0);
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(cards.first()).toBeInViewport({ ratio: 1 });
    await expect(cards.last()).not.toBeInViewport();
    const headingBox = await heading.boundingBox();
    const columnBox = await queued.boundingBox();
    const mergedBox = await page.getByRole('button', { name: /^Show Merged \(\d+\)$/ }).boundingBox();
    expect(columnBox.y + columnBox.height).toBeLessThanOrEqual(mergedBox.y);
    expect(mergedBox.y + mergedBox.height).toBeLessThanOrEqual(720);

    // Scrolled to the last card: the column scrolled, the page did not, and
    // the header and count are where they were.
    await cards.last().scrollIntoViewIfNeeded();
    // 0.99, not 1: the column's height is a fraction of a px and scrollTop a
    // whole one, so a quarter px of the last card's edge may be past the end.
    // The column is at its end: the scrollTop check below says so.
    await expect(cards.last()).toBeInViewport({ ratio: 0.99 });
    await expect(cards.first()).not.toBeInViewport();
    const after = await scrollSize(scroller);
    expect(after.scrollTop).toBeGreaterThan(0);
    expect(after.scrollTop + after.clientHeight).toBeGreaterThanOrEqual(after.scrollHeight - 1);
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(heading).toHaveText('Queued (30)');
    expect(await heading.boundingBox()).toEqual(headingBox);
    expect(await pageSize(page)).toEqual({ window: 720, page: 720, scrollY: 0 });

    // The other columns did not scroll with it: each has its own.
    const blocked = page.getByRole('region', { name: 'Blocked' }).locator('[data-column-scroll]');
    expect((await scrollSize(blocked)).scrollTop).toBe(0);

    // A shorter window: the column follows it, and the page still fits.
    await page.setViewportSize({ width: 1280, height: 600 });
    await expect.poll(async () => (await scrollSize(scroller)).clientHeight).toBeLessThan(before.clientHeight);
    expect(await pageSize(page)).toEqual({ window: 600, page: 600, scrollY: 0 });
    expect(errors).toEqual([]);
  });

  test('a column with three cards shows no scrollbar', async ({ page }) => {
    const errors = watchErrors(page);
    await withPackages(page, () => rows(3));
    await page.goto(`${url}&view=board`);
    const queued = page.getByRole('region', { name: 'Queued' });
    await expect(queued.getByRole('heading', { level: 3 })).toHaveText('Queued (3)');
    await expect(queued.getByRole('article')).toHaveCount(3);
    for (const card of await queued.getByRole('article').all()) await expect(card).toBeInViewport({ ratio: 1 });
    const size = await scrollSize(queued.locator('[data-column-scroll]'));
    // overflow-y is auto: a scrollbar shows only when the cards overflow the
    // part that scrolls, and they do not. (Headless Chromium draws overlay
    // scrollbars, which take no width, so the overflow is what is measured.)
    expect(size.overflowY).toBe('auto');
    expect(size.clientHeight).toBeGreaterThan(0);
    expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight);
    expect(await pageSize(page)).toEqual({ window: 720, page: 720, scrollY: 0 });
    expect(errors).toEqual([]);
  });

  test('the density toggle makes cards compact, writes cards=compact, and a reload keeps it', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${url}&view=board`);
    const toggle = page.getByLabel('Compact cards');
    const review = page.getByRole('region', { name: 'Awaiting review' }).getByRole('article', { name: 'P1.3', exact: true });
    const lines = () => review.locator('[data-line]').evaluateAll(els => els.map(el => el.getAttribute('data-line')));
    await expect(review).toContainText('attempt 2 · tier strongest');
    await expect(toggle).not.toBeChecked();
    expect(await lines()).toEqual(['title', 'head', 'run', 'pr', 'waits', 'activity']);
    expect(page.url()).not.toContain('cards=');
    const detailed = (await review.boundingBox()).height;

    await toggle.check();
    await expect(toggle).toBeChecked();
    expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('cards')).toBe('compact');
    expect(await lines()).toEqual(['title', 'head', 'activity']);
    await expect(review).not.toContainText('worker');
    await expect(review.getByRole('link', { name: 'acme/web#201' })).toHaveCount(0);
    expect((await review.boundingBox()).height).toBeLessThan(detailed);

    await page.reload();
    await expect(review).toBeVisible();
    expect(await lines()).toEqual(['title', 'head', 'activity']);
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(review.locator('[data-line="pr"]')).toHaveCount(1);
    expect(page.url()).not.toContain('cards=');
    expect(errors).toEqual([]);
  });
});

test('a waits-on line expands to one entry per line with its details toggle', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  const reports = page.getByRole('region', { name: 'Blocked' }).getByRole('article', { name: 'P1.5', exact: true });
  const toggle = reports.getByRole('button', { name: 'details' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(reports.getByRole('list')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(reports.getByRole('list').getByRole('listitem')).toHaveText(['P1.2']);
  expect(errors).toEqual([]);
});

test('the nav lists seven views, and each renders without error', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  const nav = page.getByRole('navigation', { name: 'Views' });
  await expect(nav.getByRole('button')).toHaveText(VIEWS);
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  for (const name of VIEWS) {
    await nav.getByRole('button', { name }).click();
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  }
  // The tour starts on Now, which opens on All fleets (A0.5), where no cycle is
  // run. Back on the Board the fleet is the first open one again.
  await nav.getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('button', { name: 'Dry run' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Run cycle' })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('the MUI theme applies under the server Content-Security-Policy', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${url}&view=board`);
  const bar = page.locator('header').first();
  await expect(bar).toBeVisible();
  // The theme's primary color, #1f4e79, on the app bar.
  await expect(bar).toHaveCSS('background-color', 'rgb(31, 78, 121)');
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
  expect(errors).toEqual([]);
});
