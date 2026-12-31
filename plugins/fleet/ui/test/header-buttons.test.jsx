import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { decomposeColor } from '@mui/material/styles';
import App from '../src/App.jsx';
import { makeTheme } from '../src/theme.js';

// B0.6: the header's Dry run, Run cycle and Close fleet share one button
// style, and a disabled one stays readable on the app bar in both modes.

const fleets = { fleets: [{ id: 'one', repo: 'acme/host', epic: 1 }] };
let packages;

const json = (status, body) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  window.history.replaceState(null, '', '#view=board');
  packages ={ fleet: 'one', fetchedAt: 'x', edges: [], packages: [] };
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
  window.history.replaceState(null, '', '#');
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

// G0.6: the tiles follow the Board's columns. Blocked counts the Blocked
// column; Merged is a button that opens the Board's Merged section.
const row = over => ({
  id: 'X', issue: 1, title: 'X', state: 'OPEN', status: null, worker: null, problems: [], pr: null, stamp: null,
  merged: false, session: false, deps: [], depsMerged: true, launchable: false, package: true, alarms: [], ...over,
});
const someRows = () => [
  row({ id: 'A1', issue: 1, status: 'cell:active' }),
  row({ id: 'K1', issue: 2, status: 'cell:blocked' }),
  row({ id: 'K2', issue: 3, status: 'cell:active', alarms: [{ code: 'launch-trust', detail: 'x' }] }),
  row({ id: 'M1', issue: 4, state: 'CLOSED', status: 'cell:merged', merged: true }),
];
const tileValue = name => within(screen.getByRole('group', { name })).getByTestId('tile-value').textContent;

test('the tiles follow the columns; Blocked counts the Blocked column, Active holds no blocked package', async () => {
  packages.packages = someRows();
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  const groups = screen.getAllByRole('group').map(g => g.getAttribute('aria-label'));
  expect(groups).toEqual(['Packages', 'Backlog', 'Blocked', 'Queued', 'Active', 'Awaiting review', 'Merged', 'Launchable']);
  expect(tileValue('Blocked')).toBe('2');
  expect(tileValue('Active')).toBe('1');
  expect(tileValue('Merged')).toBe('1');
});

test('the Merged tile opens the Board with the Merged section expanded and scrolled to; a reload keeps it', async () => {
  packages.packages = someRows();
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  window.history.replaceState(null, '', '#view=config');
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  expect(screen.queryByRole('region', { name: 'Merged' })).toBeNull();
  fireEvent.click(within(screen.getByRole('group', { name: 'Merged' })).getByRole('button', { name: 'Show 1 merged' }));
  const section = await screen.findByRole('region', { name: 'Merged' });
  expect(within(section).getByRole('article', { name: 'M1' })).toBeTruthy();
  expect(within(section).getByRole('button', { name: 'Hide Merged (1)' }).getAttribute('aria-expanded')).toBe('true');
  expect(window.location.hash).toContain('merged=1');
  expect(window.location.hash).toContain('view=board');
  expect(scrolled).toHaveBeenCalled();
  expect(scrolled.mock.contexts.at(-1)).toBe(section);

  cleanup();
  render(<App />);
  const again = await screen.findByRole('region', { name: 'Merged' });
  expect(await within(again).findByRole('article', { name: 'M1' })).toBeTruthy();
  delete Element.prototype.scrollIntoView;
});
