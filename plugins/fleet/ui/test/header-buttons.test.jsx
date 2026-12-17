import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { decomposeColor } from '@mui/material/styles';
import App from '../src/App.jsx';
import { makeTheme } from '../src/theme.js';

// B0.6: the header's Dry run, Run cycle and Close fleet share one button
// style, and a disabled one stays readable on the app bar in both modes.

const fleets = { fleets: [{ id: 'one', repo: 'acme/host', epic: 1 }] };
const packages = { fleet: 'one', fetchedAt: 'x', edges: [], packages: [] };

const json = (status, body) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', 'e'.repeat(64));
  vi.stubGlobal('fetch', vi.fn(async path => {
    if (path === '/api/fleets') return json(200, fleets);
    if (path.startsWith('/api/fleet-status')) return json(200, { fleets: { one: { closed: false } } });
    if (path === '/api/fleets/one/packages') return json(200, packages);
    return json(404, { error: 'not found' });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

// WCAG 2 relative luminance and contrast ratio. A color with alpha is first
// laid over the opaque background it is drawn on.
function rgb(color, over) {
  const { values } = decomposeColor(color);
  const [r, g, b, a = 1] = values;
  if (a === 1) return [r, g, b];
  const base = rgb(over);
  return [r, g, b].map((c, i) => c * a + base[i] * (1 - a));
}
function luminance([r, g, b]) {
  const lin = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(fg, bg) {
  const [a, b] = [luminance(rgb(fg, bg)), luminance(rgb(bg))].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

// The app bar's background as MUI paints it: primary in light mode; in dark
// mode, with enableColorOnDark off, the paper color.
const appBarColor = theme => (theme.palette.mode === 'dark' ? theme.palette.background.paper : theme.palette.primary.main);

for (const mode of ['light', 'dark']) {
  test(`${mode} mode: a disabled header button's text is at least 3:1 on the app bar`, () => {
    const theme = makeTheme(mode);
    const disabled = theme.palette.appBar.disabledText;
    expect(contrast(disabled, appBarColor(theme))).toBeGreaterThanOrEqual(3);
  });
}

test('Dry run, Run cycle and Close fleet share one variant', async () => {
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  const bar = screen.getByRole('banner');
  const buttons = ['Dry run', 'Run cycle', 'Close fleet'].map(name => within(bar).getByRole('button', { name }));
  const variants = buttons.map(b => [...b.classList].filter(c => /^MuiButton-(text|outlined|contained)$/.test(c)));
  variants.forEach(v => expect(v).toHaveLength(1));
  expect(new Set(variants.map(v => v[0])).size).toBe(1);
});
