// UW.3 (#625): the wizard on a finished fleet, in the browser, on the unblock
// fixture fleet with every package merged and the fleet latched. The parked
// N3.4 package is merged, so its ask is no item; the latch is the one item,
// says all 4 packages are merged, and recommends Stay latched. Close fleet runs
// the close check (a dry close) first; after the close the wizard says the
// fleet is closed and Run cycle sends no cycle.
import { test, expect } from '@playwright/test';
import { startUnblockFleet } from './unblock-fleet.js';

let fleet = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  fleet = await startUnblockFleet({ merged: true, latched: { at: '2027-01-01T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' } });
});

test.afterAll(async () => {
  if (fleet) await fleet.stop();
});

test('a finished fleet: one item, Close fleet after its dry run, then no Run cycle', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(`${fleet.url}&view=board`);
  await page.getByRole('banner').getByRole('button', { name: 'Unblock (1 blocked)' }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  await expect(wizard.getByRole('tab').first()).toHaveAccessibleName('latched');
  await expect(wizard.getByRole('tab')).toHaveCount(2);
  const step = page.getByRole('tabpanel', { name: 'latched' });
  await expect(step.getByText(/^All 4 packages are merged: the fleet is finished\./)).toBeVisible();
  await expect(step.getByRole('radio', { name: 'Stay latched (recommended)' })).toBeChecked();

  await step.getByRole('button', { name: 'Close fleet' }).click();
  const close = page.getByRole('dialog', { name: 'Close fleet' });
  await expect(close.getByText(/^Close fleet fleet\? The final sync runs/)).toBeVisible();
  // The dry run came first, and nothing is closed yet.
  expect(fleet.calls().filter(a => a[0] === 'close')).toEqual([['close', '--force', '--reason', 'dry check from fleet-ui']]);
  await close.getByRole('button', { name: 'Close fleet' }).click();
  await expect(close.getByRole('region', { name: 'Result' })).toBeVisible();
  await close.getByRole('button', { name: 'Close' }).click();
  await expect(step.getByText('The fleet is closed.')).toBeVisible();
  await expect(step.getByRole('button', { name: 'Close fleet' })).toHaveCount(0);

  await wizard.getByRole('tab', { name: 'Run cycle' }).click();
  const final = page.getByRole('tabpanel', { name: 'Run cycle' });
  await expect(final.getByText('The fleet is closed: no cycle runs.')).toBeVisible();
  await expect(final.getByRole('button', { name: 'Run cycle' })).toHaveCount(0);
  expect(fleet.calls().filter(a => a[0] === 'cycle')).toEqual([]);
  expect(errors).toEqual([]);
});
