// The UI's state in the URL fragment: #view=cycles&fleet=<id>&nav=rail&closed=1.
// A refresh, or a copied link, opens the same place.
//
// The fragment is URLSearchParams. A view or fleet change is a history entry
// (pushState), so Back and Forward move between them; a toggle replaces the
// current entry (replaceState), and a parameter named to keepOnHistory keeps
// its value across Back and Forward. Back, Forward and a same-document hash
// change (popstate, hashchange) are heard by every subscriber.
//
// token: api.js moves the session token out of the fragment once, when it
// loads. A later same-document navigation to the printed URL leaves it there
// again, so this module never reads token, and drops it from every hash it
// writes.
import { useCallback, useMemo, useSyncExternalStore } from 'react';

const TOKEN = 'token';

const parse = hash => new URLSearchParams(hash.replace(/^#/, ''));

// readParams(hash?) -> { name: value } of every parameter but token.
export function readParams(hash = window.location.hash) {
  const params = parse(hash);
  params.delete(TOKEN);
  return Object.fromEntries(params);
}

const listeners = new Set();
// Parameters Back and Forward leave as they are (keepOnHistory).
const kept = new Set();
// The hash as last written or heard: on popstate, the kept parameters' values
// before Back or Forward.
let known = '';

// keepOnHistory(...names) — Back and Forward leave these parameters as they
// are: a toggle is a setting, not a place.
export function keepOnHistory(...names) {
  for (const name of names) kept.add(name);
}

// subscribe(listener) -> unsubscribe. The listener is called after a write,
// and on popstate and hashchange.
export function subscribe(listener) {
  if (listeners.size === 0) {
    known = window.location.hash;
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', notify);
    }
  };
}

function notify() {
  known = window.location.hash;
  for (const listener of [...listeners]) listener();
}

// Back or Forward: the entry it restores takes the kept parameters' values
// from before, in place.
function onPopState() {
  const before = parse(known);
  const params = parse(window.location.hash);
  for (const name of kept) {
    if (before.has(name)) params.set(name, before.get(name));
    else params.delete(name);
  }
  replace(params);
  notify();
}

// write(params, push) -> whether the hash was written: params, token dropped,
// as a new entry (push) or in place, unless the hash already is that.
function write(params, push) {
  params.delete(TOKEN);
  const rest = params.toString();
  const hash = rest ? `#${rest}` : '';
  if (hash === window.location.hash) return false;
  const target = `${window.location.pathname}${window.location.search}${hash}`;
  if (push) window.history.pushState(window.history.state, '', target);
  else window.history.replaceState(window.history.state, '', target);
  return true;
}
const replace = params => write(params, false);

// writeParams(updates, { push }) — set each named parameter; null or undefined
// removes it. Other parameters are kept, token is dropped. push: a new history
// entry; else the current one is replaced. A write that changes nothing is not
// made.
export function writeParams(updates, { push = false } = {}) {
  const params = parse(window.location.hash);
  for (const [name, value] of Object.entries(updates)) {
    if (value === null || value === undefined) params.delete(name);
    else params.set(name, String(value));
  }
  if (write(params, push)) notify();
}

const snapshot = () => window.location.hash;

// useUrlParams() -> [params, setParams]: the fragment's parameters (no token),
// re-read on every write, Back, Forward and hash change; setParams is
// writeParams.
export function useUrlParams() {
  const hash = useSyncExternalStore(subscribe, snapshot);
  const params = useMemo(() => readParams(hash), [hash]);
  const setParams = useCallback((updates, options) => writeParams(updates, options), []);
  return [params, setParams];
}
