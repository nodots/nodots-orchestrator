import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../src/App.jsx';
import { views } from '../src/views/index.js';

// B0.7: the view nav collapses to an icon rail and expands again. The toggle
// heads the sidebar, outside the nav (which holds only the six view buttons)
// and outside the app bar (which holds no button for a peer or All fleets).
// Collapsed, each view is still a button named by its label.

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

test('every view has an icon', () => {
  for (const v of views) expect(typeof v.icon, v.id).toBe('string');
});

test('the toggle collapses the nav to a rail and expands it; aria-expanded follows', async () => {
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  const bar = screen.getByRole('banner');
  const nav = screen.getByRole('navigation', { name: 'Views' });
  expect(within(nav).queryByRole('button', { name: /navigation/ })).toBeNull();
  expect(within(bar).queryByRole('button', { name: /navigation/ })).toBeNull();

  const collapse = screen.getByRole('button', { name: 'Collapse navigation' });
  expect(collapse.getAttribute('aria-controls')).toBe(nav.id);
  expect(collapse.getAttribute('aria-expanded')).toBe('true');
  expect(nav.getAttribute('data-collapsed')).toBe('false');
  expect(within(nav).getAllByRole('button').map(b => b.textContent)).toEqual(views.map(v => v.label));

  fireEvent.click(collapse);
  const expand = screen.getByRole('button', { name: 'Expand navigation' });
  expect(expand).toBe(collapse);
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  expect(nav.getAttribute('data-collapsed')).toBe('true');
  // A rail: no label text, only icons.
  expect(within(nav).getAllByRole('button').map(b => b.textContent)).toEqual(views.map(() => ''));

  fireEvent.click(expand);
  expect(screen.getByRole('button', { name: 'Collapse navigation' }).getAttribute('aria-expanded')).toBe('true');
  expect(nav.getAttribute('data-collapsed')).toBe('false');
  expect(within(nav).getAllByRole('button').map(b => b.textContent)).toEqual(views.map(v => v.label));
});

test('collapsed, each view is a button named by its label, and selecting one shows that view', async () => {
  const errors = vi.spyOn(console, 'error');
  render(<App />);
  await screen.findByRole('group', { name: 'Packages' });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse navigation' }));
  const nav = screen.getByRole('navigation', { name: 'Views' });
  const items = within(nav).getAllByRole('button');
  expect(items).toHaveLength(views.length);
  for (const v of views) {
    const button = within(nav).getByRole('button', { name: v.label });
    expect(button.querySelector('svg')).not.toBeNull();
    fireEvent.click(button);
    expect(await screen.findByRole('heading', { name: v.label, level: 2 })).toBeTruthy();
    expect(button.classList.contains('Mui-selected')).toBe(true);
  }
  // Still collapsed after navigating.
  expect(screen.getByRole('button', { name: 'Expand navigation' })).toBeTruthy();
  expect(errors).not.toHaveBeenCalled();
});
