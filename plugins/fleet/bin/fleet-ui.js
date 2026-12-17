#!/usr/bin/env node
'use strict';

/*
 * fleet-ui — serve the fleet UI to the person at this machine.
 *
 *   fleet-ui [--config <file> ...] [--peer <owner/repo>#<epic>[@<account>[:<login>,...]] ...]
 *            [--drop <dir>[#<label>] ...] [--port <n>]
 *
 * Binds 127.0.0.1 only; --host is refused. Prints the URL, with this process's
 * session token in the fragment, once on stdout. --port 0 (the default) picks a
 * free port. Config: each --config, else FLEET_CONFIG, else ./fleet.config.json
 * unless a --peer or --drop is given. Each --peer is another machine's fleet,
 * read-only from GitHub under <account> (src/ui/peers.js); its actions are
 * refused. Each --drop is another machine's fleet, read-only from the
 * snapshot `fleet export` left in <dir>/snapshot.json, with no network call;
 * its id is drop-<label>, else drop-<dir basename>, and its actions are
 * refused. FLEET_DROP_STALE_MINUTES (default 30) is the age past which a drop
 * fleet's snapshot is stale.
 * Static files: $FLEET_UI_DIST, else <plugin root>/ui/dist, built there by
 * npm before the server starts when it is missing.
 * Exit codes: 0 ok · 64 usage, or a config that does not load · 70 internal
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig } = require('../src/config');
const { startServer, loadRoutes, BIND, UI_DIR, DEFAULT_DIST, BUILD_CMD } = require('../src/ui/server');
const { fleetIds } = require('../src/ui/model');
const { peerFleet, dropFleet, dropStaleMinutes, guardRoutes, USAGE: PEER_USAGE, DROP_USAGE } = require('../src/ui/peers');

const EXIT = { ok: 0, usage: 64, internal: 70 };
const USAGE = `usage: fleet-ui [--config <file> ...] [${PEER_USAGE} ...] [${DROP_USAGE} ...] [--port <n>]`;

function die(msg, code = EXIT.usage) {
  process.stderr.write(`fleet-ui: ${msg}\n`);
  process.exit(code);
}

function parse(argv) {
  const out = { configs: [], peers: [], port: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = () => { const v = inline !== undefined ? inline : argv[++i]; if (v === undefined || v === '') die(`${flag} needs a value`); return v; };
    if (flag === '--host') die(`--host is refused: the server binds ${BIND} only`);
    else if (flag === '--config') out.configs.push(value());
    else if (flag === '--peer') {
      const v = value();
      try { out.peers.push(peerFleet(v)); } catch (e) { die(e.message); }
    } else if (flag === '--drop') {
      const v = value();
      try { out.peers.push(dropFleet(v)); } catch (e) { die(e.message); }
    } else if (flag === '--port') {
      const v = value();
      if (!/^\d+$/.test(v) || Number(v) > 65535) die(`--port needs a port number 0-65535, got ${JSON.stringify(v)}`);
      out.port = Number(v);
    } else if (flag === '--help' || flag === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(EXIT.ok);
    } else die(`unknown argument ${JSON.stringify(a)}\n${USAGE}`);
  }
  return out;
}

// A plugin installed from git has no ui/dist: it is not committed. With no
// $FLEET_UI_DIST, build it once into <plugin root>/ui/dist before serving:
// `npm ci` when ui/node_modules is absent, then the build script. npm's output
// goes to stderr, so stdout still holds the URL alone. A build that fails is
// exit 70 with the command to run by hand, never a server that answers 503.
function ensureBuild() {
  if (process.env.FLEET_UI_DIST || fs.existsSync(path.join(DEFAULT_DIST, 'index.html'))) return;
  process.stderr.write(`fleet-ui: no UI build at ${DEFAULT_DIST}; building it in ${UI_DIR}\n`);
  const steps = fs.existsSync(path.join(UI_DIR, 'node_modules')) ? [['run', 'build']] : [['ci'], ['run', 'build']];
  for (const args of steps) {
    const r = spawnSync('npm', args, { cwd: UI_DIR, stdio: ['ignore', 2, 2] });
    if (r.error || r.status !== 0) die(`npm ${args.join(' ')} in ${UI_DIR} failed (${r.error ? r.error.message : `exit ${r.status}`}). Build the UI with: ${BUILD_CMD}`, EXIT.internal);
  }
  if (!fs.existsSync(path.join(DEFAULT_DIST, 'index.html'))) die(`the build left no ${path.join(DEFAULT_DIST, 'index.html')}. Build the UI with: ${BUILD_CMD}`, EXIT.internal);
}

async function main() {
  // peers: each --peer and --drop, in the order given.
  const { configs, peers, port } = parse(process.argv.slice(2));
  if (peers.some(p => p.peer.drop)) {
    try { dropStaleMinutes(); } catch (e) { die(e.message); }
  }
  ensureBuild();
  let named = configs;
  if (!named.length && process.env.FLEET_CONFIG) named = [process.env.FLEET_CONFIG];
  if (!named.length && !peers.length) named = ['fleet.config.json'];
  const fleets = [];
  for (const file of named.map(f => path.resolve(f))) {
    try { fleets.push({ file, config: loadConfig(file) }); }
    catch (e) { if (e.code !== 'ECONFIG') throw e; die(e.message); }
  }
  fleets.push(...peers);
  // Every /api/fleets/:id/ route asks first whether :id is a peer (U-D5).
  const routes = guardRoutes(loadRoutes(), fleetIds);
  let started;
  try { started = await startServer({ port, fleets, routes }); }
  catch (e) { die(`cannot listen on ${BIND}:${port}: ${e.message}`, e.code === 'EADDRINUSE' || e.code === 'EACCES' ? EXIT.usage : EXIT.internal); }
  process.stdout.write(`${started.url}\n`);
  const stop = () => started.server.close(() => process.exit(EXIT.ok));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch(e => die(e && e.stack || String(e), EXIT.internal));
