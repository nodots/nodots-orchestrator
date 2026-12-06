'use strict';

/*
 * `fleet close` and `fleet reopen` (#354): end a finished fleet, and undo it.
 *
 * The closed mark is the epic issue's state: a closed epic is a closed fleet,
 * which a peer can read from GitHub. state.json keeps the record of each
 * close and reopen (state.closed, state.reopens); the cycle refuses on either
 * mark (cycle.js), so `fleet cycle`, `fleet launch` and the daemon's cycles
 * stop on a closed fleet.
 *
 * close, under the cycle lock (another cycle holding it: EXIT.locked, nothing
 * written):
 *   1. A dry sync judges the epic's packages as the next cycle would label them.
 *   2. Refusals: a live worker session or reviewer, always; a package that is
 *      not cell:merged and a package PR that is open, unless force, which needs
 *      a reason. A refusal writes nothing.
 *   3. A dry run (no apply) stops here and reports what it would do.
 *   4. With apply: the final sync with --apply, so every label reflects the
 *      tracker at close; a comment on the epic; the epic is closed; state.closed
 *      is recorded. Worktrees and the state directory are kept.
 *
 * reopen: the epic is reopened and commented, state.closed is cleared and the
 * reopen recorded. A daemon that stopped cycling a closed config does not
 * start again by itself: restart it.
 *
 * Exit: 0 closed, reopened, or nothing to do · 1 a refusal or a tracker write
 * failed · 70 the sync or the epic read failed · 79 another cycle holds the lock.
 */

const path = require('path');
const { isAlive } = require('./exec');
const scripts = require('./scripts');
const scope = require('./scope');
const { EXIT } = require('./cycle');

const LIVE = ['launching', 'running'];

// The label each package of the sync state would carry after the sync.
function finalLabels(sync) {
  const to = new Map(sync.rows.filter(x => x.changed).map(x => [x.number, x.to]));
  return sync.state.issues.map(i => ({ ...i, final: to.has(i.number) ? to.get(i.number) : i.label }));
}

// What stands in the way of closing: { hard: [text], soft: [text] }. hard
// refusals hold even with force; soft ones are what force overrides.
function blockers(state, issues) {
  const hard = [];
  const soft = [];
  for (const s of Object.values(state.sessions || {})) {
    if (LIVE.includes(s.status) && s.pid && isAlive(s.pid)) hard.push(`worker session for #${s.issue} ${s.id} is live (pid ${s.pid}); run \`fleet stop ${s.issue} --apply\``);
  }
  for (const [repo, rs] of Object.entries(state.review || {})) {
    for (const q of (rs && rs.inFlight) || []) {
      if (q.pid && isAlive(q.pid)) hard.push(`reviewer ${q.reviewer} on ${repo}#${q.pr} is live (pid ${q.pid})`);
    }
  }
  for (const i of issues) {
    const id = scope.packageId(i.title) || `#${i.number}`;
    if (i.final !== 'cell:merged') soft.push(`#${i.number} ${id} is ${i.final || 'unlabeled'}, not cell:merged`);
    if (i.pr && String(i.pr.state).toUpperCase() === 'OPEN') soft.push(`${i.repo}#${i.pr.number} (${id}) is open`);
  }
  return { hard, soft };
}

function closeComment({ at, by, reason, forced, packages }) {
  return [
    `**Fleet closed** by ${by} at ${at}.`,
    '',
    `${packages} package(s) in the final sync.${forced ? ` Closed with --force: ${reason}` : reason ? ` Reason: ${reason}` : ''}`,
    '',
    'The cycle refuses on this fleet until `fleet reopen --reason <text>`.',
  ].join('\n');
}

