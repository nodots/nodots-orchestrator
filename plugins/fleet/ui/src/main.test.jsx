import { afterEach, expect, test } from 'vitest';
import { act, screen } from '@testing-library/react';

afterEach(() => {
  document.body.innerHTML = '';
});

// Imports main.jsx itself, the way index.html loads it, so the test fails if
// main.jsx mounts nothing into #root.
test('main.jsx renders the placeholder into #root', async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(root);

  await act(async () => {
    await import('./main.jsx');
  });

  const heading = await screen.findByText('Fleet');
  expect(root.contains(heading)).toBe(true);
});
