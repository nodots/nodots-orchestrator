'use strict';

/*
 * fleet relaunch <issue> --reason <text> [--reset-worktree] [--apply]: a person sends a worker
 * back to a package whose branch is already on origin, whatever its cell
 * label: a worker that left a branch and no session (stalled), one whose PR
 * fails CI, or one parked on a BLOCKER.md a person has answered.
 *
 * The cycle re-dispatches only from a session record of its own (reap.js: an
 * exit, a park, a failed verify or review). A package worked before this
 * fleet's state existed, or whose record was lost, has none, and its cell
 * label is derived from the branch (sync-cells.sh), so relabeling it changes
 * nothing. This launches it the cycle's way (launch.js launch): the same
 * preflight, the worktree adopted at origin's head, a session record, and a
 * dispatch entry with reason "relaunch".
 *
 * Refused, nothing written, when: the issue is not a package of the epic, or
 * its SCOPE.json cannot be used; its PR is merged; a worker session for it is
 * live; it has no worker:<id> label of an owned local worker; it lacks
 * agent-ready (a coordinator holds it); its branch is not on origin (a queued
 * package is the cycle's to launch); the WIP cap is full; a local worktree of
 * the branch has commits origin lacks, or cannot be fast-forwarded to it.
 *
 * A record that says launching or running but whose process is gone (the
 * cycle has not reaped it, as when the fleet is stopped) is reaped here, the
 * cycle's way (reap.js), and the relaunch goes on; report.reaped says how it
 * ended. A record whose process group still lives is a live session.
 *
 * --reset-worktree: a local worktree whose commits origin lacks is not a
 * refusal. Its HEAD is kept as branch backup/<package slug>-<sha8> in the
 * host clone, then the worktree is reset to origin/<branch>. Refused, nothing
 * changed, when the worktree has uncommitted changes, or when that backup
 * branch exists at another commit. report.backup names the branch.
 *
 * The reason reaches the worker: the prompt's "The previous attempt ended
 * with:" line carries "a person relaunched it: <reason>". With --apply a
 * comment on the package issue records who relaunched it and why.
 *
 * Under the cycle lock; another cycle holding it: EXIT.locked.
 */

const fs = require('fs');
const path = require('path');
const { isAlive, run } = require('./exec');
const scripts = require('./scripts');
const scope = require('./scope');
const launchMod = require('./launch');
const reapMod = require('./reap');
const { EXIT } = require('./cycle');

const LIVE = ['launching', 'running'];

function relaunchComment({ by, at, id, attempt, reason }) {
  return [
    `**Relaunched** ${id}, attempt ${attempt}, by ${by} at ${at}.`,
    '',
    `Reason: ${reason}`,
  ].join('\n');
}

