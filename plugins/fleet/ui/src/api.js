// The one API client every view uses.
//
// The session token arrives once, in the fragment of the URL fleet-ui prints
// (#token=<hex>). When this module loads it moves the token into sessionStorage
// and takes it out of the address bar, so it is not left in history, a
// bookmark, or a screenshot. Every call sends it as Authorization: Bearer.
//
// One fetch per call, no retry: a failure rejects with an ApiError naming the
// request and the status. A 401 rejects with EXPIRED, the message the shell
// shows the person, because the cure is to open the printed URL again.

const STORAGE_KEY = 'fleet-ui.token';

export const EXPIRED = 'session expired: open the URL fleet-ui printed';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function captureToken() {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  if (!params.has('token')) return;
  const token = params.get('token');
  params.delete('token');
  if (token) sessionStorage.setItem(STORAGE_KEY, token);
  const rest = params.toString();
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ''}`);
}
captureToken();

async function request(method, path, body, withBody) {
  // Only this server's API gets the token.
  if (typeof path !== 'string' || !path.startsWith('/api/')) {
    throw new ApiError(0, `${method} ${path}: path must start with /api/`);
  }
  const token = sessionStorage.getItem(STORAGE_KEY);
  if (!token) throw new ApiError(401, EXPIRED);

  const headers = { Authorization: `Bearer ${token}` };
  const init = { method, headers };
  if (withBody) {
    headers['Content-Type'] = 'application/json';
    if (body !== undefined) init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  if (res.status === 401) throw new ApiError(401, EXPIRED);

  const text = await res.text();
  let data;
  let parsed = true;
  try { data = JSON.parse(text); } catch { parsed = false; }
  if (!res.ok) {
    const detail = (parsed && data && typeof data.error === 'string' && data.error) || text.trim() || res.statusText;
    throw new ApiError(res.status, `${method} ${path}: ${res.status} ${detail}`);
  }
  if (!parsed) throw new ApiError(res.status, `${method} ${path}: ${res.status} response is not JSON`);
  return data;
}

// get(path) -> the response's JSON.
export function get(path) {
  return request('GET', path, undefined, false);
}

// send(method, path, body) -> the response's JSON. The body is sent as JSON with
// Content-Type: application/json, which the server requires of every non-GET.
export function send(method, path, body) {
  return request(method, path, body, true);
}

// The fleet commands the UI runs, one route each (U2.1, src/ui/routes/actions.js).
// merge, rerun-checks and send-back are the Now view's PR actions (A1.1, A1.2):
// their body is { issue, head }, and send-back's adds { note }.
export const ACTIONS = ['dry-run', 'cycle', 'resume', 'close-check', 'close', 'reopen', 'merge', 'rerun-checks', 'send-back'];

// runAction(fleetId, action, body) -> the run's result:
// { args, exit, signal, timedOut, truncated, cycleId?, report, stdoutTail, stderrTail, logError? }.
// Resume's and reopen's body is { reason }; close's { force, reason }; the others send {}.
export function runAction(fleetId, action, body = {}) {
  if (!ACTIONS.includes(action)) return Promise.reject(new ApiError(0, `no action route "${action}"`));
  return send('POST', `/api/fleets/${encodeURIComponent(fleetId)}/actions/${action}`, body);
}

// The reads of the Now view (A0.5) that are of every fleet at once.
// getInbox() -> { items, fleets }: every open exception (src/ui/routes/inbox.js).
export function getInbox() {
  return get('/api/inbox');
}

// getActivity(since) -> { events, fleets }: what happened since a time in
// milliseconds (src/ui/routes/activity.js). A since that is not a time rejects:
// the route's own default window is never asked for in its place.
export function getActivity(since) {
  if (typeof since !== 'number' || !Number.isFinite(since)) return Promise.reject(new ApiError(0, `getActivity: since must be a time in milliseconds, got ${JSON.stringify(since)}`));
  return get(`/api/activity?since=${encodeURIComponent(new Date(since).toISOString())}`);
}

// The unblock wizard (UW, src/ui/routes/unblock.js).
// getUnblock(fleetId) -> { fleet, readOnly, reason?, items }.
export function getUnblock(fleetId) {
  return get(`/api/fleets/${encodeURIComponent(fleetId)}/unblock`);
}

// runUnblock(fleetId, 'preview' | 'apply', { item, option, note }) -> the run's
// result, the command's JSON report in report.
export function runUnblock(fleetId, kind, body) {
  if (kind !== 'preview' && kind !== 'apply') return Promise.reject(new ApiError(0, `no unblock route "${kind}"`));
  return send('POST', `/api/fleets/${encodeURIComponent(fleetId)}/unblock/${kind}`, body);
}
