/* global document, window */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import { colorHex } from '../src/palette.js';

// G0.11: a fleet's color (G0.3) where the operator looks. A 4 px stripe on the
// left of every Board card and every Workers card; a dot per fleet in the
// fleet picker, an MUI Select; a 4 px band under the app bar with one fleet
// picked; and, in All fleets, a dot beside the fleet's name on a card's chip
// and on a FleetGroup heading. The name stays wherever the color is.

const one = { id: 'one', peer: false, file: '/x/one.json', repo: 'acme/host', epic: 1, color: 'teal', workers: { a: 'local' } };
const two = { id: 'two', peer: true, file: 'peer:acme/fleet2#5@x', repo: 'acme/fleet2', epic: 5, color: 'pink', account: 'x', coordinators: null };
// A drop fleet whose snapshot cannot be read has no color (src/ui/model.js dropEntry).
const bare = { id: 'bare', peer: true, drop: true, file: '/x/drop', dir: '/x/drop', host: null, at: null, repo: null, epic: null, color: null, targets: null, workers: null };

const row = (id, over = {}) => ({
  id, issue: Number(id.replace(/\D/g, '')), title: id, state: 'OPEN', status: 'cell:queued', worker: 'a', problems: [],
  pr: null, stamp: null, merged: false, session: false, deps: [], depsMerged: true, launchable: false, branch: null, ...over,
});
const packagesOf = {
  one: { fleet: 'one', fetchedAt: 'x', edges: [], packages: [row('P1')] },
  two: { fleet: 'two', fetchedAt: 'x', peer: true, edges: [], packages: [row('Q2', { worker: 'b' })], summary: null, summaryError: null, coordinators: ['x'] },
  bare: { fleet: 'bare', fetchedAt: 'x', peer: true, edges: [], packages: [row('R3', { worker: null })] },
};

const json = (status, body) => new Response(JSON.stringify(body), { status });
let fleets;
function routes(path) {
  if (path === '/api/fleets') return json(200, { fleets });
  const m = /^\/api\/fleets\/([^/]+)\/(.+)$/.exec(path);
  if (!m) return json(404, { error: 'not found' });
  const id = decodeURIComponent(m[1]);
  if (m[2] === 'packages') return json(200, packagesOf[id]);
  if (id !== 'one') return json(404, { error: `fleet ${id} is a peer` });
  if (m[2] === 'sessions') return json(200, { streak: 0, latched: null, sessions: [], dispatches: {} });
  if (m[2] === 'unblock') return json(200, { fleet: id, items: [], lock: { held: false } });
  if (m[2] === 'workers/a') return json(200, { worker: 'a', session: null, sessionTimeoutMinutes: 120 });
  return json(404, { error: 'not found' });
}
beforeEach(() => {
  window.history.replaceState(null, '', '#view=board');
  fleets = [one, two];
  sessionStorage.setItem('fleet-ui.token', 'd'.repeat(64));
  vi.stubGlobal('fetch', vi.fn(async path => routes(path)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

// A CSS color as jsdom writes it back from a style: "rgb(r, g, b)".
function css(hex) {
  const el = document.createElement('span');
  el.style.color = hex;
  return el.style.color;
}
const light = name => css(colorHex(name, 'light'));
const dark = name => css(colorHex(name, 'dark'));

const params = () => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));
// hidden: while the picker's list is open, the page behind it is aria-hidden.
const picker = () => screen.getByRole('combobox', { name: 'Fleet', hidden: true });
const options = () => within(screen.getByRole('listbox', { name: 'Fleet' })).getAllByRole('option');
const dotOf = el => el.querySelector('[data-fleet-dot]');
const band = () => document.querySelector('[data-fleet-band]');
const stripe = card => [card.style.borderLeftWidth, card.style.borderLeftStyle, card.style.borderLeftColor];
const view = name => fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name }));

// Opens the picker with the mouse and clicks the entry with that text.
function pick(text) {
  fireEvent.mouseDown(picker());
  fireEvent.click(options().find(o => o.textContent === text));
}

test('the picker is a combobox named Fleet, with a dot in each fleet\'s color and none for All fleets', async () => {
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  // The picked fleet shows in the closed picker, its dot beside its name.
  expect(picker().textContent).toBe('one (acme/host #1)');
  expect(dotOf(picker()).style.backgroundColor).toBe(light('teal'));
  fireEvent.mouseDown(picker());
  expect(options().map(o => o.textContent)).toEqual(['one (acme/host #1)', 'two (acme/fleet2 #5)', 'All fleets']);
  expect(options().map(o => (dotOf(o) ? dotOf(o).style.backgroundColor : null))).toEqual([light('teal'), light('pink'), null]);
  // A dot is decoration: the name beside it says which fleet.
  for (const o of options().slice(0, 2)) expect(dotOf(o).getAttribute('aria-hidden')).toBe('true');
  expect(light('teal')).not.toBe(light('pink'));
});

test('a fleet with no color has no dot, no band and no stripe; its name is still there', async () => {
  fleets = [one, bare];
  render(<App />);
  await screen.findByRole('combobox', { name: 'Fleet' });
  fireEvent.mouseDown(picker());
  expect(options().map(o => [o.textContent, Boolean(dotOf(o))])).toEqual([['one (acme/host #1)', true], ['bare (null #null)', false], ['All fleets', false]]);
  fireEvent.click(options()[1]);
  const card = await screen.findByRole('article', { name: 'R3' });
  expect(band()).toBeNull();
  expect(stripe(card)).toEqual(['', '', '']);
});

