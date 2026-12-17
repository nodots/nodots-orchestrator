/* global window, PopStateEvent, HashChangeEvent, URLSearchParams */
import { afterEach, expect, test, vi } from 'vitest';
import { keepOnHistory, readParams, subscribe, writeParams } from '../src/urlState.js';

// B0.8: the shell's state lives in the URL fragment. urlState reads and writes
// named parameters there, never reads the session token, and drops it from
// every hash it writes.

const setHash = hash => window.history.replaceState(null, '', `${window.location.pathname}${hash}`);

afterEach(() => setHash(''));

test('reading ignores token', () => {
  setHash('#token=abc&view=cycles&nav=rail');
  expect(readParams()).toEqual({ view: 'cycles', nav: 'rail' });
});

test('an empty hash reads as no parameters', () => {
  setHash('');
  expect(readParams()).toEqual({});
});

test('a write drops token, keeps the other parameters, and sets the new one', () => {
  setHash('#token=abc&view=cycles&board=x');
  writeParams({ nav: 'rail' });
  expect(window.location.hash).toBe('#view=cycles&board=x&nav=rail');
  expect(new URLSearchParams(window.location.hash.slice(1)).has('token')).toBe(false);
});

test('a null or undefined value removes the parameter; none left leaves no fragment', () => {
  setHash('#view=cycles&nav=rail');
  writeParams({ nav: null });
  expect(window.location.hash).toBe('#view=cycles');
  writeParams({ view: undefined });
  expect(window.location.hash).toBe('');
  expect(window.location.href.endsWith('#')).toBe(false);
});

test('push adds a history entry; replace does not', () => {
  setHash('#view=board');
  const before = window.history.length;
  writeParams({ nav: 'rail' });
  expect(window.history.length).toBe(before);
  writeParams({ view: 'cycles' }, { push: true });
  expect(window.history.length).toBe(before + 1);
  expect(window.location.hash).toBe('#view=cycles&nav=rail');
});

test('a write that changes nothing adds no entry and tells no one', () => {
  setHash('#view=cycles');
  const seen = vi.fn();
  const off = subscribe(seen);
  const before = window.history.length;
  writeParams({ view: 'cycles' }, { push: true });
  expect(window.history.length).toBe(before);
  expect(seen).not.toHaveBeenCalled();
  off();
});

test('a write that only drops token is still written', () => {
  setHash('#token=abc&view=cycles');
  writeParams({ view: 'cycles' });
  expect(window.location.hash).toBe('#view=cycles');
});

test('subscribers hear a write, popstate and hashchange; unsubscribed, they hear nothing', () => {
  const seen = vi.fn();
  const off = subscribe(seen);
  writeParams({ view: 'alarms' }, { push: true });
  expect(seen).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(seen).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  expect(seen).toHaveBeenCalledTimes(3);
  off();
  writeParams({ view: 'board' }, { push: true });
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(seen).toHaveBeenCalledTimes(3);
});

test('Back and Forward leave a kept parameter as it is, and move the others', async () => {
  keepOnHistory('kept');
  setHash('#view=a');
  const seen = vi.fn();
  const off = subscribe(seen);
  writeParams({ view: 'b' }, { push: true });
  writeParams({ kept: '1' });
  const popped = () => new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
  let p = popped();
  window.history.back();
  await p;
  expect(window.location.hash).toBe('#view=a&kept=1');
  writeParams({ kept: null });
  p = popped();
  window.history.forward();
  await p;
  expect(window.location.hash).toBe('#view=b');
  off();
});
