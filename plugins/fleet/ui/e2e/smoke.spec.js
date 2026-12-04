import { test, expect } from '@playwright/test';

test('the placeholder renders', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Fleet' })).toBeVisible();
  expect(errors).toEqual([]);
});
