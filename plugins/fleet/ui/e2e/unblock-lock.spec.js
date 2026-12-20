// UW.2 (#439): the cycle lock and a hold option, in the browser, on the unblock
// fixture fleet with the real VN3 BLOCKER.md (nodots-tms #738) parked in place
// of the N3.4 one. Its ask VN3-1 offers (a) "hold VN3 until the five merges
// land" and (b) "land the ratchet test now ...".
//
// - The hold plan: (a) previews the record alone, (b) record, unpark, rework.
// - A cycle takes the lock after the wizard read it free (as on 2026-12-19,
//   when the daemon's cycle started between Resume and the apply): Apply exits
//   79, the step names the holder, says nothing was written, and offers Retry,
//   disabled while the lock is held.
// - While the packages poll reads the lock held, Apply is disabled with the
//   holder named on every step; when it reads it free, Apply and Retry are
//   enabled, and Retry applies the hold: one record, BLOCKER.md left in place.
//
// The page's clock is Playwright's, so the 30 s packages poll is fast-forwarded,
// not waited for. The lock file names this test process (alive, this host and
// boot), as a running cycle's does.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { BRANCH, startUnblockFleet } from './unblock-fleet.js';

const CELL = join('.agentic', 'cells', BRANCH, 'BLOCKER.md');
const POLL = '00:31';   // past App's REFRESH_MS (30 s)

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

test('VN3-1: the hold previews the record alone; a 79 refusal names the holder and offers Retry; Apply waits for the lock', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.clock.install();

  await page.goto(fleet.url);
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

  // 2. A cycle takes the lock after the wizard read it free: Apply is refused with 79.
  const startedAt = new Date().toISOString();
  writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, host: hostname(), bootId: bootId(), startedAt }));
  const holder = `cycle ${process.pid}@${hostname()} started ${startedAt} still holds the lock`;
  const before = remoteHead();
  await apply.click();
  await expect(ask.getByText(`Not applied: ${holder}; nothing written.`)).toBeVisible({ timeout: 30_000 });
  const retry = ask.getByRole('button', { name: 'Retry' });
  await expect(retry).toBeDisabled();
  await expect(apply).toBeDisabled();
  await expect(ask.getByText(`Apply waits: ${holder}. It is enabled again when the lock is free.`)).toBeVisible();
  expect(fleet.comments('acme/host#1')).toEqual([]);
  expect(existsSync(join(fleet.fx, 'worktrees', 'api-n3-4', CELL))).toBe(true);
  expect(remoteHead()).toBe(before);

  // 3. The packages poll reads the lock held: Apply waits on every step, the holder named.
  await page.clock.fastForward(POLL);
  await wizard.getByRole('tab', { name: 'P2.3 held' }).click();
  const held = page.getByRole('tabpanel', { name: 'P2.3 held' });
  await preview.click();
  await expect(held.getByRole('list', { name: 'Plan' })).toBeVisible();
  await expect(held.getByText(`Apply waits: ${holder}. It is enabled again when the lock is free.`)).toBeVisible();
  await expect(apply).toBeDisabled();

  // 4. The cycle ends: the next poll reads the lock free; Apply and Retry are enabled.
  rmSync(lockFile());
  await page.clock.fastForward(POLL);
  await expect(held.getByText(/^Apply waits: /)).toHaveCount(0, { timeout: 30_000 });
  await expect(apply).toBeEnabled();
  await wizard.getByRole('tab', { name: 'VN3-1' }).click();
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(ask.getByText('Applied: record.')).toBeVisible({ timeout: 30_000 });
  await expect(ask.getByText(/^Not applied: /)).toHaveCount(0);

  // The hold wrote one record and left BLOCKER.md and the branch as they were.
  expect(fleet.comments('acme/host#1')).toEqual([expect.stringMatching(/^VN3-1 decided \(coordinator coordinator, [0-9-]+\): hold VN3 until the five merges land\.$/)]);
  expect(existsSync(join(fleet.fx, 'worktrees', 'api-n3-4', CELL))).toBe(true);
  expect(remoteHead()).toBe(before);
  const apply_ = ['unblock', 'apply', '--item', 'ask:VN3-1', '--option', 'a'];
  expect(fleet.calls()).toEqual([
    apply_,
    ['unblock', 'apply', '--item', 'ask:VN3-1', '--option', 'b'],
    apply_,
    [...apply_, '--apply'],
    ['unblock', 'apply', '--item', 'held:6', '--option', 'hold'],
    [...apply_, '--apply'],
  ]);
  expect(errors).toEqual([]);
});
