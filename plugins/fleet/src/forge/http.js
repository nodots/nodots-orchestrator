'use strict';

/*
 * Synchronous HTTP for the forge clients. The Tracker's methods are
 * synchronous (they ran gh through spawnSync), so a REST call runs the same
 * way: one child node process per request, sending it with fetch. The request,
 * the token included, goes to the child on stdin, never in its argv or its
 * environment, so `ps` does not show it. The child prints one JSON line:
 * { status, headers, body } or { error }.
 *
 * request({ method, url, token, body, timeoutMs }) ->
 *   { status, headers, text, json, error }
 * Never throws. A request that cannot be sent, or a child that times out,
 * has status null and an error string.
 */

const { spawnSync } = require('child_process');

// The same limit exec.js gives a gh call.
const DEFAULT_TIMEOUT_MS = 120000;

const CHILD = `
let s = '';
process.stdin.on('data', d => { s += d; }).on('end', async () => {
  const q = JSON.parse(s);
  const headers = { Accept: 'application/json' };
  if (q.token) headers.Authorization = 'token ' + q.token;
  if (q.body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const r = await fetch(q.url, { method: q.method, headers, body: q.body === undefined ? undefined : JSON.stringify(q.body), redirect: 'error' });
    const out = {};
    r.headers.forEach((v, k) => { out[k] = v; });
    process.stdout.write(JSON.stringify({ status: r.status, headers: out, body: await r.text() }));
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: (e.cause && e.cause.message) || e.message }));
  }
});
`;

function request({ method = 'GET', url, token, body, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const r = spawnSync(process.execPath, ['-e', CHILD], {
    input: JSON.stringify({ method, url, token, body }),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const fail = error => ({ status: null, headers: {}, text: '', json: null, error });
  if (r.error) return fail(r.error.code === 'ETIMEDOUT' ? `${method} ${url} timed out after ${timeoutMs}ms` : r.error.message);
  let out;
  try { out = JSON.parse(r.stdout); } catch { return fail(`${method} ${url}: no answer (${(r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`})`); }
  if (out.error) return fail(`${method} ${url}: ${out.error}`);
  let json = null;
  try { json = out.body ? JSON.parse(out.body) : null; } catch { /* not JSON */ }
  return { status: out.status, headers: out.headers || {}, text: out.body || '', json, error: null };
}

module.exports = { request, DEFAULT_TIMEOUT_MS };
