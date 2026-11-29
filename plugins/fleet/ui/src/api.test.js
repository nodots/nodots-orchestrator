import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const KEY = 'fleet-ui.token';
const TOKEN = 'a'.repeat(64);

// api.js reads the token when it loads, so each test loads a fresh copy after
// setting the address bar it should see.
async function load(url) {
  window.history.replaceState(null, '', url);
  vi.resetModules();
  return import('./api.js');
}

function reply(status, body) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

let fetchMock;
beforeEach(() => {
  sessionStorage.clear();
  fetchMock = vi.fn(async () => reply(200, { ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

test('the token leaves the address bar on load and goes to sessionStorage', async () => {
  await load(`/?x=1#token=${TOKEN}`);
  expect(window.location.hash).toBe('');
  expect(window.location.href).not.toContain(TOKEN);
  expect(window.location.search).toBe('?x=1');
  expect(sessionStorage.getItem(KEY)).toBe(TOKEN);
});

test('other fragment parameters stay in the address bar', async () => {
  await load(`/#token=${TOKEN}&view=board`);
  expect(window.location.hash).toBe('#view=board');
  expect(sessionStorage.getItem(KEY)).toBe(TOKEN);
});

test('a reload with no token in the hash keeps the stored token', async () => {
  await load(`/#token=${TOKEN}`);
  const api = await load('/');
  await api.get('/api/health');
  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
});

test('get sends Authorization: Bearer on every call, one fetch per call', async () => {
  const api = await load(`/#token=${TOKEN}`);
  await api.get('/api/fleets');
  await api.get('/api/fleets/f/packages');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const [path, init] of fetchMock.mock.calls) {
    expect(path).toMatch(/^\/api\//);
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  }
});

test('get resolves the parsed JSON body', async () => {
  fetchMock.mockResolvedValueOnce(reply(200, { fleets: [{ id: 'f' }] }));
  const api = await load(`/#token=${TOKEN}`);
  await expect(api.get('/api/fleets')).resolves.toEqual({ fleets: [{ id: 'f' }] });
});

test('send posts a JSON body with Content-Type: application/json and the token', async () => {
  const api = await load(`/#token=${TOKEN}`);
  await api.send('POST', '/api/fleets/f/cycle', { dryRun: true });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [path, init] = fetchMock.mock.calls[0];
  expect(path).toBe('/api/fleets/f/cycle');
  expect(init.method).toBe('POST');
  expect(init.headers['Content-Type']).toBe('application/json');
  expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  expect(JSON.parse(init.body)).toEqual({ dryRun: true });
});

test('a 401 rejects with the expired-session message', async () => {
  fetchMock.mockResolvedValueOnce(reply(401, { error: 'unauthorized' }));
  const api = await load(`/#token=${TOKEN}`);
  const err = await api.get('/api/fleets').catch(e => e);
  expect(err).toBeInstanceOf(api.ApiError);
  expect(err.status).toBe(401);
  expect(err.message).toBe('session expired: open the URL fleet-ui printed');
  expect(api.EXPIRED).toBe('session expired: open the URL fleet-ui printed');
});

test('no stored token rejects with the expired-session message and sends nothing', async () => {
  const api = await load('/');
  await expect(api.get('/api/fleets')).rejects.toThrow('session expired: open the URL fleet-ui printed');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('another error status rejects with the status and the server error, and is not retried', async () => {
  fetchMock.mockResolvedValue(reply(502, { error: 'issue list for acme/host failed: boom' }));
  const api = await load(`/#token=${TOKEN}`);
  const err = await api.get('/api/fleets/f/packages').catch(e => e);
  expect(err.status).toBe(502);
  expect(err.message).toBe('GET /api/fleets/f/packages: 502 issue list for acme/host failed: boom');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('a network failure rejects and is not retried', async () => {
  fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
  const api = await load(`/#token=${TOKEN}`);
  await expect(api.get('/api/fleets')).rejects.toThrow('Failed to fetch');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('a 200 that is not JSON rejects', async () => {
  fetchMock.mockResolvedValueOnce(reply(200, '<html>'));
  const api = await load(`/#token=${TOKEN}`);
  await expect(api.get('/api/fleets')).rejects.toThrow('GET /api/fleets: 200 response is not JSON');
});

test('a path outside /api/ is refused, so the token goes nowhere else', async () => {
  const api = await load(`/#token=${TOKEN}`);
  await expect(api.get('https://example.invalid/api/x')).rejects.toThrow(/must start with \/api\//);
  await expect(api.send('POST', '//evil/api/x', {})).rejects.toThrow(/must start with \/api\//);
  expect(fetchMock).not.toHaveBeenCalled();
});
