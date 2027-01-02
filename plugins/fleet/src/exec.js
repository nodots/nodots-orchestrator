'use strict';

/*
 * Process execution for fleet. Every call takes an argv array and never a
 * shell string: repo names, branch names and issue bodies all come from the
 * tracker and must never be interpolated into a command line.
 */

const { spawnSync, spawn } = require('child_process');
const fs = require('fs');

const DEFAULT_TIMEOUT_MS = 120000;

// run(bin, args, opts) -> { status, stdout, stderr, error }
// Never throws. A binary that is missing or times out reports status null and
// an error string, so a caller can decide; most callers treat it as a fault.
function run(bin, args, opts = {}) {
  const r = spawnSync(bin, args, {
    cwd: opts.cwd,
    env: opts.env || process.env,
    input: opts.input,
    encoding: 'utf8',
    timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return {
    status: r.status,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    error: r.error ? (r.error.code === 'ETIMEDOUT' ? `timed out after ${opts.timeoutMs || DEFAULT_TIMEOUT_MS}ms` : r.error.message) : null,
  };
}

// runJson: like run, but parses stdout. A parse failure is reported as error.
function runJson(bin, args, opts = {}) {
  const r = run(bin, args, opts);
  if (r.status !== 0 || r.error) return { ...r, json: null };
  try { return { ...r, json: JSON.parse(r.stdout || 'null') }; }
  catch (e) { return { ...r, json: null, error: `stdout is not JSON: ${e.message}` }; }
}

// fetchOrigin(g) -> run's result. g runs git in the clone, as the callers' own
// helper does. Worktrees share the clone's refs, so a worker's push can move a
// refs/remotes/origin/* ref while this fetch does; git refuses the second
// update ("cannot lock ref"), and the same fetch then works. It is tried once
// more on that message, and on no other.
function fetchOrigin(g) {
  const args = ['fetch', 'origin', '--prune'];
  const f = g(args);
  return f.status !== 0 && /cannot lock ref/.test(f.stderr) ? g(args) : f;
}

// spawnDetached: start a long-running command that outlives this process.
// stdout+stderr go to logPath; the exit code is written to exitPath by a tiny
// sh wrapper (write to a sibling, then rename), because a parent that has
// already exited cannot wait on the child. Returns { pid }.
//
// The wrapper is the one place a shell is used. Nothing from the tracker is
// in that shell string: the command and its arguments are passed to sh as
// positional parameters and expanded with "$@".
function spawnDetached(bin, args, { cwd, env, logPath, exitPath }) {
  const out = fs.openSync(logPath, 'a', 0o600);
  const script = 'exec >>"$1" 2>&1; shift; ep="$1"; shift; "$@"; rc=$?; printf "%s\\n" "$rc" > "$ep.tmp" && mv "$ep.tmp" "$ep"; exit $rc';
  const child = spawn('sh', ['-c', script, 'fleet-worker', logPath, exitPath, bin, ...args], {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  fs.closeSync(out);
  return { pid: child.pid };
}

// spawnTmux({ tmux, socket, session, window, argv, color? }) -> { pid, target, socket, styleError? }
// Starts argv in a new window of fleet's own tmux server (N-D5). Every call is
// `tmux -f /dev/null -L <socket> …`, so no user ~/.tmux.conf (remain-on-exit,
// hooks, default-command) applies. The first window creates the session, so
// no idle shell window exists. argv goes after `--` as separate arguments,
// which tmux execs without a shell; nothing goes into -c or -e, because tmux
// expands formats there. The window name is sanitized to [A-Za-z0-9._-], so
// it holds no format either. pid is the pane pid, which leads its own process
// group, so stop and reap signal and judge it like a detached worker.
// Throws when tmux fails or prints something else: no worker was started.
//
// color (G0.5) is the fleet color as "#" and six lowercase hex digits. Once
// the window exists, its window-status-style and window-status-current-style
// foreground are set to it, so a fleet's windows are told apart in the status
// line. tmux reads "#" and a capital letter in a style as a format (#D, #F),
// so another shape is not sent. A style that cannot be set never throws,
// because the worker is already running: the result carries styleError, and
// the window keeps the default style.
const TMUX_COLOR = /^#[0-9a-f]{6}$/;
const WINDOW_STYLES = ['window-status-style', 'window-status-current-style'];

function tmuxName(s) { return String(s).replace(/[^A-Za-z0-9._-]/g, '-'); }

function spawnTmux({ tmux, socket, session, window, argv, color }) {
  if (!Array.isArray(argv) || !argv.length) throw new Error('spawnTmux: argv must be a non-empty array');
  const env = { ...process.env };
  delete env.TMUX;              // fleet's server is named by -L, never the one this process may run in
  delete env.TMUX_PANE;
  const tx = args => run(tmux, ['-f', '/dev/null', '-L', socket, ...args], { env, timeoutMs: 30000 });
  const sess = tmuxName(session);
  const name = tmuxName(window);
  const format = '#{pane_pid} #{session_name}:#{window_index}';
  const has = tx(['has-session', '-t', `=${sess}`]);
  const r = has.status === 0
    ? tx(['new-window', '-d', '-t', `=${sess}:`, '-n', name, '-P', '-F', format, '--', ...argv])
    : tx(['new-session', '-d', '-s', sess, '-n', name, '-P', '-F', format, '--', ...argv]);
  const verb = has.status === 0 ? 'new-window' : 'new-session';
  if (r.status !== 0 || r.error) throw new Error(`tmux -L ${socket} ${verb} for window ${name} failed: ${r.error || r.stderr.trim() || `exit ${r.status}`}`);
  const m = /^(\d+) (\S+:\d+)$/.exec(r.stdout.trim());
  if (!m) throw new Error(`tmux -L ${socket} ${verb} for window ${name} printed [${r.stdout.trim()}], not "<pane pid> <session>:<window index>"`);
  const out = { pid: Number(m[1]), target: m[2], socket };
  if (color === undefined || color === null) return out;
  if (!TMUX_COLOR.test(String(color))) return { ...out, styleError: `color [${color}] is not "#" and six lowercase hex digits; window ${name} keeps the default style` };
  for (const option of WINDOW_STYLES) {
    const s = tx(['set-window-option', '-t', `=${out.target}`, option, `fg=${color}`]);
    if (s.status !== 0 || s.error) {
      return { ...out, styleError: `tmux -L ${socket} set-window-option ${option} for window ${name} failed: ${s.error || s.stderr.trim() || `exit ${s.status}`}; the window keeps the default style` };
    }
  }
  return out;
}

// Process liveness. kill(pid, 0) says a pid exists; the start time says it is
// still the process we launched and not a reuse of the number.
function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Start identity of a process, or null when it cannot be read.
// /proc/<pid>/stat field 22 (starttime, clock ticks since boot) is fixed for
// the life of the process; `ps lstart` is btime + starttime, and btime moves
// on WSL2. Without /proc (macOS) it falls back to ps lstart.
function processStart(pid) {
  if (!pid) return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // comm (field 2) may hold spaces or parens: split after the last ')'.
    // fields[0] is field 3, so fields[19] is field 22.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (/^\d+$/.test(fields[19] || '')) return `jiffies:${fields[19]}`;
  } catch { /* no /proc entry: fall back */ }
  const r = run('ps', ['-o', 'lstart=', '-p', String(pid)], { timeoutMs: 5000 });
  const s = (r.stdout || '').trim();
  return r.status === 0 && s ? s : null;
}

// LEGACY_TOLERANCE_MS: how far a recorded `ps lstart` (a record from an
// earlier release, or from a host without /proc) may sit from the process's
// current lstart and still name the same process.
const LEGACY_TOLERANCE_MS = 10 * 60 * 1000;

// Is pid the process recorded as `recorded`? No record: nothing to compare.
function sameProcess(pid, recorded) {
  if (!recorded) return true;
  const now = processStart(pid);
  if (!now) return false;
  if (now === recorded) return true;
  if (String(recorded).startsWith('jiffies:')) return false;
  const r = run('ps', ['-o', 'lstart=', '-p', String(pid)], { timeoutMs: 5000 });
  const cur = Date.parse((r.stdout || '').trim()); const rec = Date.parse(recorded);
  return r.status === 0 && Number.isFinite(cur) && Number.isFinite(rec)
    && Math.abs(cur - rec) <= LEGACY_TOLERANCE_MS;
}

function signal(pid, sig) {
  try { process.kill(-pid, sig); return true; } catch { /* not a group leader, or gone */ }
  try { process.kill(pid, sig); return true; } catch { return false; }
}

module.exports = { run, runJson, fetchOrigin, spawnDetached, spawnTmux, tmuxName, isAlive, processStart, sameProcess, signal };
