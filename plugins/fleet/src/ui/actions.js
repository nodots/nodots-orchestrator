'use strict';

/*
 * The fleet-ui action runner (U2.1). Every action the UI takes goes through
 * runExclusive, and every fleet command it runs goes through runFleet.
 *
 *   runExclusive(fleet, name, fn) -> Promise<fn's result>
 *     One action per fleet (per config file) at a time: while one runs, a
 *     second throws a 409 naming the running one, and runs nothing. When fn
 *     settles, one line is appended to <stateDir>/ui-actions.jsonl (mode 0600):
 *     { at, action, args, exit, cycleId?, stdoutTail }, taken from fn's result,
 *     plus timedOut when set; a fn that throws is logged with exit null and its
 *     error, then the error is rethrown. A refused (409) request logs nothing.
 *     A line that cannot be written is reported on stderr and as logError on
 *     the result (or the error), never in place of it.
 *
 *   runFleet(fleet, args) -> Promise<{ args, exit, signal, timedOut, truncated,
 *                                      cycleId?, report, stdoutTail, stderrTail }>
 *     `<args> --config <file>` as an async child of the fleet command (U-D4),
 *     $FLEET_UI_FLEET_BIN or bin/fleet.js, under this node: spawn with an argv
 *     array and no shell, so the server keeps answering reads while it runs.
 *     Killed (SIGKILL) at maxCycleMinutes. stdout that parses as JSON is the
 *     report, and its cycleId is the run's; any other stdout has no report.
 *     exit is the exit code, null when the child was killed by a signal.
 *
 * A peer (peers.js) is read-only from GitHub (U-D5): runExclusive, runFleet
 * and running throw a 403 for one, and run and log nothing.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { httpError } = require('./model');
const { isPeer } = require('./peers');

function refusePeer(fleet) {
  if (isPeer(fleet)) throw httpError(403, `fleet ${fleet.id || fleet.file} is a peer, read-only from GitHub (${fleet.peer.spec}); its actions are run on its own machine`);
}

const DEFAULT_FLEET_BIN = path.resolve(__dirname, '..', '..', 'bin', 'fleet.js');
const LOG_NAME = 'ui-actions.jsonl';
const MAX_OUTPUT = 1024 * 1024;   // per stream; past it, truncated is true
const TAIL = 4096;                // characters of each stream kept as its tail

const tail = s => (s.length > TAIL ? s.slice(-TAIL) : s);

// Appends one line, creating the file 0600; a file that exists is set 0600 too.
function appendLog(stateDir, entry) {
  fs.mkdirSync(stateDir, { recursive: true });
  const fd = fs.openSync(path.join(stateDir, LOG_NAME), 'a', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, JSON.stringify(entry) + '\n');
  } finally { fs.closeSync(fd); }
}

// One run of the fleet command: resolves its result whatever the exit; rejects
// only when no child could be started.
function spawnFleet(fleet, args, timeoutMs) {
  const bin = process.env.FLEET_UI_FLEET_BIN || DEFAULT_FLEET_BIN;
  const argv = [...args, '--config', fleet.file];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...argv], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { stdout: '', stderr: '' };
    let timedOut = false, truncated = false, settled = false, exited = null;
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8');
      child[name].on('data', c => {
        if (out[name].length + c.length > MAX_OUTPUT) { truncated = true; out[name] += c.slice(0, Math.max(0, MAX_OUTPUT - out[name].length)); }
        else out[name] += c;
      });
    }
    const settle = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let report = null;
      try { report = JSON.parse(out.stdout); } catch { /* not JSON: no report */ }
      const r = { args: argv, exit: code, signal, timedOut, truncated };
      if (report && typeof report.cycleId === 'string') r.cycleId = report.cycleId;
      resolve({ ...r, report, stdoutTail: tail(out.stdout), stderrTail: tail(out.stderr) });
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
      reject(httpError(502, `the fleet command could not be started (${process.execPath} ${bin}): ${e.message}`));
    });
    child.once('close', (code, signal) => { if (!timedOut) settle(code, signal); });
  });
}

// createActionRunner({ now, timeoutMs }) -> { runExclusive, runFleet, running }.
// timeoutMs(fleet) defaults to the fleet's maxCycleMinutes.
function createActionRunner({ now = () => Date.now(), timeoutMs = fleet => fleet.config.maxCycleMinutes * 60 * 1000 } = {}) {
  const busy = new Map();   // config file -> { action, at }

  async function runExclusive(fleet, name, fn) {
    refusePeer(fleet);
    const cur = busy.get(fleet.file);
    if (cur) throw httpError(409, `fleet ${fleet.id || fleet.file}: ${cur.action} is running (started ${cur.at}); one action at a time`);
    const at = new Date(now()).toISOString();
    busy.set(fleet.file, { action: name, at });
    // A log that cannot be written never replaces what the action did: the
    // failure is logged to stderr and returned as logError beside it.
    const log = entry => {
      try { appendLog(fleet.config.stateDir, entry); return null; }
      catch (e) {
        const msg = `${LOG_NAME} in ${fleet.config.stateDir} not written: ${e.message}`;
        process.stderr.write(`fleet-ui: ${name} on ${fleet.id || fleet.file}: ${msg}; the entry was ${JSON.stringify(entry)}\n`);
        return msg;
      }
    };
    try {
      let result;
      try { result = await fn(); }
      catch (e) {
        const logError = log({ at, action: name, args: null, exit: null, stdoutTail: '', error: e && e.message || String(e) });
        if (logError && e && typeof e === 'object') e.logError = logError;
        throw e;
      }
      const r = result || {};
      const entry = { at, action: name, args: r.args === undefined ? null : r.args, exit: r.exit === undefined ? null : r.exit };
      if (r.cycleId !== undefined) entry.cycleId = r.cycleId;
      entry.stdoutTail = typeof r.stdoutTail === 'string' ? r.stdoutTail : '';
      if (r.timedOut) entry.timedOut = true;
      const logError = log(entry);
      return logError && result && typeof result === 'object' ? { ...result, logError } : result;
    } finally {
      busy.delete(fleet.file);
    }
  }

  async function runFleet(fleet, args) { refusePeer(fleet); return spawnFleet(fleet, args, timeoutMs(fleet)); }

  function running(fleet) { refusePeer(fleet); return busy.get(fleet.file) || null; }

  return { runExclusive, runFleet, running };
}

// The one runner every route shares, so single-flight holds across them.
const runner = createActionRunner();

module.exports = { ...runner, createActionRunner, LOG_NAME };