function relaunch(cfg, { issue: number, reason, resetWorktree = false, apply = false }, { store, tracker }) {
  const report = { issue: number, dryRun: !apply, reaped: null, backup: null, launched: null, refusals: [] };
  const done = (exit, summary) => ({ report, exit, summary });
  const refuse = why => { report.refusals.push(why); return done(1, `refused, nothing written: ${why}`); };
  if (typeof reason !== 'string' || !reason.trim()) return done(EXIT.usage, 'relaunch needs --reason <text>; it reaches the worker and the issue');

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) return done(EXIT.locked, `another cycle holds the lock: ${lock.reason}`);
  try {
    const state = store.load();
    if (state.closed) return refuse(`the fleet is closed (${state.closed.at}); fleet reopen first`);
    const sync = scripts.runSync(cfg, { apply: false, emitPath: path.join(cfg.stateDir, 'sync-state.json') });
    if (sync.status !== 0 || !sync.state) return done(EXIT.internal, `sync-cells.sh exited ${sync.status === null ? sync.error : sync.status}: ${String(sync.stderr || '').trim().split('\n')[0] || 'no stderr'}`);
    const synced = sync.state.issues.find(i => i.number === number);
    if (!synced) return refuse(`#${number} is not a package of epic ${cfg.repo}#${cfg.epic}`);

    const v = tracker.viewIssue(cfg.repo, number);
    if (!v.ok) return done(EXIT.internal, `#${number} cannot be read: ${v.error}`);
    const iss = v.issue;
    if (String(iss.state).toUpperCase() !== 'OPEN') return refuse(`#${number} is ${iss.state}`);
    const d = scope.describe(iss);
    if (d.problems.length) return refuse(`#${number} ${d.id || ''}: its SCOPE.json cannot be used: ${d.problems.join('; ')}`.replace('  ', ' '));
    const id = d.id;
    const sc = d.scope;
    if (synced.pr && String(synced.pr.state).toUpperCase() === 'MERGED') return refuse(`${id}: PR #${synced.pr.number} is merged`);

    const prior = state.sessions[number];
    if (prior && LIVE.includes(prior.status) && prior.pid && isAlive(prior.pid)) {
      return refuse(`${id}: a worker session is live (pid ${prior.pid}); fleet stop ${number} --apply first`);
    }
    const onBranch = require('./coordinate').liveCoordinators(state, number).find(c => c.onBranch);
    if (onBranch) return refuse(`${id}: a coordinator is working on ${sc.branch} (pid ${onBranch.pid}); two sessions never push to one branch: wait for it to end`);
    if (prior && LIVE.includes(prior.status)) {
      const sub = { sessions: { [number]: prior }, vanished: state.vanished };
      const r = reapMod.reap(cfg, sub, [], Date.now(), () => Boolean(synced.blockerOnBranch));
      if (r.live.length) return refuse(`${id}: a worker session is live (pid ${prior.pid}); fleet stop ${number} --apply first`);
      state.vanished = sub.vanished;
      report.reaped = r.reaped[0] ? { outcome: r.reaped[0].outcome, detail: r.reaped[0].detail } : null;
    }

    const labels = iss.labels || [];
    if (!labels.includes('agent-ready')) return refuse(`${id}: no agent-ready label; a coordinator holds it`);
    const owned = Object.entries(cfg.workers).filter(([, w]) => w.mode === 'local').map(([k]) => k);
    const named = labels.filter(l => l.startsWith('worker:')).map(l => l.slice('worker:'.length));
    const workerId = named.find(w => owned.includes(w));
    if (!workerId) return refuse(`${id}: no worker: label of an owned local worker (${named.length ? `has ${named.join(', ')}` : 'none'}; owned: ${owned.join(', ') || 'none'})`);
    if (!synced.branchExists) return refuse(`${id}: branch ${sc.branch} is not on origin; a queued package is the cycle's to launch`);

    const live = Object.values(state.sessions).filter(s => LIVE.includes(s.status) && s.pid && isAlive(s.pid)).length;
    if (live >= cfg.wipCap) return refuse(`the WIP cap is full: ${live} live of ${cfg.wipCap}`);

    const dispatches = state.dispatches[id] || [];
    const attempt = Math.max(dispatches.length, prior ? prior.attempt || 0 : 0) + 1;
    const tier = (prior && prior.tier) || (dispatches.length ? dispatches[dispatches.length - 1].tier : 'default');
    const req = { issue: iss, id, sc, workerId, attempt, tier, reason: `a person relaunched it: ${reason.trim()}`, dryRun: !apply };

    const target = launchMod.targetFor(cfg, iss);
    if (!target) return refuse(`${id}: the package names a repo that is not in targets`);
    if (apply) {
      // The branch at origin's head: the adopt path of launch() pushes a local
      // worktree's commits and never pulls, so a worktree behind origin (a
      // rebase, a person's push) is brought up first, by fast-forward only.
      const f = run(cfg.bins.git, ['-C', target.localPath, 'fetch', 'origin', '--prune'], { timeoutMs: 120000 });
      if (f.status !== 0) return done(EXIT.internal, `git fetch in ${target.localPath} failed: ${f.error || f.stderr.trim()}`);
      const worktree = scope.worktreePath(cfg.worktreesDir, target.repo, id);
      if (fs.existsSync(worktree)) {
        const ahead = run(cfg.bins.git, ['-C', worktree, 'rev-list', '--count', `origin/${sc.branch}..HEAD`]);
        if (ahead.status !== 0) return refuse(`${worktree}: cannot compare with origin/${sc.branch}: ${ahead.error || ahead.stderr.trim()}`);
        const n = Number(ahead.stdout.trim());
        if (n > 0 && !resetWorktree) return refuse(`${worktree} has ${n} commit(s) origin/${sc.branch} lacks; push or drop them first, or relaunch with --reset-worktree to keep them on a backup branch`);
        if (n > 0) {
          const g = args => run(cfg.bins.git, ['-C', worktree, ...args]);
          const dirty = g(['status', '--porcelain']);
          if (dirty.status !== 0 || dirty.stdout.trim()) return refuse(`${worktree} has uncommitted changes; --reset-worktree keeps commits only: commit or discard them first`);
          const head = g(['rev-parse', 'HEAD']).stdout.trim();
          const name = `backup/${scope.slug(id)}-${head.slice(0, 8)}`;
          const had = g(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
          if (had.status === 0 && had.stdout.trim() !== head) return refuse(`branch ${name} exists at another commit; delete or rename it first`);
          if (had.status !== 0) {
            const b = g(['branch', name, head]);
            if (b.status !== 0) return refuse(`${worktree}: git branch ${name} failed: ${b.error || b.stderr.trim()}`);
          }
          const r = g(['reset', '--hard', '-q', `origin/${sc.branch}`]);
          if (r.status !== 0) return refuse(`${worktree}: git reset --hard origin/${sc.branch} failed: ${r.error || r.stderr.trim()}; the commits are on ${name}`);
          report.backup = { branch: name, head, commits: n };
        }
      }
      const co = launchMod.checkoutWorktree(cfg, { target, id, sc });
      if (!co.ok) return refuse(`${id}: ${co.error}`);
    }

    const persist = rec => { state.sessions[rec.issue] = rec; if (apply) store.save(state); };
    const out = launchMod.launch(cfg, tracker, store, req, persist);
    if (!out.ok) return done(1, `launch-${out.stage}: ${out.error}`);
    report.launched = { issue: number, id, worker: workerId, attempt, tier, branch: sc.branch, worktree: out.session.worktree, pid: out.session.pid || null };
    const was = (report.reaped ? `${id}'s ended session reaped (${report.reaped.outcome}); ` : '')
      + (report.backup ? `${report.backup.commits} local commit(s) kept on ${report.backup.branch}, worktree reset to origin/${sc.branch}; ` : '');
    if (!apply) return done(EXIT.ok, `${was}dry run: would relaunch ${id} (#${number}) on ${sc.branch} as worker ${workerId}, attempt ${attempt}; run with --apply`);

    const at = new Date().toISOString();
    if (!state.dispatches[id]) state.dispatches[id] = [];
    state.dispatches[id].push({ n: attempt, tier, reason: 'relaunch', note: reason.trim(), runId: out.session.sessionId || null, ts: at });
    store.save(state);
    const me = tracker.login(cfg.repo);
    const c = tracker.comment(cfg.repo, number, relaunchComment({ by: me.ok ? me.login : 'unknown', at, id, attempt, reason: reason.trim() }));
    return done(EXIT.ok, `${was}relaunched ${id} (#${number}) as worker ${workerId}, attempt ${attempt}, pid ${out.session.pid}${c.ok ? '' : `; the issue comment failed: ${c.error}`}`);
  } finally {
    store.unlock();
  }
}

module.exports = { relaunch, relaunchComment };
