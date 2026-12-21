#!/usr/bin/env node
'use strict';
// A stub ntfy server for notify.test.sh. Usage: ntfy-server.js <dir>
//   <dir>/port           written once the server listens (127.0.0.1, a free port)
//   <dir>/requests.jsonl one line per request: {method, path, headers, body}
//   <dir>/fail           while it exists, every request is answered 500
// Every other request is answered 200 with a JSON message id, as ntfy does.
const fs = require('fs');
const path = require('path');
const http = require('http');

const dir = process.argv[2];
if (!dir) { process.stderr.write('usage: ntfy-server.js <dir>\n'); process.exit(64); }

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    fs.appendFileSync(path.join(dir, 'requests.jsonl'), JSON.stringify({ method: req.method, path: req.url, headers: req.headers, body }) + '\n');
    if (fs.existsSync(path.join(dir, 'fail'))) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"code":50001,"http":500,"error":"stub told to fail"}\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: `m${Date.now()}`, event: 'message' }) + '\n');
  });
});
server.listen(0, '127.0.0.1', () => {
  const tmp = path.join(dir, 'port.tmp');
  fs.writeFileSync(tmp, String(server.address().port));
  fs.renameSync(tmp, path.join(dir, 'port'));
});
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
