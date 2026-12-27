import { expect, test } from 'vitest';
import { localTime, relativeTime } from '../src/time.js';

// A fixed clock: every relative text is against this instant.
const NOW = Date.parse('2026-11-28T12:00:00Z');
const ago = ms => new Date(NOW - ms).toISOString();
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const D = 24 * H;

test('relativeTime: under a minute is "just now"', () => {
  expect(relativeTime(ago(0), NOW)).toBe('just now');
  expect(relativeTime(ago(30 * S), NOW)).toBe('just now');
  expect(relativeTime(ago(59 * S), NOW)).toBe('just now');
});

test('relativeTime: minutes, hours and days, each rounded down', () => {
  expect(relativeTime(ago(MIN), NOW)).toBe('1 min ago');
  expect(relativeTime(ago(5 * MIN), NOW)).toBe('5 min ago');
  expect(relativeTime(ago(59 * MIN + 59 * S), NOW)).toBe('59 min ago');
  expect(relativeTime(ago(H), NOW)).toBe('1 h ago');
  expect(relativeTime(ago(3 * H), NOW)).toBe('3 h ago');
  expect(relativeTime(ago(3 * H + 59 * MIN), NOW)).toBe('3 h ago');
  expect(relativeTime(ago(23 * H + 59 * MIN), NOW)).toBe('23 h ago');
  expect(relativeTime(ago(D), NOW)).toBe('1 d ago');
  expect(relativeTime(ago(2 * D), NOW)).toBe('2 d ago');
  expect(relativeTime(ago(40 * D), NOW)).toBe('40 d ago');
});

test('relativeTime: takes a Date or a number, and a Date as the clock', () => {
  expect(relativeTime(new Date(NOW - 3 * H), NOW)).toBe('3 h ago');
  expect(relativeTime(NOW - 2 * D, new Date(NOW))).toBe('2 d ago');
});

test('relativeTime: a time ahead of the clock (a skewed clock) is "just now"', () => {
  expect(relativeTime(ago(-5 * MIN), NOW)).toBe('just now');
});

test('relativeTime and localTime: a time that does not parse is null, never a made-up time', () => {
  for (const bad of [null, undefined, '', 'not a time', NaN]) {
    expect(relativeTime(bad, NOW)).toBeNull();
    expect(localTime(bad)).toBeNull();
  }
  expect(relativeTime(ago(MIN), NaN)).toBeNull();
});

test('localTime: the date and time in a fixed locale and time zone', () => {
  const at = '2026-11-28T08:00:00Z';
  expect(localTime(at, { locale: 'en-GB', timeZone: 'Asia/Tokyo' })).toBe('28 Nov 2026, 17:00');
  expect(localTime(at, { locale: 'en-GB', timeZone: 'UTC' })).toBe('28 Nov 2026, 08:00');
  // The zone moves the date, too.
  expect(localTime('2026-11-28T02:00:00Z', { locale: 'en-GB', timeZone: 'America/New_York' })).toBe('27 Nov 2026, 21:00');
  expect(localTime(at, { locale: 'de-DE', timeZone: 'Europe/Berlin' })).toBe('28.11.2026, 09:00');
});

test('localTime: with no options, the runtime\'s own locale and time zone', () => {
  const at = '2026-11-28T08:00:00Z';
  const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
  expect(localTime(at)).toBe(expected);
});
