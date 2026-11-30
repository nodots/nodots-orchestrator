'use strict';

// GET /api/fleets/:id/config -> { file, raw, loaded }: the config file's own
// JSON, and the loadConfig result (defaults filled, paths resolved), both read
// from the file at request time. A file that does not load is a 422 naming why.
//
// GET /api/fleets/:id/doctor -> { startedAt, exitCode, signal, timedOut, truncated, passed, lines }:
// `doctor --config <file>` run as an async child of the fleet command (U-D4),
// $FLEET_UI_FLEET_BIN or bin/fleet.js, under this node. Each output line is
// { level, text }: ok, warn and fail from doctor's own prefixes, info for a
// stdout line with none, stderr for a line on stderr. One child per config at a
// time, and at most one started per 60 s; a request inside the window answers
// the last run's result. passed is exit code 0 and nothing else.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('../../config');
const { model, httpError } = require('../model');

const DEFAULT_FLEET_BIN = path.resolve(__dirname, '..', '..', '..', 'bin', 'fleet.js');
const WINDOW_MS = 60 * 1000;
const TIMEOUT_MS = 5 * 60 * 1000;
const MAX_OUTPUT = 1024 * 1024;   // per stream; past it, truncated is true
const LEVELS = { ok: 'ok', WARN: 'warn', FAIL: 'fail' };

function readConfig(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw httpError(422, `config ${file} cannot be read: ${e.message}`); }
  let loaded;
  try { loaded = loadConfig(file); }
  catch (e) { throw httpError(422, e.message); }
  return { file, raw, loaded };
}

function parseLines(stdout, stderr) {
  const lines = [];
  for (const l of stdout.split('\n')) {
    if (!l.trim()) continue;
    const m = /^(ok|WARN|FAIL) +(.*)$/.exec(l);
    lines.push(m ? { level: LEVELS[m[1]], text: m[2] } : { level: 'info', text: l });
  }
  for (const l of stderr.split('\n')) if (l.trim()) lines.push({ level: 'stderr', text: l });
  return lines;
}

// One doctor run: resolves its result whatever the exit; rejects only when no
// child could be started.
function runDoctor(file, { timeoutMs }) {
  const bin = process.env.FLEET_UI_FLEET_BIN || DEFAULT_FLEET_BIN;
  const startedAt = new Date().toISOString();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, 'doctor', '--config', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { stdout: '', stderr: '' };
    let timedOut = false, truncated = false, settled = false, exited = null;
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8');
      child[name].on('data', c => {
        if (out[name].length + c.length > MAX_OUTPUT) { truncated = true; out[name] += c.slice(0, Math.max(0, MAX_OUTPUT - out[name].length)); }
        else out[name] += c;
      });
    }
    const settle = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ startedAt, exitCode, signal, timedOut, truncated, passed: !timedOut && exitCode === 0, lines: parseLines(out.stdout, out.stderr) });
    };
    // The exit is recorded as it happens: a grandchild may hold the pipes open
    // after the child is gone, and then only the timer settles the run.
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      if (timedOut) settle(code, signal);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (exited) settle(exited.code, exited.signal);
      else child.kill('SIGKILL');
    }, timeoutMs);
    child.once('error', e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(httpError(502, `doctor could not be started (${process.execPath} ${bin}): ${e.message}`));
    });
    child.once('close', (code, signal) => { if (!timedOut) settle(code, signal); });
  });
}

// createDoctorRunner({ now, windowMs, timeoutMs }) -> run(file) -> Promise<result>.
// Per config file: a run in flight is shared, and a run started inside the
// window is answered again, success or failure.
function createDoctorRunner({ now = () => Date.now(), windowMs = WINDOW_MS, timeoutMs = TIMEOUT_MS } = {}) {
  const last = new Map();   // config file -> { at, promise, done }
  return function run(file) {
    const hit = last.get(file);
    if (hit && (!hit.done || now() - hit.at < windowMs)) return hit.promise;
    const entry = { at: now(), done: false };
    entry.promise = runDoctor(file, { timeoutMs });
    entry.promise.then(() => { entry.done = true; }, () => { entry.done = true; });
    last.set(file, entry);
    return entry.promise;
  };
}

const doctor = createDoctorRunner();

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/config',
    handler: ({ fleets, params }) => readConfig(model.fleetById(fleets, params.id).file),
  },
  {
    method: 'GET',
    path: '/api/fleets/:id/doctor',
    handler: ({ fleets, params }) => doctor(model.fleetById(fleets, params.id).file),
  },
];
// The server reads only the array; the runner is exported for its test.
module.exports.createDoctorRunner = createDoctorRunner;
