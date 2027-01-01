// A1.0b (#613): Apply runs in the background. On the unblock fixture fleet
// (tests/fixtures/ui-unblock/setup.sh), served by a real fleet-ui with the real
// `fleet unblock apply` behind it: Apply on the parked ask puts it in the queue
// and shows the next step at once; that step is previewed and applied; the
// stepper says what each step is; the applies are sent one at a time, in the
// order of the clicks, and the list is read again after each (a fleet command
// it is not: the recorder sees none of the reads).
import { test, expect } from '@playwright/test';
import { startUnblockFleet } from './unblock-fleet.js';

let fleet = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  fleet = await startUnblockFleet();
});

test.afterAll(async () => {
  if (fleet) await fleet.stop();
});

test('two applies in a row: the wizard moves on at once, the requests go out in order, and both steps end applied', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(`${fleet.url}&view=board`);
  await page.getByRole('banner').getByRole('button', { name: 'Unblock (3 blocked)' }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  const preview = wizard.getByRole('button', { name: 'Preview' });
  const apply = wizard.getByRole('button', { name: 'Apply' });
  const caption = name => wizard.getByRole('tab', { name, exact: true });

  // Step 1, the parked ask: Preview, then Apply. Step 2 is shown at once.
  await preview.click();
  await expect(page.getByRole('tabpanel', { name: 'N3.4-a' }).getByRole('list', { name: 'Plan' })).toBeVisible();
  await apply.click();
  const cap = page.getByRole('tabpanel', { name: 'P2.2 escalation-cap' });
  await expect(cap).toBeVisible();

  // Step 2 is previewed while the first apply runs, and applied.
  await preview.click();
  await expect(cap.getByRole('list', { name: 'Plan' })).toBeVisible();
  await apply.click();

  // Both end applied; the stepper says so.
  await expect(caption('N3.4-a').getByText('applied')).toBeVisible({ timeout: 60_000 });
  await expect(caption('P2.2 escalation-cap').getByText('applied')).toBeVisible({ timeout: 60_000 });

  // One apply at a time, in the order of the clicks.
  const applies = fleet.calls().filter(c => c.includes('--apply')).map(c => c[c.indexOf('--item') + 1]);
  expect(applies).toEqual(['ask:N3.4-a', 'alarm:escalation-cap#5']);
  expect(fleet.calls().filter(c => !c.includes('--apply')).map(c => c[c.indexOf('--item') + 1]).sort()).toEqual(['alarm:escalation-cap#5', 'ask:N3.4-a']);

  // The ask's result is kept on its step after the list was read again.
  await caption('N3.4-a').click();
  await expect(page.getByRole('tabpanel', { name: 'N3.4-a' }).getByText(/^Applied: /)).toBeVisible();
  expect(errors).toEqual([]);
});
