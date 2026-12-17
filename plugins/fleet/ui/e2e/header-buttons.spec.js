// B0.6: the header's Dry run, Run cycle and Close fleet are readable on the
// app bar in light and dark mode, against the fixture fleet of U0.3 through the
// real fleet-ui server.
//
// Each button's text color is measured against the button's own background
// when that is opaque, else against the app bar's background-color. The app
// bar's background-image (MUI's dark-mode elevation overlay) is ignored.
//
// Like board.spec.js, this file starts its own e2e/server.js on a free loopback
// port and reads the URL, session token in its fragment, from its output.
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test, expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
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

// A computed CSS color, rgb() or rgba(), as [r, g, b, a].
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

// The ratio of each header button's text to the background it is drawn on.
async function ratios(page) {
  const bar = page.getByRole('banner');
  // Runs in the page, where el.ownerDocument.defaultView is its window.
  const style = el => {
    const s = el.ownerDocument.defaultView.getComputedStyle(el);
    return { color: s.color, backgroundColor: s.backgroundColor };
  };
  const barBg = parse((await bar.evaluate(style)).backgroundColor);
  expect(barBg[3], 'the app bar is opaque').toBe(1);
  const out = {};
  for (const name of BUTTONS) {
    const button = bar.getByRole('button', { name });
    await expect(button).toBeEnabled();
    const { color, backgroundColor } = await button.evaluate(style);
    const ownBg = parse(backgroundColor);
    const bg = ownBg[3] === 1 ? ownBg.slice(0, 3) : barBg.slice(0, 3);
    out[name] = contrast(over(parse(color), bg), bg);
  }
  return out;
}

async function openFleet(page) {
  await page.goto(url);
  // Now is the default view; open the Board.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Board' }).click();
  await expect(page.getByRole('region', { name: 'Queued' })).toBeVisible();
}

test('light mode: Dry run, Run cycle and Close fleet are at least 4.5:1 on the app bar', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openFleet(page);
  await expect(page.getByRole('checkbox', { name: 'Dark mode' })).not.toBeChecked();
  const r = await ratios(page);
  for (const name of BUTTONS) expect(r[name], `${name}: ${r[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});

test('dark mode: Dry run, Run cycle and Close fleet are at least 4.5:1 on the app bar', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openFleet(page);
  await page.getByRole('checkbox', { name: 'Dark mode' }).click();
  await expect(page.getByRole('checkbox', { name: 'Dark mode' })).toBeChecked();
  const r = await ratios(page);
  for (const name of BUTTONS) expect(r[name], `${name}: ${r[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
});