function close(cfg, { apply = false, force = false, reason = null }, { store, tracker }) {
  const report = { epic: `${cfg.repo}#${cfg.epic}`, dryRun: !apply, closed: false, refusals: [], overridden: [], packages: 0 };
  const done = (exit, summary) => ({ report, exit, summary });

  const epic = tracker.viewIssue(cfg.repo, cfg.epic);
  if (!epic.ok) return done(EXIT.internal, `epic #${cfg.epic} in ${cfg.repo} cannot be read: ${epic.error}`);
  if (String(epic.issue.state).toUpperCase() === 'CLOSED') {
    report.closed = true;
    return done(EXIT.ok, `epic #${cfg.epic} is already closed; nothing to do`);
  }

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) return done(EXIT.locked, `another cycle holds the lock: ${lock.reason}`);
  try {
    const state = store.load();
    const emitPath = path.join(cfg.stateDir, 'sync-state.json');
    const sync = scripts.runSync(cfg, { apply: false, emitPath });
    if (sync.status !== 0 || !sync.state) return done(EXIT.internal, `sync-cells.sh exited ${sync.status === null ? sync.error : sync.status}: ${sync.stderr.trim().split('\n')[0] || 'no stderr'}`);
    const issues = finalLabels(sync);
    report.packages = issues.length;
    const { hard, soft } = blockers(state, issues);
    report.refusals = force ? hard : [...hard, ...soft];
    if (force) report.overridden = soft;
    if (report.refusals.length) return done(1, `refused, nothing written: ${report.refusals.join('; ')}`);
    if (!apply) return done(EXIT.ok, `dry run: would sync, comment on and close epic #${cfg.epic}${soft.length ? `, overriding ${soft.length} refusal(s)` : ''}; run with --apply`);

    const final = scripts.runSync(cfg, { apply: true, emitPath });
    if (final.status !== 0) return done(EXIT.internal, `the final sync failed, epic not closed: sync-cells.sh exited ${final.status === null ? final.error : final.status}`);
    if (final.failedWrites) return done(1, `the final sync failed ${final.failedWrites} label write(s), epic not closed`);
    const me = tracker.login(cfg.repo);
    const record = { at: new Date().toISOString(), by: me.ok ? me.login : 'unknown', reason: reason || null, forced: Boolean(force && soft.length), overridden: soft };
    const c = tracker.comment(cfg.repo, cfg.epic, closeComment({ ...record, packages: issues.length }));
    if (!c.ok) return done(1, `the closing comment on epic #${cfg.epic} failed, epic not closed: ${c.error}`);
    const x = tracker.closeIssue(cfg.repo, cfg.epic);
    if (!x.ok) return done(1, `epic #${cfg.epic} could not be closed: ${x.error}`);
    state.closed = record;
    store.save(state);
    report.closed = true;
    return done(EXIT.ok, `closed: epic #${cfg.epic} closed and commented; worktrees and state kept in ${cfg.stateDir}`);
  } finally {
    store.unlock();
  }
}

function reopen(cfg, { reason }, { store, tracker }) {
  const report = { epic: `${cfg.repo}#${cfg.epic}`, reopened: false };
  const done = (exit, summary) => ({ report, exit, summary });
  const epic = tracker.viewIssue(cfg.repo, cfg.epic);
  if (!epic.ok) return done(EXIT.internal, `epic #${cfg.epic} in ${cfg.repo} cannot be read: ${epic.error}`);
  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) return done(EXIT.locked, `another cycle holds the lock: ${lock.reason}`);
  try {
    const state = store.load();
    const epicClosed = String(epic.issue.state).toUpperCase() === 'CLOSED';
    if (!epicClosed && !state.closed) return done(EXIT.ok, `epic #${cfg.epic} is open and no close is recorded; nothing to do`);
    if (epicClosed) {
      const x = tracker.reopenIssue(cfg.repo, cfg.epic);
      if (!x.ok) return done(1, `epic #${cfg.epic} could not be reopened: ${x.error}`);
      const me = tracker.login(cfg.repo);
      const c = tracker.comment(cfg.repo, cfg.epic, `**Fleet reopened** by ${me.ok ? me.login : 'unknown'}: ${reason}`);
      if (!c.ok) return done(1, `epic #${cfg.epic} reopened; the comment failed: ${c.error}`);
    }
    state.reopens = [...(state.reopens || []), { at: new Date().toISOString(), reason, was: state.closed || null }];
    state.closed = null;
    store.save(state);
    report.reopened = true;
    return done(EXIT.ok, `reopened: epic #${cfg.epic} is open; the cycle runs again (restart a daemon that stopped on it)`);
  } finally {
    store.unlock();
  }
}

module.exports = { close, reopen, blockers, finalLabels };
