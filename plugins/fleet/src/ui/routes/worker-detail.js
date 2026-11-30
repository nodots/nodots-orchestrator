'use strict';

// GET /api/fleets/:id/workers/:worker -> { fleet, worker, mode, sessionTimeoutMinutes,
// maxBudgetUsd, session, log, worktree }: one configured worker's session, the
// last 200 lines of its log, and its worktree's git status and last commit.
//
// The log and worktree paths are the session record's (state.json), never the
// request's: the only request input is the worker id, and an id the config does
// not name is a 404. An external worker's session is not fleet's to see, so it
// has session, log and worktree null. A log or worktree that is absent is said
// to be absent; a git call that fails carries its error. Read-only: no tracker
// call, no state write.
const fs = require('fs');
const { model, httpError } = require('../model');
const { Store } = require('../../store');
const { run, isAlive } = require('../../exec');

const TAIL_LINES = 200;
const CHUNK = 64 * 1024;
const MAX_BYTES = 1024 * 1024;
const LIVE = ['launching', 'running', 'parked'];

// The worker's session: one that is live or parked first, else the newest started.
function sessionOf(state, worker) {
  const mine = Object.values(state.sessions).filter(s => s.worker === worker);
  const live = mine.filter(s => LIVE.includes(s.status));
  const pool = live.length ? live : mine;
  return pool.reduce((best, s) => (!best || String(s.startedAt) > String(best.startedAt) ? s : best), null);
}

// The last n lines of a file, read from its end in chunks, so a long log is not
// read whole; at most MAX_BYTES of it, so a log of a few very long lines is
// cut too. { exists: false, lines: null } when the file is absent.
function tail(file, n = TAIL_LINES) {
  let fd;
  try { fd = fs.openSync(file, 'r'); }
  catch (e) { if (e.code === 'ENOENT') return { path: file, exists: false, truncated: false, lines: null }; throw e; }
  try {
    const size = fs.fstatSync(fd).size;
    let pos = size;
    const chunks = [];
    let newlines = 0;
    // n + 1 newlines (one may end the file) settle the last n lines.
    while (pos > 0 && newlines <= n && size - pos < MAX_BYTES) {
      const len = Math.min(CHUNK, pos);
      pos -= len;
      const chunk = Buffer.alloc(len);
      const got = fs.readSync(fd, chunk, 0, len, pos);
      if (got !== len) throw new Error(`log ${file} changed while it was read: ${got} of ${len} bytes at ${pos}`);
      for (let i = 0; i < len; i++) if (chunk[i] === 10) newlines++;
      chunks.unshift(chunk);
    }
    const all = Buffer.concat(chunks).toString('utf8').split('\n');
    if (all[all.length - 1] === '') all.pop();
    // Read from the middle of the file, the first piece is a partial line.
    if (pos > 0) all.shift();
    return { path: file, exists: true, truncated: pos > 0 || all.length > n, lines: all.slice(-n) };
  } finally {
    fs.closeSync(fd);
  }
}

function worktreeOf(git, dir) {
  if (!fs.existsSync(dir)) return { path: dir, exists: false };
  // The worktree is the worker's: its repo config may not name a command for git to run here.
  const g = args => run(git, ['-c', 'core.fsmonitor=false', '-C', dir, ...args], { timeoutMs: 30000 });
  const fail = (what, r) => `git ${what} failed in ${dir}: ${r.error || r.stderr.trim() || `exit ${r.status}`}`;
  const out = { path: dir, exists: true, branch: null, status: null, lastCommit: null, errors: [] };
  const branch = g(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch.status === 0) out.branch = branch.stdout.trim();
  else out.errors.push(fail('rev-parse --abbrev-ref HEAD', branch));
  const status = g(['status', '--porcelain']);
  if (status.status === 0) out.status = status.stdout.split('\n').filter(l => l !== '');
  else out.errors.push(fail('status --porcelain', status));
  const log = g(['log', '-1', '--format=%H%x00%s%x00%cI']);
  if (log.status === 0) {
    const [sha, subject, date] = log.stdout.replace(/\n$/, '').split('\0');
    out.lastCommit = { sha, subject, date };
  } else out.errors.push(fail('log -1', log));
  return out;
}

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/workers/:worker',
    handler: ({ fleets, params }) => {
      const fleet = model.fleetById(fleets, params.id);
      const cfg = fleet.config;
      const id = params.worker;
      if (!Object.prototype.hasOwnProperty.call(cfg.workers, id)) throw httpError(404, `no worker ${JSON.stringify(id)} in fleet ${JSON.stringify(fleet.id)}`);
      const mode = cfg.workers[id].mode;
      const out = { fleet: fleet.id, worker: id, mode, sessionTimeoutMinutes: cfg.sessionTimeoutMinutes, maxBudgetUsd: cfg.maxBudgetUsd, session: null, log: null, worktree: null };
      if (mode === 'external') return out;
      const s = sessionOf(new Store(cfg.stateDir).load(), id);
      if (!s) return out;
      out.session = { ...s, alive: ['launching', 'running'].includes(s.status) && isAlive(s.pid) };
      out.log = s.logPath ? tail(s.logPath) : null;
      out.worktree = s.worktree ? worktreeOf(cfg.bins.git, s.worktree) : null;
      return out;
    },
  },
];
