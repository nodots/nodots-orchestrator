import { test, expect } from '@playwright/test';

test('the placeholder renders', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/');

  await expect(page).toHaveTitle('Nodots Agent Fleet');
  await expect(page.getByRole('heading', { name: 'Nodots Agent Fleet', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
