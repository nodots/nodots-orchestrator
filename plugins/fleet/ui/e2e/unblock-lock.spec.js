// UW.2 (#439): the cycle lock and a hold option, in the browser, on the unblock
// fixture fleet with the real VN3 BLOCKER.md (nodots-tms #738) parked in place
// of the N3.4 one. Its ask VN3-1 offers (a) "hold VN3 until the five merges
// land" and (b) "land the ratchet test now ...".
//
// - The hold plan: (a) previews the record alone, (b) record, unpark, rework.
// - A0.5b (#606): Apply waits by itself. A cycle takes the lock after the wizard
//   read it free (as on 2026-12-19 and again on 2026-12-31, when the daemon's
//   cycle started between Resume and the next apply). Apply is clicked once:
//   it exits 79, the step says "Waiting for <holder> to end" with Cancel, and
//   the same apply is sent again while the lock is held, writing nothing.
// - The cycle ends: with no second click the apply goes through, and the
//   decision is recorded once: one record, BLOCKER.md left in place.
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

test('VN3-1: the hold previews the record alone; under a held lock Apply is clicked once, waits, and records the decision once when the lock is freed', async ({ page }) => {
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

  // 2. A cycle takes the lock after the wizard read it free. Apply is enabled,
  //    and is clicked once: the apply exits 79 and the step waits.
  const startedAt = new Date().toISOString();
  writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, host: hostname(), bootId: bootId(), startedAt }));
  const holder = `cycle ${process.pid}@${hostname()} started ${startedAt}`;
  const before = remoteHead();
  const apply_ = ['unblock', 'apply', '--item', 'ask:VN3-1', '--option', 'a'];
  const applies = () => fleet.calls().filter(c => c.includes('--apply'));
  await expect(apply).toBeEnabled();
  await apply.click();
  // Apply runs in the background: the wizard moves to the next open step; this spec watches the ask.
  await wizard.getByRole('tab', { name: 'VN3-1', exact: true }).click();
  await expect(ask.getByText(`Waiting for ${holder} to end`)).toBeVisible({ timeout: 30_000 });
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(apply).toBeDisabled();
  await expect(ask.getByRole('radio', { name: /^\(b\) land the ratchet test now/ })).toBeDisabled();

  // 3. The lock stays held: the same apply is sent again by itself, and writes nothing.
  await expect.poll(() => applies().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await expect(ask.getByText(`Waiting for ${holder} to end`)).toBeVisible();
  expect(fleet.comments('acme/host#1')).toEqual([]);
  expect(existsSync(join(fleet.fx, 'worktrees', 'api-n3-4', CELL))).toBe(true);
  expect(remoteHead()).toBe(before);

  // 4. The cycle ends: the apply goes through with no second click.
  rmSync(lockFile());
  await expect(ask.getByText('Applied: record.')).toBeVisible({ timeout: 30_000 });
  await expect(ask.getByText(/^Waiting for /)).toHaveCount(0);
  await expect(ask.getByRole('button', { name: 'Cancel' })).toHaveCount(0);

  // The decision is recorded once; BLOCKER.md and the branch are as they were.
  expect(fleet.comments('acme/host#1')).toEqual([expect.stringMatching(/^VN3-1 decided \(coordinator coordinator, [0-9-]+\): hold VN3 until the five merges land\.$/)]);
  expect(existsSync(join(fleet.fx, 'worktrees', 'api-n3-4', CELL))).toBe(true);
  expect(remoteHead()).toBe(before);
  // Three previews, then the one apply, sent until it went through (the unit
  // test proves that nothing is sent after it).
  const calls = fleet.calls();
  expect(calls.slice(0, 3)).toEqual([apply_, ['unblock', 'apply', '--item', 'ask:VN3-1', '--option', 'b'], apply_]);
  expect(calls.length).toBeGreaterThanOrEqual(5);
  for (const c of calls.slice(3)) expect(c).toEqual([...apply_, '--apply']);
  expect(errors).toEqual([]);
});
