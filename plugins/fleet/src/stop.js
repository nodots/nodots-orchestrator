'use strict';

/*
 * `fleet stop <issue>` (U2.2): a coordinator stops one worker, and the kill is
 * not counted as the worker's failure.
 *
 * Under the cycle lock (a cycle holding it: EXIT.locked, and nothing is
 * signalled or written), the issue's session is read from state and judged
 * live the way reap judges it: launching or running, its pid alive, and its
 * start time the recorded one. A session that is not live is "not running",
 * exit 0. A dry run reports what it would do. With apply:
 *
 *   1. agent-ready comes off the issue: the hold a coordinator puts on a
 *      package by hand. The cycle re-dispatches nothing without the label, and
 *      putting it back releases the package. A failed write stops here, with
 *      nothing signalled or recorded.
 *   2. stopRequested: { at, reason } is recorded on the session and saved,
 *      still under the lock, so no cycle's save overwrites it. The next reap
 *      reads it and classifies the exit as `stopped` (reap.js).
 *   3. the lock is released, so a cycle may run during the grace period; the
 *      issue is commented "Stopped by the coordinator: <reason>"; SIGTERM goes
 *      to the session's process group, and SIGKILL once killGraceSeconds have
 *      passed with any process of the group still alive.
 *
 * Exit: 0 stopped, or not running · 1 a tracker write failed · 70 the group
 * outlived SIGKILL, or could not be signalled, or the state could not be
 * saved · 79 another cycle holds the lock.
 */

const { isAlive, processStart } = require('./exec');
const { groupAlive } = require('./reap');
const { EXIT } = require('./cycle');

const HOLD_LABEL = 'agent-ready';
const POLL_MS = 100;
const AFTER_KILL_MS = 5000;   // how long a SIGKILLed group may take to go
const NO_REASON = 'no reason given';

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The group only (reap.js groupAlive): the session's pid is checked as ours
// under the lock, but by the time a signal goes, the worker may have exited and
// its pid been reused by a process fleet does not own.
function signalGroup(pid, sig) {
  try { process.kill(-pid, sig); return true; } catch { return false; }
}

// Polls until the group is gone or ms pass; true when it is gone.
function waitGone(pid, ms) {
  const until = Date.now() + ms;
  for (;;) {
    if (!groupAlive(pid)) return true;
    if (Date.now() >= until) return false;
    sleep(Math.min(POLL_MS, Math.max(1, until - Date.now())));
  }
}

function isLive(s) {
  return Boolean(s && ['launching', 'running'].includes(s.status) && s.pid && isAlive(s.pid)
    && (!s.procStart || processStart(s.pid) === s.procStart));
}

// stop(cfg, { issue, apply, reason }, { store, tracker, now }) -> { exit, summary, report }
function stop(cfg, { issue, apply = false, reason }, { store, tracker, now = () => Date.now() }) {
  const why = reason === undefined ? NO_REASON : reason;
  const report = { issue, dryRun: !apply, reason: why };
  const done = (exit, summary) => ({ exit, summary, report });

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) { report.locked = lock.reason; return done(EXIT.locked, `${lock.reason}; nothing signalled`); }

  let s;
  try {
    const state = store.load();
    s = state.sessions[issue];
    if (!isLive(s)) {
      report.running = false;
      return done(EXIT.ok, `#${issue}: not running${s ? ` (session ${s.id} is ${s.status})` : ' (no session)'}; nothing to stop`);
    }
    Object.assign(report, { running: true, id: s.id, worker: s.worker, pid: s.pid, killGraceSeconds: cfg.killGraceSeconds });
    if (!apply) {
      report.would = [
        `remove ${HOLD_LABEL} from ${cfg.repo}#${issue}`,
        `comment on ${cfg.repo}#${issue}: Stopped by the coordinator: ${why}`,
        `SIGTERM process group ${s.pid}`,
        `SIGKILL process group ${s.pid} after ${cfg.killGraceSeconds} s if any of it is alive`,
      ];
      return done(EXIT.ok, `dry run: would stop ${s.id} (#${issue}, pid ${s.pid}); run with --apply to stop it`);
    }

    const off = tracker.removeLabel(cfg.repo, issue, HOLD_LABEL);
    if (!off.ok) {
      report.error = `removing ${HOLD_LABEL} from ${cfg.repo}#${issue} failed: ${off.error}`;
      return done(EXIT.labelWriteFailed, `${report.error}; nothing signalled`);
    }
    report.held = `${HOLD_LABEL} removed; add it back to release ${s.id}`;
    s.stopRequested = { at: new Date(now()).toISOString(), reason: why };
    try { store.save(state); }
    catch (e) {
      report.error = `state not saved (${e.message}), so nothing was signalled; ${HOLD_LABEL} is already off ${cfg.repo}#${issue}: add it back, or run the stop again`;
      return done(EXIT.internal, report.error);
    }
    report.stopRequested = s.stopRequested;
  } finally {
    store.unlock();
  }

  let exit = EXIT.ok;
  const problems = [];
  const c = tracker.comment(cfg.repo, issue, `Stopped by the coordinator: ${why}`);
  if (c.ok) report.comment = c.url || true;
  else { problems.push(`the comment on ${cfg.repo}#${issue} failed: ${c.error}`); exit = EXIT.labelWriteFailed; }

  report.signals = [];
  const send = sig => {
    const ok = signalGroup(s.pid, sig);
    report.signals.push({ signal: sig, at: new Date(now()).toISOString(), ok });
    return ok;
  };
  let gone = !groupAlive(s.pid) || (send('SIGTERM') && waitGone(s.pid, cfg.killGraceSeconds * 1000));
  if (!gone) {
    send('SIGKILL');
    gone = waitGone(s.pid, AFTER_KILL_MS);
  }
  report.stopped = gone;
  if (!gone) {
    problems.push(`process group ${s.pid} is still alive after ${report.signals.map(x => `${x.signal}${x.ok ? '' : ' (not delivered)'}`).join(', ')}`);
    exit = EXIT.internal;
  }
  if (problems.length) report.errors = problems;
  const what = `${s.id} (#${issue}, pid ${s.pid}) ${gone ? 'stopped' : 'NOT stopped'} with ${report.signals.map(x => x.signal).join(' then ') || 'no signal'}; ${HOLD_LABEL} removed`;
  return { exit, summary: problems.length ? `${what}; ${problems.join('; ')}` : what, report };
}

module.exports = { stop, HOLD_LABEL };
