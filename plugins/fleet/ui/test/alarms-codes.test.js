import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ALARM_CODES, KINDS, entryOf, kindOf } from '../src/alarm-codes.js';

// Every code fleet raises through an alarm('<code>' call in plugins/fleet/src/*.js.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
function raisedCodes() {
  const codes = new Set();
  for (const name of readdirSync(srcDir).filter(n => n.endsWith('.js'))) {
    const text = readFileSync(join(srcDir, name), 'utf8');
    for (const m of text.matchAll(/\balarm\('([^']+)'/g)) codes.add(m[1]);
  }
  return [...codes].sort();
}

test('the source raises codes this test can find', () => {
  const codes = raisedCodes();
  expect(codes.length).toBeGreaterThan(30);
  expect(codes).toContain('latched');
  expect(codes).toContain('escalation-cap');
});

test('every code in an alarm() call has a table entry', () => {
  const missing = raisedCodes().filter(c => !Object.hasOwn(ALARM_CODES, c));
  expect(missing).toEqual([]);
});

test('every entry has a known kind, a meaning and what to do', () => {
  for (const [code, e] of Object.entries(ALARM_CODES)) {
    expect(Object.keys(KINDS), code).toContain(e.kind);
    expect(typeof e.meaning === 'string' && e.meaning.length > 0, `${code} meaning`).toBe(true);
    expect(typeof e.action === 'string' && e.action.length > 0, `${code} action`).toBe(true);
  }
});

test('the kinds the package names', () => {
  for (const c of ['latched', 'verify-not-reverted', 'worker-auth', 'config-invalid', 'fleet-closed']) expect(kindOf(c), c).toBe('halt');
  for (const c of ['escalation-cap', 'blocker-overdue', 'label-foreign-actor']) expect(kindOf(c), c).toBe('decision');
  const rest = Object.keys(ALARM_CODES).filter(c => !['latched', 'verify-not-reverted', 'worker-auth', 'config-invalid', 'fleet-closed', 'escalation-cap', 'blocker-overdue', 'label-foreign-actor'].includes(c));
  for (const c of rest) expect(kindOf(c), c).toBe('fix');
});

test('a code with no entry needs a fix and says it has no entry', () => {
  expect(kindOf('no-such-code')).toBe('fix');
  expect(entryOf('no-such-code')).toBeNull();
});
