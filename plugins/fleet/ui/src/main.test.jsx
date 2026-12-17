import { afterEach, expect, onTestFinished, test } from 'vitest';
import { act, screen } from '@testing-library/react';

afterEach(() => {
  document.body.innerHTML = '';
  delete document.adoptedStyleSheets;
});

// jsdom has no constructable stylesheets, which main.jsx needs (styleCache.js);
// a browser does. This is the least of one: rules held, not applied.
class MemorySheet {
  constructor() { this.cssRules = []; }
  insertRule(rule, index) { this.cssRules.splice(index, 0, { cssText: rule }); return index; }
  deleteRule(index) { this.cssRules.splice(index, 1); }
}

// Imports main.jsx itself, the way index.html loads it, so the test fails if
// main.jsx mounts nothing into #root. No token is stored, so the shell makes
// no request and shows the expired-session message.
test('main.jsx renders the app shell into #root, its styles in adopted sheets', async () => {
  const view = document.defaultView;
  const original = view.CSSStyleSheet;
  view.CSSStyleSheet = MemorySheet;
  onTestFinished(() => { view.CSSStyleSheet = original; });
  document.adoptedStyleSheets = [];
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(root);

  await act(async () => {
    await import('./main.jsx');
  });

  const heading = await screen.findByRole('heading', { name: 'Nodots Agent Fleet', level: 1 });
  expect(root.contains(heading)).toBe(true);
  expect(await screen.findByText('session expired: open the URL fleet-ui printed')).toBeTruthy();
  expect(document.querySelectorAll('style')).toHaveLength(0);
  expect(document.adoptedStyleSheets.some(s => s.cssRules.length > 0)).toBe(true);
});