test('picking a fleet in the picker writes it to the URL, as a history entry', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  const start = window.history.length;
  pick('two (acme/fleet2 #5)');
  expect(params()).toEqual({ view: 'board', fleet: 'two' });
  expect(window.history.length).toBe(start + 1);
  expect(picker().textContent).toBe('two (acme/fleet2 #5)');
  expect(await screen.findByRole('article', { name: 'Q2' })).toBeTruthy();
  pick('All fleets');
  expect(params()).toEqual({ view: 'board', fleet: '*' });
  expect(window.history.length).toBe(start + 2);
  expect(picker().textContent).toBe('All fleets');
});

test('the picker works from the keyboard: a key opens it, the arrows move, Enter picks', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  picker().focus();
  expect(picker().getAttribute('aria-expanded')).toBe('false');
  fireEvent.keyDown(picker(), { key: 'ArrowDown' });
  expect(picker().getAttribute('aria-expanded')).toBe('true');
  // The picked fleet's entry has the focus.
  expect(document.activeElement).toBe(options()[0]);
  fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(options()[1]);
  fireEvent.keyDown(document.activeElement, { key: 'Enter' });
  expect(params()).toEqual({ view: 'board', fleet: 'two' });
  expect(picker().textContent).toBe('two (acme/fleet2 #5)');
  expect(picker().getAttribute('aria-expanded')).toBe('false');
});

test('the band shows in the picked fleet\'s color, and not for All fleets', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  expect(band().style.backgroundColor).toBe(light('teal'));
  expect(band().style.height).toBe('4px');
  // Under the app bar: the element after it.
  expect(screen.getByRole('banner').nextElementSibling).toBe(band());
  pick('two (acme/fleet2 #5)');
  await screen.findByRole('article', { name: 'Q2' });
  expect(band().style.backgroundColor).toBe(light('pink'));
  pick('All fleets');
  await screen.findByRole('article', { name: 'Q2' });
  expect(band()).toBeNull();
});

test('Board cards of two fleets have stripes in their fleets\' colors; in All fleets the fleet chip has the dot', async () => {
  render(<App />);
  // One fleet: the stripe, and no fleet chip.
  const alone = await screen.findByRole('article', { name: 'P1' });
  expect(stripe(alone)).toEqual(['4px', 'solid', light('teal')]);
  expect(dotOf(alone)).toBeNull();
  pick('All fleets');
  const p1 = await screen.findByRole('article', { name: 'P1' });
  const q2 = await screen.findByRole('article', { name: 'Q2' });
  expect(stripe(p1)).toEqual(['4px', 'solid', light('teal')]);
  expect(stripe(q2)).toEqual(['4px', 'solid', light('pink')]);
  expect(stripe(p1)[2]).not.toBe(stripe(q2)[2]);
  // The chip names the fleet, the dot beside the name in the stripe's color.
  const chip = card => within(card).getByText(/^fleet /).closest('.MuiChip-root');
  expect(chip(p1).textContent).toBe('fleet one');
  expect(dotOf(chip(p1)).style.backgroundColor).toBe(stripe(p1)[2]);
  expect(chip(q2).textContent).toBe('fleet two');
  expect(dotOf(chip(q2)).style.backgroundColor).toBe(stripe(q2)[2]);
});

test('Workers cards have the stripe, a peer\'s too; a FleetGroup heading has the dot beside the name', async () => {
  render(<App />);
  await screen.findByRole('article', { name: 'P1' });
  view('Workers');
  expect(stripe(await screen.findByRole('article', { name: 'worker a' }))).toEqual(['4px', 'solid', light('teal')]);
  pick('two (acme/fleet2 #5)');
  expect(stripe(await screen.findByRole('article', { name: 'worker b' }))).toEqual(['4px', 'solid', light('pink')]);
  pick('All fleets');
  const g1 = await screen.findByRole('region', { name: 'fleet one' });
  const g2 = await screen.findByRole('region', { name: 'fleet two' });
  expect(stripe(within(g1).getByRole('article', { name: 'worker a' }))).toEqual(['4px', 'solid', light('teal')]);
  expect(stripe(within(g2).getByRole('article', { name: 'worker b' }))).toEqual(['4px', 'solid', light('pink')]);
  const h1 = within(g1).getByRole('heading', { level: 3, name: 'one · acme/host #1' });
  const h2 = within(g2).getByRole('heading', { level: 3, name: 'two · acme/fleet2 #5 · peer' });
  expect(dotOf(h1.parentElement).style.backgroundColor).toBe(light('teal'));
  expect(dotOf(h2.parentElement).style.backgroundColor).toBe(light('pink'));
});

test('dark mode uses the palette\'s dark values', async () => {
  localStorage.setItem('fleet-ui.colorMode', 'dark');
  render(<App />);
  const card = await screen.findByRole('article', { name: 'P1' });
  // The test is only a test of dark mode if the app is in it.
  expect(screen.getByRole('checkbox', { name: 'Dark mode' }).checked).toBe(true);
  expect(stripe(card)).toEqual(['4px', 'solid', dark('teal')]);
  expect(band().style.backgroundColor).toBe(dark('teal'));
  expect(dotOf(picker()).style.backgroundColor).toBe(dark('teal'));
  expect(dark('teal')).not.toBe(light('teal'));
});
