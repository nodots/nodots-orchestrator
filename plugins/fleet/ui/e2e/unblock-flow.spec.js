// UW.1 (#433): the unblock wizard at 1512x900 (a MacBook Pro 14") on the
// unblock fixture fleet, latched as `fleet cycle` leaves it, with no latched
// alarm in the newest cycle record (the live case). Preview and Apply are in
// the viewport on every item step without scrolling; Next on a step that is
// not applied asks first and labels it skipped; the latch is the first item
// and applying Resume runs `fleet resume`; Run cycle is disabled while nothing
// is applied; a lane re-cut option previews a manual step linked to the issue.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { startUnblockFleet } from './unblock-fleet.js';

const LATCH = { at: '2026-12-18T08:00:00.000Z', streak: 3, reason: '3 consecutive cycles without movement' };

let fleet = null;

test.use({ viewport: { width: 1512, height: 900 } });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  fleet = await startUnblockFleet({ latched: LATCH });
});

test.afterAll(async () => {
  if (fleet) await fleet.stop();
});

const state = () => JSON.parse(readFileSync(join(fleet.fx, 'state', 'state.json'), 'utf8'));

test('latched fleet at 1512x900: Apply in reach, unapplied steps confirmed and skipped, resume first, no Run cycle with nothing applied', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(`${fleet.url}&view=board`);
  await page.getByRole('banner').getByRole('button', { name: 'Unblock (4 blocked)' }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  const names = ['latched', 'N3.4-a', 'P2.2 escalation-cap', 'P2.3 held', 'Run cycle'];
  await expect(wizard.getByRole('tab')).toHaveCount(names.length);
  for (const [i, name] of names.entries()) await expect(wizard.getByRole('tab').nth(i)).toHaveAccessibleName(name);

  // Run cycle with nothing applied: disabled, with the reason.
  await wizard.getByRole('tab', { name: 'Run cycle' }).click();
  let last = page.getByRole('tabpanel', { name: 'Run cycle' });
  await expect(last.getByText('0 of 4 items applied.')).toBeVisible();
  await expect(last.getByText('Nothing is applied: a cycle now would meet the same blocks.')).toBeVisible();
  await expect(last.getByRole('button', { name: 'Run cycle' })).toBeDisabled();

  const preview = wizard.getByRole('button', { name: 'Preview' });
  const apply = wizard.getByRole('button', { name: 'Apply' });
  const next = wizard.getByRole('button', { name: 'Next' });
  const inReach = async () => {
    await expect(preview).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
  };
  const confirmSkip = async (id, answer) => {
    await next.click();
    const confirm = page.getByRole('dialog', { name: 'Continue without applying?' });
    await expect(confirm.getByText(`${id} is not applied; continue without applying?`)).toBeVisible();
    await confirm.getByRole('button', { name: answer }).click();
    await expect(confirm).toBeHidden();
  };

  // 1. The latch, first: Next asks; Stay keeps the step. Resume with a note.
  await wizard.getByRole('tab', { name: 'latched' }).click();
  const latch = page.getByRole('tabpanel', { name: 'latched' });
  await expect(latch.getByText('Fleet latched')).toBeVisible();
  await expect(latch.getByRole('radio', { name: 'Resume (recommended)' })).toBeChecked();
  await inReach();
  await confirmSkip('latched', 'Stay');
  await expect(latch).toBeVisible();
  await latch.getByRole('textbox', { name: 'Note (required)' }).fill('N3.4 decided; work can move');
  await preview.click();
  await expect(latch.getByRole('list', { name: 'Plan' }).getByRole('listitem')).toHaveText([/^record: comment on acme\/host#1: latched decided/, 'resume: fleet resume --reason "N3.4 decided; work can move"']);
  await apply.click();
  // Apply runs in the background: the wizard moves to the next open step, and the latch's result is read on its own.
  await wizard.getByRole('tab', { name: 'latched', exact: true }).click();
  await expect(latch.getByText('Applied: record, resume.')).toBeVisible({ timeout: 30_000 });
  expect(state().latched).toBeNull();
  expect(state().resumes.at(-1).reason).toBe('N3.4 decided; work can move');

  // Applied: Next moves on without asking.
  await next.click();
  await expect(page.getByRole('dialog', { name: 'Continue without applying?' })).toHaveCount(0);

  // 2. The parked ask: in reach; skipped.
  await expect(page.getByRole('tabpanel', { name: 'N3.4-a' })).toBeVisible();
  await inReach();
  await confirmSkip('N3.4-a', 'Continue');
  await expect(wizard.getByRole('tab', { name: 'N3.4-a' }).getByText('skipped')).toBeVisible();

  // 3. The escalation-cap: the re-cut option previews a manual step linked to the issue; skipped.
  const cap = page.getByRole('tabpanel', { name: 'P2.2 escalation-cap' });
  await expect(cap).toBeVisible();
  await inReach();
  await preview.click();
  const plan = cap.getByRole('list', { name: 'Plan' });
  await expect(plan.getByRole('listitem')).toHaveText([/^record: /, /^manual: re-cut the lane in #5's `### SCOPE\.json` before the next cycle; this wizard does not edit issue bodies/]);
  await expect(plan.getByRole('link', { name: '#5' })).toHaveAttribute('href', 'https://github.com/acme/host/issues/5');
  await confirmSkip('P2.2 escalation-cap', 'Continue');

  // 4. The held package: in reach; skipped.
  await expect(page.getByRole('tabpanel', { name: 'P2.3 held' })).toBeVisible();
  await inReach();
  await confirmSkip('P2.3 held', 'Continue');

  // Run cycle: the latch resumed, one item applied, enabled.
  last = page.getByRole('tabpanel', { name: 'Run cycle' });
  await expect(last.getByText('1 of 4 items applied.')).toBeVisible();
  await expect(last.getByText('the fleet is latched; resume it first')).toHaveCount(0);
  await expect(last.getByRole('button', { name: 'Run cycle' })).toBeEnabled();

  expect(fleet.calls()).toEqual([
    ['unblock', 'apply', '--item', 'latched', '--option', 'resume', '--note', 'N3.4 decided; work can move'],
    ['unblock', 'apply', '--item', 'latched', '--option', 'resume', '--note', 'N3.4 decided; work can move', '--apply'],
    ['unblock', 'apply', '--item', 'alarm:escalation-cap#5', '--option', 'recut'],
  ]);
  expect(errors).toEqual([]);
});
