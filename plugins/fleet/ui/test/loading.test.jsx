import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import Loading from '../src/components/Loading.jsx';

// A waiting state is a skeleton (Loading.jsx), named as the spinner it replaced.

afterEach(cleanup);

test.each(['board', 'rows', 'block', 'line'])('%s: a busy progressbar named by its label, drawn with skeletons', variant => {
  const { container } = render(<Loading label="loading x" variant={variant} />);
  const bar = screen.getByRole('progressbar', { name: 'loading x' });
  expect(bar.getAttribute('aria-busy')).toBe('true');
  expect(container.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThan(0);
});

test('rows draws a header and the given number of rows', () => {
  const { container } = render(<Loading label="l" rows={3} />);
  expect(container.querySelectorAll('.MuiSkeleton-root').length).toBe(4);
});

test('no view still draws a spinner', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files = [];
  const walk = dir => readdirSync(dir).forEach(n => { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (/\.jsx$/.test(n)) files.push(p); });
  walk(join(import.meta.dirname, '..', 'src'));
  expect(files.filter(p => readFileSync(p, 'utf8').includes('CircularProgress'))).toEqual([]);
});
