#!/usr/bin/env node
'use strict';

/*
 * fleet-ui — serve the fleet UI to the person at this machine.
 *
 *   fleet-ui --config <file> [--config <file> ...] [--port <n>]
 *
 * Binds 127.0.0.1 only; --host is refused. Prints the URL, with this process's
 * session token in the fragment, once on stdout. --port 0 (the default) picks a
 * free port. Config: each --config, else FLEET_CONFIG, else ./fleet.config.json.
 * Static files: $FLEET_UI_DIST, else plugins/fleet/ui/dist.
 * Exit codes: 0 ok · 64 usage, or a config that does not load · 70 internal
 */

const path = require('path');
const { loadConfig } = require('../src/config');
const { startServer, BIND } = require('../src/ui/server');

const EXIT = { ok: 0, usage: 64, internal: 70 };

function die(msg, code = EXIT.usage) {
  process.stderr.write(`fleet-ui: ${msg}\n`);
  process.exit(code);
}

function parse(argv) {
  const out = { configs: [], port: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = () => { const v = inline !== undefined ? inline : argv[++i]; if (v === undefined || v === '') die(`${flag} needs a value`); return v; };
    if (flag === '--host') die(`--host is refused: the server binds ${BIND} only`);
    else if (flag === '--config') out.configs.push(value());
    else if (flag === '--port') {
      const v = value();
      if (!/^\d+$/.test(v) || Number(v) > 65535) die(`--port needs a port number 0-65535, got ${JSON.stringify(v)}`);
      out.port = Number(v);
    } else if (flag === '--help' || flag === '-h') {
      process.stdout.write('usage: fleet-ui --config <file> [--config <file> ...] [--port <n>]\n');
      process.exit(EXIT.ok);
    } else die(`unknown argument ${JSON.stringify(a)}\nusage: fleet-ui --config <file> [--config <file> ...] [--port <n>]`);
  }
  return out;
}

async function main() {
  const { configs, port } = parse(process.argv.slice(2));
  const files = (configs.length ? configs : [process.env.FLEET_CONFIG || 'fleet.config.json']).map(f => path.resolve(f));
  const fleets = [];
  for (const file of files) {
    try { fleets.push({ file, config: loadConfig(file) }); }
    catch (e) { if (e.code !== 'ECONFIG') throw e; die(e.message); }
  }
  let started;
  try { started = await startServer({ port, fleets }); }
  catch (e) { die(`cannot listen on ${BIND}:${port}: ${e.message}`, e.code === 'EADDRINUSE' || e.code === 'EACCES' ? EXIT.usage : EXIT.internal); }
  process.stdout.write(`${started.url}\n`);
  const stop = () => started.server.close(() => process.exit(EXIT.ok));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch(e => die(e && e.stack || String(e), EXIT.internal));
