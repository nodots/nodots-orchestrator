import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import App from '../src/App.jsx';
import { MODE_KEY, initialMode, makeTheme } from '../src/theme.js';

const json = (status, body) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', 'd'.repeat(64));
  vi.stubGlobal('fetch', vi.fn(async path => (path === '/api/fleets' ? json(200, { fleets: [] }) : json(404, {}))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

const preferDark = matches => vi.stubGlobal('matchMedia', () => ({ matches }));

test('with no kept choice, the OS preference picks the mode', () => {
  preferDark(true);
  expect(initialMode()).toBe('dark');
  preferDark(false);
  expect(initialMode()).toBe('light');
});

test('a kept choice wins over the OS preference', () => {
  preferDark(true);
  localStorage.setItem(MODE_KEY, 'light');
  expect(initialMode()).toBe('light');
});

test('each mode builds a theme of that mode', () => {
  expect(makeTheme('dark').palette.mode).toBe('dark');
  expect(makeTheme('light').palette.mode).toBe('light');
});

test('the Dark mode switch in the app bar flips the mode and keeps it', async () => {
  preferDark(false);
  render(<App />);
  const sw = screen.getByRole('checkbox', { name: 'Dark mode' });
  expect(sw.checked).toBe(false);
  fireEvent.click(sw);
  expect(sw.checked).toBe(true);
  expect(localStorage.getItem(MODE_KEY)).toBe('dark');
  fireEvent.click(sw);
  expect(sw.checked).toBe(false);
  expect(localStorage.getItem(MODE_KEY)).toBe('light');
});

// Colors come from the theme, so both modes are readable. A fixed hex color or
// a light-only grey in a component is unreadable in one of them.
test('no component under src/ uses a fixed hex color or a light-only grey', () => {
  const src = join(import.meta.dirname, '..', 'src');
  const files = [];
  const walk = dir => readdirSync(dir).forEach(name => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.jsx?$/.test(name) && !/\.test\./.test(name) && name !== 'theme.js') files.push(p);
  });
  walk(src);
  const offenders = files.flatMap(p => readFileSync(p, 'utf8').split('\n')
    .map((line, i) => ({ p, n: i + 1, line }))
    .filter(({ line }) => /#[0-9a-fA-F]{3,8}\b|grey\[(50|100|200)\]|'grey\.(50|100|200)'/.test(line)));
  expect(offenders.map(o => `${o.p}:${o.n}`)).toEqual([]);
});
