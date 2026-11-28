'use strict';

/*
 * fleet-ui server: Node `http`, no dependency. The security boundary for every
 * action the UI takes (U-D1), so each request is checked in this order:
 *
 *   1. Host is 127.0.0.1:<port> or localhost:<port>, else 421 (DNS rebinding).
 *   2. A request other than GET (or HEAD) has Content-Type application/json and an Origin of
 *      http://127.0.0.1:<port> or http://localhost:<port>, else 403 (CSRF).
 *   3. /api/* carries Authorization: Bearer <token>, compared timing-safe, else 401.
 *   4. A request body over 64 KB is 413.
 *   5. /api/* goes to a route from routes/*.js; anything else is a static file
 *      from the dist root, which never resolves outside that root (404).
 *
 * Every response carries Cache-Control: no-store, X-Content-Type-Options:
 * nosniff and a Content-Security-Policy of default-src 'self'; frame-ancestors 'none'.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const BIND = '127.0.0.1';
const MAX_BODY = 64 * 1024;
const BUILD_CMD = 'npm --prefix plugins/fleet/ui run build';
const DEFAULT_DIST = path.resolve(__dirname, '..', '..', 'ui', 'dist');
const ROUTES_DIR = path.join(__dirname, 'routes');

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
};

// Status for a parser error, by Node's error code; any other code is a 400.
const CLIENT_ERRORS = {
  HPE_HEADER_OVERFLOW: [431, 'Request Header Fields Too Large'],
  ERR_HTTP_REQUEST_TIMEOUT: [408, 'Request Timeout'],
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Each routes/*.js exports an array of { method, path, handler }. A malformed
// or duplicate route is a startup error, never a route silently skipped.
function loadRoutes(dir = ROUTES_DIR) {
  const routes = [];
  const seen = new Set();
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort()) {
    const file = path.join(dir, name);
    const list = require(file);
    if (!Array.isArray(list)) throw new Error(`fleet-ui: ${file} must export an array of { method, path, handler }`);
    list.forEach((r, i) => {
      const where = `${file} route ${i}`;
      if (!r || typeof r.method !== 'string' || !/^[A-Z]+$/.test(r.method)) throw new Error(`fleet-ui: ${where}: method must be an upper-case HTTP method`);
      if (typeof r.path !== 'string' || !r.path.startsWith('/api/')) throw new Error(`fleet-ui: ${where}: path must start with /api/`);
      if (typeof r.handler !== 'function') throw new Error(`fleet-ui: ${where}: handler must be a function`);
      const key = `${r.method} ${r.path}`;
      if (seen.has(key)) throw new Error(`fleet-ui: ${where}: ${key} is defined twice`);
      seen.add(key);
      routes.push({ method: r.method, path: r.path, handler: r.handler });
    });
  }
  return routes;
}

function send(res, status, body, type = 'text/plain; charset=utf-8', extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': buf.length, ...extra });
  res.end(buf);
}
function sendJson(res, status, obj, extra) {
  send(res, status, JSON.stringify(obj) + '\n', 'application/json; charset=utf-8', extra);
}

function tokenMatches(header, token) {
  const m = /^Bearer ([^\s]+)$/.exec(header || '');
  if (!m) return false;
  const given = Buffer.from(m[1]);
  const want = Buffer.from(token);
  // The length is public (64 hex characters); only the content is compared timing-safe.
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

// Reads at most MAX_BODY bytes. Resolves the body, or null once the limit is
// passed — whether Content-Length says so up front or a chunked body runs over.
function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY) return resolve(null);
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', c => {
      if (over) return;
      size += c.length;
      if (size > MAX_BODY) { over = true; resolve(null); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

// The request target's path, raw: no WHATWG normalization, so "/../x" and
// "/%2e%2e/x" reach the containment check as sent.
function rawPath(url) {
  const q = url.search(/[?#]/);
  return q === -1 ? url : url.slice(0, q);
}

function serveStatic(req, res, distDir) {
  let root;
  try { root = fs.realpathSync(distDir); }
  catch { return send(res, 503, `fleet-ui: no UI build at ${distDir}. Build it with: ${BUILD_CMD}\n`); }
  if (!fs.statSync(root).isDirectory()) return send(res, 503, `fleet-ui: ${distDir} is not a directory. Build the UI with: ${BUILD_CMD}\n`);

  let rel;
  try { rel = decodeURIComponent(rawPath(req.url)); } catch { return send(res, 404, 'not found\n'); }
  if (rel.includes('\0') || !rel.startsWith('/')) return send(res, 404, 'not found\n');
  if (rel.endsWith('/')) rel += 'index.html';

  const inside = p => p === root || p.startsWith(root + path.sep);
  const candidate = path.resolve(root, '.' + rel);
  if (!inside(candidate)) return send(res, 404, 'not found\n');
  let real;
  try { real = fs.realpathSync(candidate); } catch { return send(res, 404, 'not found\n'); }
  // A symlink inside dist that points outside it is outside it.
  if (!inside(real) || !fs.statSync(real).isFile()) return send(res, 404, 'not found\n');

  const type = TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream';
  const body = fs.readFileSync(real);
  if (req.method === 'HEAD') {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': body.length });
    return res.end();
  }
  return send(res, 200, body, type);
}

/*
 * createServer({ port, fleets, distDir, routes, token }) -> { server, token, listen() }
 *   fleets:  [{ file, config }] — the loaded configs, passed to every handler
 *   distDir: static root; default $FLEET_UI_DIST, else plugins/fleet/ui/dist
 *   port:    0 picks a free port; the Host and Origin checks use the bound one
 *
 * A handler is called as handler({ req, body, json, fleets }) and its return
 * value (or the value its promise resolves to) is sent as 200 JSON. A handler
 * that throws an error with a numeric .status sends that status; any other
 * throw is a 500 and is logged with the request line.
 */
