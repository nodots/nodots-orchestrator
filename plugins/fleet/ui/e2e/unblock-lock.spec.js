// UW.2 (#439): the cycle lock and a hold option, in the browser, on the unblock
// fixture fleet with the real VN3 BLOCKER.md (nodots-tms #738) parked in place
// of the N3.4 one. Its ask VN3-1 offers (a) "hold VN3 until the five merges
// land" and (b) "land the ratchet test now ...".
//
// - The hold plan: (a) previews the record alone, (b) record, unpark, rework.
// - #628: a hold does not wait for the cycle lock. A cycle takes the lock after
//   the wizard read it free; the hold (a) is clicked once and is applied at
//   once, the decision recorded once, BLOCKER.md left in place. (The waiting
//   of an apply that the lock refuses is proved in test/unblock-wizard.test.jsx.)
//
// Nothing is faked: the wizard's own 5 s timer sends the apply again, and the
// lock file names this test process (alive, this host and boot), as a running
// cycle's does.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { BRANCH, startUnblockFleet } from './unblock-fleet.js';

const CELL = join('.agentic', 'cells', BRANCH, 'BLOCKER.md');

let fleet = null;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  fleet = await startUnblockFleet({ blocker: 'test-vn3-gate.md' });
});

test.afterAll(async () => {
  if (fleet) await fleet.stop();
});

const lockFile = () => join(fleet.fx, 'state', 'cycle.lock');
// The boot id as the lock's reader computes it: Linux boot_id, macOS kern.boottime.
const { bootId } = createRequire(import.meta.url)('../../src/store.js');
const remoteHead = () => execFileSync('git', ['--git-dir', join(fleet.fx, 'remote.git'), 'rev-parse', BRANCH], { encoding: 'utf8' }).trim();

test('VN3-1: the hold previews the record alone; under a held lock the hold is applied at once and records the decision once', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(`${fleet.url}&view=board`);
  await page.getByRole('banner').getByRole('button', { name: 'Unblock (3 blocked)' }).click();
  const wizard = page.getByRole('dialog', { name: 'Unblock fleet' });
  await expect(wizard.getByRole('tab').first()).toHaveAccessibleName('VN3-1');
  const ask = page.getByRole('tabpanel', { name: 'VN3-1' });
  const preview = wizard.getByRole('button', { name: 'Preview' });
  const apply = wizard.getByRole('button', { name: 'Apply' });
  const plan = ask.getByRole('list', { name: 'Plan' });

  // 1. The hold plan: (a) is the record alone; (b) records, unparks and posts REWORK.
  await expect(ask.getByRole('radio', { name: '(a) hold VN3 until the five merges land (recommended)' })).toBeChecked();
  await preview.click();
  await expect(plan.getByRole('listitem')).toHaveText([/^record: comment on acme\/host#1: VN3-1 decided \(coordinator coordinator, [0-9-]+\): hold VN3 until the five merges land\.$/]);
  await ask.getByRole('radio', { name: /^\(b\) land the ratchet test now/ }).check();
  await preview.click();
  await expect(plan.getByRole('listitem')).toHaveText([/^record: /, /^unpark: git rm .*BLOCKER\.md, commit it alone, plain push$/, /^rework: comment on acme\/api#40: /]);
  await ask.getByRole('radio', { name: /^\(a\) hold VN3/ }).check();
  await preview.click();
  await expect(plan.getByRole('listitem')).toHaveCount(1);
  await expect(apply).toBeEnabled();

  // 2. A cycle takes the lock after the wizard read it free. The hold (a) is
  //    saved without waiting for it (#628): one click, applied, one comment.
  const startedAt = new Date().toISOString();
  writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, host: hostname(), bootId: bootId(), startedAt }));
  const before = remoteHead();
  const applies = () => fleet.calls().filter(c => c.includes('--apply'));
  await expect(apply).toBeEnabled();
  await page.getByRole('dialog', { name: 'Unblock fleet' }).getByRole('tab', { name: 'VN3-1', exact: true }).click();
  await expect(ask.getByText(/A hold is saved without waiting for it\.$/)).toBeVisible({ timeout: 30_000 });
  await apply.click();
  // Apply runs in the background: the wizard moves to the next open step; this spec watches the ask.
  await wizard.getByRole('tab', { name: 'VN3-1', exact: true }).click();
  await expect(ask.getByText('Applied: record.')).toBeVisible({ timeout: 30_000 });
  await expect(ask.getByText(/^Waiting for /)).toHaveCount(0);
  expect(applies()).toEqual([['unblock', 'apply', '--item', 'ask:VN3-1', '--option', 'a', '--apply']]);
  expect(existsSync(lockFile())).toBe(true);

  // 3. The decision is recorded once; BLOCKER.md and the branch are as they were.
  expect(fleet.comments('acme/host#1')).toEqual([expect.stringMatching(/^VN3-1 decided \(coordinator coordinator, [0-9-]+\): hold VN3 until the five merges land\.$/)]);
  expect(existsSync(join(fleet.fx, 'worktrees', 'api-n3-4', CELL))).toBe(true);
  expect(remoteHead()).toBe(before);
  rmSync(lockFile());
  expect(errors).toEqual([]);
});
