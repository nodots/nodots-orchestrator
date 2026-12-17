'use strict';

// GET /api/fleets/:id/workers/:worker -> { fleet, worker, mode, sessionTimeoutMinutes,
// maxBudgetUsd, session, log, worktree, activity, processes }: one configured
// worker's session, the last 200 lines of its log, its worktree's git status,
// diff stat and last commit, the last 30 events of its session transcript, and
// the processes running under its session's pid.
//
// The log and worktree paths, the session id and the pid are the session
// record's (state.json), never the request's: the only request input is the
// worker id, and an id the config does not name is a 404. An external worker's
// session is not fleet's to see, so it has session, log, worktree, activity and
// processes null. A log, worktree or transcript that is absent is said to be
// absent; a git call that fails carries its error. processes is null when the
// session is not alive. Read-only: no tracker call, no state write.
const fs = require('fs');
const path = require('path');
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
  out.diffStat = null;
  const diff = g(['diff', '--stat', 'HEAD']);
  if (diff.status === 0) out.diffStat = diff.stdout.split('\n').filter(l => l !== '');
  else out.errors.push(fail('diff --stat HEAD', diff));
  return out;
}

// --- activity: the session transcript's last events (B0.10) ------------------------------------
// Claude Code writes the transcript as it runs, one JSON entry per line, to
// <claudeDir>/projects/<project>/<sessionId>.jsonl; the worker's log is written
// only when the session exits. The file is found by its session id, never by
// re-deriving the project directory name.

const EVENTS = 30;
const TEXT_MAX = 400;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function claudeDir() {
  if (process.env.CLAUDE_CONFIG_DIR) return process.env.CLAUDE_CONFIG_DIR;
  if (!process.env.HOME) throw new Error('neither CLAUDE_CONFIG_DIR nor HOME is set: no Claude config directory to read transcripts from');
  return path.join(process.env.HOME, '.claude');
}

// The transcript of a session id: the newest of the matching files, if several projects hold one.
function transcriptOf(sessionId) {
  const projects = path.join(claudeDir(), 'projects');
  const name = `${sessionId}.jsonl`;
  let dirs;
  try { dirs = fs.readdirSync(projects, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') dirs = []; else throw e; }
  let best = null;
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const file = path.join(projects, d.name, name);
    let st;
    try { st = fs.statSync(file); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (st.isFile() && (!best || st.mtimeMs > best.mtimeMs)) best = { file, mtimeMs: st.mtimeMs };
  }
  return best ? best.file : path.join(projects, '*', name);
}

const cut = s => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) : s);

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(c => c && c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n');
  return '';
}

function toolText(item) {
  const input = item.input || {};
  if (item.name === 'Bash' && typeof input.command === 'string') return `Bash: ${input.command}`;
  return `${item.name}: ${JSON.stringify(input)}`;
}

// The events of one transcript entry: an assistant entry's text and tool_use
// items, a user entry's tool_result items. Every other entry type, and every
// other item (thinking, a prompt), is no event.
function eventsOf(entry) {
  const content = entry && entry.message && entry.message.content;
  if (!Array.isArray(content)) return [];
  const at = typeof entry.timestamp === 'string' ? entry.timestamp : null;
  const out = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if (entry.type === 'assistant' && item.type === 'text' && typeof item.text === 'string') out.push({ at, kind: 'assistant', text: cut(item.text) });
    else if (entry.type === 'assistant' && item.type === 'tool_use') out.push({ at, kind: 'tool_use', text: cut(toolText(item)) });
    else if (entry.type === 'user' && item.type === 'tool_result') out.push({ at, kind: 'tool_result', text: cut(resultText(item.content)), isError: item.is_error === true });
  }
  return out;
}

// { path, exists, truncated, skipped, events }: the last EVENTS events, read
// from the transcript's end (at most MAX_BYTES of it). A line that is not JSON
// is skipped and counted.
function activityOf(sessionId) {
  const file = transcriptOf(sessionId);
  const t = tail(file, Infinity);
  if (!t.exists) return { path: file, exists: false, truncated: false, skipped: 0, events: null };
  let skipped = 0;
  const events = [];
  for (const line of t.lines) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { skipped++; continue; }
    events.push(...eventsOf(entry));
  }
  return { path: file, exists: true, truncated: t.truncated || events.length > EVENTS, skipped, events: events.slice(-EVENTS) };
}

// --- processes: the descendants of the session's pid ------------------------------------------
const PROC_ROWS = 50;
const ARGS_MAX = 200;

// [{ pid, ppid, elapsed, args }] from one ps call (Linux and macOS), breadth first from pid.
function processesOf(pid) {
  const r = run('ps', ['-A', '-o', 'pid=,ppid=,etime=,args='], { timeoutMs: 10000 });
  if (r.status !== 0) throw new Error(`ps -A failed: ${r.error || r.stderr.trim() || `exit ${r.status}`}`);
  const children = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s?(.*)$/.exec(line);
    if (!m) continue;
    const row = { pid: Number(m[1]), ppid: Number(m[2]), elapsed: m[3], args: m[4].slice(0, ARGS_MAX) };
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row);
  }
  const out = [];
  const queue = [Number(pid)];
  const seen = new Set(queue);
  while (queue.length && out.length < PROC_ROWS) {
    for (const row of children.get(queue.shift()) || []) {
      if (seen.has(row.pid)) continue;
      seen.add(row.pid);
      out.push(row);
      queue.push(row.pid);
      if (out.length >= PROC_ROWS) break;
    }
  }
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
      const out = { fleet: fleet.id, worker: id, mode, sessionTimeoutMinutes: cfg.sessionTimeoutMinutes, maxBudgetUsd: cfg.maxBudgetUsd, session: null, log: null, worktree: null, activity: null, processes: null };
      if (mode === 'external') return out;
      const s = sessionOf(new Store(cfg.stateDir).load(), id);
      if (!s) return out;
      out.session = { ...s, alive: ['launching', 'running'].includes(s.status) && isAlive(s.pid) };
      out.log = s.logPath ? tail(s.logPath) : null;
      out.worktree = s.worktree ? worktreeOf(cfg.bins.git, s.worktree) : null;
      // A session id that is not a UUID names no transcript, and is not put in a path.
      out.activity = typeof s.sessionId === 'string' && UUID.test(s.sessionId) ? activityOf(s.sessionId) : null;
      out.processes = out.session.alive && Number.isInteger(Number(s.pid)) && Number(s.pid) > 0 ? processesOf(s.pid) : null;
      return out;
    },
  },
];