function createServer(opts = {}) {
  const token = opts.token || crypto.randomBytes(32).toString('hex');
  const fleets = opts.fleets || [];
  const distDir = path.resolve(opts.distDir || process.env.FLEET_UI_DIST || DEFAULT_DIST);
  const routes = opts.routes || loadRoutes();
  const log = opts.log || (m => process.stderr.write(`fleet-ui: ${m}\n`));
  let port = null;

  async function handle(req, res) {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const origins = hosts.map(h => `http://${h}`);

    if (!hosts.includes(String(req.headers.host || '').toLowerCase())) return send(res, 421, 'misdirected request\n');

    // HEAD is GET without a body: no side effect, so no CSRF check.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (ctype !== 'application/json') return send(res, 403, 'forbidden: a non-GET request needs Content-Type: application/json\n');
      if (!origins.includes(req.headers.origin)) return send(res, 403, 'forbidden: Origin is not this server\n');
    }

    const p = rawPath(req.url);
    const isApi = p === '/api' || p.startsWith('/api/');
    if (isApi && !tokenMatches(req.headers.authorization, token)) return sendJson(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });

    let body = Buffer.alloc(0);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      body = await readBody(req);
      if (body === null) {
        // Stop reading; the connection closes once the response is out.
        send(res, 413, 'payload too large: the limit is 64 KB\n', undefined, { Connection: 'close' });
        res.on('finish', () => req.destroy());
        return;
      }
    }

    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed\n', undefined, { Allow: 'GET, HEAD' });
      return serveStatic(req, res, distDir);
    }

    const forPath = routes.filter(r => r.path === p);
    if (!forPath.length) return sendJson(res, 404, { error: 'not found' });
    const route = forPath.find(r => r.method === req.method);
    if (!route) return sendJson(res, 405, { error: 'method not allowed' }, { Allow: forPath.map(r => r.method).join(', ') });

    let json;
    if (body.length) {
      try { json = JSON.parse(body.toString('utf8')); }
      catch { return sendJson(res, 400, { error: 'body is not valid JSON' }); }
    }
    try {
      const out = await route.handler({ req, body, json, fleets });
      return sendJson(res, 200, out === undefined ? {} : out);
    } catch (e) {
      if (Number.isInteger(e && e.status) && e.status >= 400 && e.status < 600) return sendJson(res, e.status, { error: e.message });
      log(`${req.method} ${p} failed: ${e && e.stack || e}`);
      return sendJson(res, 500, { error: 'internal error' });
    }
  }

  // requireHostHeader off: a request with no Host reaches check 1 and gets the 421
  // with the security headers, not Node's bare 400.
  const server = http.createServer({ requireHostHeader: false }, (req, res) => {
    handle(req, res).catch(e => {
      log(`${req.method} ${req.url} failed: ${e && e.stack || e}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.destroy();
    });
  });

  // A body that never finishes holds a handler open; cut it off well before Node's 300 s default.
  server.requestTimeout = 30 * 1000;

  // A request Node's parser rejects never reaches handle(). Answer it here, with the
  // same security headers as every other response, then close the connection.
  server.on('clientError', (err, socket) => {
    if (err.code === 'ECONNRESET' || !socket.writable) return socket.destroy();
    const [status, reason] = CLIENT_ERRORS[err.code] || [400, 'Bad Request'];
    const body = `${reason.toLowerCase()}\n`;
    const head = { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body), Connection: 'close' };
    socket.end(`HTTP/1.1 ${status} ${reason}\r\n${Object.entries(head).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n${body}`);
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port || 0, BIND, () => {
        server.removeListener('error', reject);
        port = server.address().port;
        resolve({ server, token, port, url: `http://${BIND}:${port}/#token=${token}` });
      });
    });
  }

  return { server, token, listen };
}

// startServer(opts) -> Promise<{ server, token, port, url }>, listening on 127.0.0.1.
function startServer(opts) { return createServer(opts).listen(); }

module.exports = { createServer, startServer, loadRoutes, BIND, MAX_BODY, BUILD_CMD, SECURITY_HEADERS };
