// The Dependencies view against the fixture fleet of U0.3
// (plugins/fleet/tests/fixtures/ui/), through the real fleet-ui server.
//
// As in board.spec.js, this file starts its own e2e/server.js on a free
// loopback port and reads the printed URL, session token in its fragment.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(uiDir, '..', 'tests', 'fixtures', 'ui');
const read = rel => JSON.parse(readFileSync(join(fixtureDir, rel), 'utf8'));

// The expected edges, read from the fixture's own issues: each dependsOn branch
// of an epic package (a **Part of** #1 line) that is another package's branch,
// drawn from that package (the dependency) to this one (the dependent).
const fixturePackages = read('gh-root/acme__host/issues.json')
  .filter(i => /\*\*Part of\*\* #1\b/.test(i.body))
  .map(i => {
    let scope = null;
    try { scope = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(i.body)[1]); } catch { scope = null; }
    return { id: i.title.split(' ')[0], issue: i.number, merged: i.labels.includes('cell:merged'), scope };
  });
const byBranch = new Map(fixturePackages.filter(p => p.scope).map(p => [p.scope.branch, p]));
const fixtureEdges = fixturePackages.flatMap(p => (p.scope ? p.scope.dependsOn : [])
  .filter(b => byBranch.has(b))
  .map(b => ({ from: byBranch.get(b).id, to: p.id })));
const expectedChain = read('critical-path.json').chain;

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

async function openDependencies(page) {
  await page.goto(url);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Dependencies' }).click();
  await expect(page.getByRole('heading', { name: 'Dependencies', level: 2 })).toBeVisible();
  const graph = page.getByRole('group', { name: 'Dependency graph' });
  await expect(graph).toBeVisible();
  return graph;
}

const node = (graph, id) => graph.locator(`[data-node="${id}"]`);

test('the fixture has the edges this test expects', () => {
  expect(fixtureEdges).toContainEqual({ from: 'P1.2', to: 'P1.5' });
  expect(fixtureEdges).toContainEqual({ from: 'P1.5', to: 'P1.7' });
  expect(fixtureEdges.length).toBe(11);
});

test('every fixture edge is one SVG path, drawn from its dependency to its dependent', async ({ page }) => {
  const errors = watchErrors(page);
  const graph = await openDependencies(page);

  await expect(graph.locator('path[data-from]')).toHaveCount(fixtureEdges.length);
  for (const e of fixtureEdges) {
    const path = graph.locator(`path[data-from="${e.from}"][data-to="${e.to}"]`);
    await expect(path, `${e.from} -> ${e.to}`).toHaveCount(1);
    // The path starts on the dependency's box and ends on the dependent's.
    const ends = await path.evaluate((el, ids) => {
      const box = id => el.ownerSVGElement.querySelector(`[data-node="${id}"] rect`).getBBox();
      const a = el.getPointAtLength(0);
      const b = el.getPointAtLength(el.getTotalLength());
      const on = (p, r) => p.x >= r.x - 0.5 && p.x <= r.x + r.width + 0.5 && p.y >= r.y - 0.5 && p.y <= r.y + r.height + 0.5;
      return { start: on(a, box(ids.from)), end: on(b, box(ids.to)), startOnTo: on(a, box(ids.to)) };
    }, e);
    expect(ends, `${e.from} -> ${e.to}`).toEqual({ start: true, end: true, startOnTo: false });
    // Solid from a merged dependency, dashed otherwise.
    const merged = fixturePackages.find(p => p.id === e.from).merged;
    if (merged) await expect(path).not.toHaveAttribute('stroke-dasharray', /.+/);
    else await expect(path).toHaveAttribute('stroke-dasharray', /.+/);
  }
  expect(errors).toEqual([]);
});

test('the critical path is the fixture\'s expected chain, in red', async ({ page }) => {
  const errors = watchErrors(page);
  const graph = await openDependencies(page);

  await expect(page.getByText(`Critical path: ${expectedChain.join(' → ')}`)).toBeVisible();
  const critical = await graph.locator('[data-node][data-critical="true"]').evaluateAll(ns => ns.map(n => n.getAttribute('data-node')));
  expect(critical.sort()).toEqual([...expectedChain].sort());
  for (let i = 1; i < expectedChain.length; i++) {
    await expect(graph.locator(`path[data-from="${expectedChain[i - 1]}"][data-to="${expectedChain[i]}"]`)).toHaveAttribute('data-critical', 'true');
  }
  await expect(graph.locator('path[data-critical="true"]')).toHaveCount(expectedChain.length - 1);
  // The theme's error color.
  await expect(node(graph, expectedChain[0]).locator('rect')).toHaveAttribute('stroke', '#d32f2f');
  expect(errors).toEqual([]);
});

test('selecting a package lists its unmerged dependencies as "Blocked by"', async ({ page }) => {
  const errors = watchErrors(page);
  const graph = await openDependencies(page);
  const blockedBy = id => page.getByRole('complementary', { name: id }).getByRole('list', { name: 'Blocked by' }).getByRole('listitem');

  // P1.7 waits on P1.3 and P1.5, neither merged.
  await graph.getByRole('button', { name: 'P1.7', exact: true }).click();
  await expect(blockedBy('P1.7')).toHaveText(['P1.3 #13', 'P1.5 #15']);
  await expect(page.getByRole('complementary', { name: 'P1.7' })).toContainText('Unblocks');
  await expect(page.getByRole('complementary', { name: 'P1.7' })).toContainText('P1.8 #18');
  await expect(page.getByRole('complementary', { name: 'P1.7' })).toContainText('Upstream: 4');
  await expect(page.getByRole('complementary', { name: 'P1.7' })).toContainText('Downstream: 1');

  // P1.5 waits on P1.2.
  await graph.getByRole('button', { name: 'P1.5', exact: true }).click();
  await expect(blockedBy('P1.5')).toHaveText(['P1.2 #12']);

  // P1.2's one dependency, P1.1, is merged: nothing blocks it.
  await graph.getByRole('button', { name: 'P1.2', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'P1.2' })).toContainText('Blocked by: nothing');

  // P1.9's SCOPE.json cannot be read: what blocks it is unknown.
  await graph.getByRole('button', { name: 'P1.9', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'P1.9' })).toContainText('Blocked by: unknown');
  expect(errors).toEqual([]);
});

test('hover lights upstream and downstream; the launchable package is marked', async ({ page }) => {
  const errors = watchErrors(page);
  const graph = await openDependencies(page);

  await node(graph, 'P1.5').hover();
  const litIds = await graph.locator('[data-node][data-lit="true"]').evaluateAll(ns => ns.map(n => n.getAttribute('data-node')));
  expect(litIds.sort()).toEqual(['P1.1', 'P1.2', 'P1.5', 'P1.7', 'P1.8']);
  await expect(node(graph, 'P1.3')).toHaveAttribute('data-lit', 'false');

  // P1.4 is the fixture's one launchable package.
  await expect(graph.locator('[data-node][data-launchable="true"]')).toHaveCount(1);
  await expect(graph.getByRole('button', { name: 'P1.4, launchable' })).toBeVisible();
  expect(errors).toEqual([]);
});
