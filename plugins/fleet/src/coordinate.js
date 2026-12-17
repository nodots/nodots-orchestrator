'use strict';

/*
 * fleet coordinate <issue> --reason <text> [--on-branch] [--apply]: start a
 * coordinator session for a package whose blocker lies outside its lane: a fix
 * on the base branch, a file no lane allows, a step a worker session cannot
 * take.
 *
 * --on-branch: the change belongs on the package's own branch (a file outside
 * its lane that its PR must carry, such as a regenerated image). The session
 * works on a detached checkout of origin/<branch> in its own worktree, pushes
 * its commits to <branch> by fast-forward, and opens no PR: the package's PR
 * carries them. Refused while a worker session for the package is live, so two
 * sessions never push to one branch. Without it:
 *
 * The session is not a worker. It runs in a new worktree on a new branch,
 * coord/<package slug>-<UTC stamp>, cut from the target's base; that branch has
 * no SCOPE.json, so the lane hooks do not restrict it. Its prompt carries the
 * package's BLOCKER.md (read from origin/<branch>, when there is one) and the
 * person's reason. It opens its own PR against the base, never pushes to the
 * package's branch, never edits the package's SCOPE.json or labels, and
 * comments on the package issue with what it did and what a person must still
 * do. Same permission mode, budget and model table as a worker, at the
 * strongest tier.
 *
 * A package may have two coordinators at once: one on its branch and one on a
 * coord/ branch. Records: state.coordinators[<issue>] for the coord/ one,
 * state.coordinators["<issue>:branch"] for the on-branch one; coordinatorsOf
 * reads both by issue, so an older record keyed by the bare issue counts by its
 * own onBranch.
 *
 * Refused, nothing written: the issue is not an open package of the epic; a
 * coordinator session for it of the same kind is live; the target is not a trusted workspace;
 * the fleet is closed. With --apply, the session is recorded under
 * state.coordinators[<issue>] and a comment on the issue names who started it
 * and why.
 *
 * Under the cycle lock; another cycle holding it: EXIT.locked.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { run, spawnDetached, processStart, isAlive } = require('./exec');
const scope = require('./scope');
const trust = require('./trust');
const launchMod = require('./launch');
const { EXIT } = require('./cycle');

// The live coordinator records of a package: [{ ...rec }] whose pid is alive.
function liveCoordinators(state, number) {
  return Object.values(state.coordinators || {}).filter(c => Number(c.issue) === Number(number) && c.pid && isAlive(c.pid));
}

function stamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function coordinatorPrompt(cfg, { issue, id, sc, target, branch, blocker, reason, onBranch }) {
  const base = launchMod.baseBranch(target);
  const where = onBranch ? [
    `The change belongs on the package's branch ${sc.branch}. This worktree is a detached checkout of origin/${sc.branch}; no SCOPE.json restricts you here. Follow the repository's own instructions (CLAUDE.md and its standards).`,
    `Commit here and push with: git push origin HEAD:refs/heads/${sc.branch} (a fast-forward; never force). Open no PR: the package's PR carries the commits. Change only what the blocker needs outside the lane; leave the package's own work to its worker.`,
    `Do not edit the package issue's body or labels. Do not change any cell:* or worker:* label. Do not delete or edit BLOCKER.md: the worker answers it when it is relaunched.`,
  ] : [
    `Branch ${branch} is checked out, cut from ${base}. It has no SCOPE.json; the lane hooks do not restrict you. Follow the repository's own instructions (CLAUDE.md and its standards).`,
    `Commit on ${branch}, push it, and open a PR against ${base} whose title starts "[COORD]: ${id}" and whose body says "Refs #${issue.number}" and what it changes and why.`,
    `Do not push to ${sc.branch} or open a PR from it. Do not edit the package issue's body or labels. Do not change any cell:* or worker:* label.`,
  ];
  return [
    `You are a coordinator for work package ${id} (issue #${issue.number} in ${cfg.repo}), working in repository ${target.repo}.`,
    `The package's worker is blocked on something outside its lane (SCOPE.json allowedPaths of branch ${sc.branch}). Resolve the part of the blocker that needs a change outside that lane.`,
    ...where,
    `When done, comment on #${issue.number} in ${cfg.repo} (gh issue comment ${issue.number} --repo ${cfg.repo}) with: ${onBranch ? 'the commits you pushed' : 'the PR'}, what it resolves, and anything that still needs a person (a command you were not permitted to run, a decision). If you were denied a command, name it exactly.`,
    `Read the package with: gh issue view ${issue.number} --repo ${cfg.repo}`,
    `The person who started you says: ${reason}`,
    ...(blocker ? ['', `The worker's BLOCKER.md (origin/${sc.branch}):`, '', blocker] : ['', `The package's branch has no BLOCKER.md; the reason above is the whole ask.`]),
  ].join('\n');
}

function coordinateComment({ by, at, id, branch, reason, onBranch }) {
  return [
    `**Coordinator started** for ${id} by ${by} at ${at}, on branch \`${branch}\`${onBranch ? ' (the package branch)' : ''}.`,
    '',
    `Reason: ${reason}`,
    '',
    onBranch ? 'It pushes its commits to the package branch, opens no PR, and comments here when done.' : `It opens its own PR titled "[COORD]: ${id}" and comments here when done.`,
  ].join('\n');
}

function coordinate(cfg, { issue: number, reason, onBranch = false, apply = false }, { store, tracker }) {
  const report = { issue: number, dryRun: !apply, onBranch, started: null, refusals: [] };
  const done = (exit, summary) => ({ report, exit, summary });
  const refuse = why => { report.refusals.push(why); return done(1, `refused, nothing written: ${why}`); };
  if (typeof reason !== 'string' || !reason.trim()) return done(EXIT.usage, 'coordinate needs --reason <text>; it reaches the session and the issue');

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) return done(EXIT.locked, `another cycle holds the lock: ${lock.reason}`);
  try {
    const state = store.load();
    if (state.closed) return refuse(`the fleet is closed (${state.closed.at}); fleet reopen first`);
    const v = tracker.viewIssue(cfg.repo, number);
    if (!v.ok) return done(EXIT.internal, `#${number} cannot be read: ${v.error}`);
    const iss = v.issue;
    if (scope.partOf(iss.body) !== cfg.epic) return refuse(`#${number} is not a package of epic ${cfg.repo}#${cfg.epic}`);
    if (String(iss.state).toUpperCase() !== 'OPEN') return refuse(`#${number} is ${iss.state}`);
    const d = scope.describe(iss);
    if (!d.scope || !scope.safeBranch(d.scope.branch)) return refuse(`#${number}: its SCOPE.json names no safe branch: ${d.problems.join('; ')}`);
    const id = d.id;
    const sc = d.scope;
    const coords = state.coordinators || {};
    const prior = liveCoordinators(state, number).find(c => Boolean(c.onBranch) === Boolean(onBranch));
    if (prior) return refuse(`${id}: a coordinator session ${onBranch ? 'on its branch' : 'on a coord/ branch'} is live (pid ${prior.pid}, branch ${prior.branch})`);
    const worker = state.sessions[number];
    if (onBranch && worker && ['launching', 'running'].includes(worker.status) && worker.pid && isAlive(worker.pid)) {
      return refuse(`${id}: a worker session is live on ${sc.branch} (pid ${worker.pid}); two sessions never push to one branch: fleet stop ${number} --apply first`);
    }

    const target = launchMod.targetFor(cfg, iss);
    if (!target) return refuse(`${id}: the package names a repo that is not in targets`);
    const t = trust.isTrusted(cfg.bins.git, target.localPath);
    if (!t.trusted) return refuse(`${target.localPath} is not a trusted workspace, so the session's permissions.allow rules would be ignored under -p; ${trust.howToTrust(t)}`);

    const git = args => run(cfg.bins.git, ['-C', target.localPath, ...args], { timeoutMs: 120000 });
    const f = git(['fetch', 'origin', '--prune']);
    if (f.status !== 0) return done(EXIT.internal, `git fetch in ${target.localPath} failed: ${f.error || f.stderr.trim()}`);
    const b = git(['show', `origin/${sc.branch}:.agentic/cells/${sc.branch}/BLOCKER.md`]);
    const blocker = b.status === 0 ? b.stdout.trim() : null;

    if (onBranch) {
      const r = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${sc.branch}`]);
      if (r.status !== 0) return refuse(`${id}: ${sc.branch} is not on origin, so there is no branch to work on`);
    }
    const at = new Date();
    const branch = onBranch ? sc.branch : `coord/${scope.slug(id)}-${stamp(at)}`;
    const worktree = `${scope.worktreePath(cfg.worktreesDir, target.repo, id)}-coord${onBranch ? '-branch' : ''}-${stamp(at)}`;
    const prompt = coordinatorPrompt(cfg, { issue: iss, id, sc, target, branch, blocker, reason: reason.trim(), onBranch });
    const from = onBranch ? `origin/${sc.branch}` : launchMod.baseRef(target);
    report.started = { issue: number, id, branch, worktree, base: launchMod.baseBranch(target), onBranch, blocker: Boolean(blocker), pid: null };
    if (!apply) return done(EXIT.ok, `dry run: would start a coordinator for ${id} (#${number}) on ${branch}${onBranch ? ' (the package branch, detached)' : ` from ${from}`}${blocker ? ', with its BLOCKER.md' : ', no BLOCKER.md on the branch'}; run with --apply`);

    const w = git(onBranch ? ['worktree', 'add', '--detach', worktree, `refs/remotes/origin/${sc.branch}`] : ['worktree', 'add', '-b', branch, worktree, launchMod.baseRef(target)]);
    if (w.status !== 0) return done(1, `${id}: git worktree add failed: ${w.error || w.stderr.trim()}`);
    const logs = path.join(cfg.stateDir, 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const name = `coord-${number}-${stamp(at)}`;
    const sessionId = crypto.randomUUID();
    const args = launchMod.buildArgs(cfg, { prompt, tier: 'strongest', sessionId, target });
    const env = { ...process.env, FLEET_COORDINATOR: String(number), FLEET_PACKAGE: id };
    delete env.CLAUDECODE;
    const rec = { issue: number, id, branch, onBranch, worktree, sessionId, reason: reason.trim(), startedAt: at.toISOString(),
      logPath: path.join(logs, `${name}.log`), exitPath: path.join(logs, `${name}.exit`), pid: null, procStart: null };
    const { pid } = spawnDetached(cfg.bins.claude, args, { cwd: worktree, env, logPath: rec.logPath, exitPath: rec.exitPath });
    rec.pid = pid;
    rec.procStart = processStart(pid);
    // A stale record of the same kind under the other key goes; the new one takes its key.
    const kept = Object.fromEntries(Object.entries(coords).filter(([, c]) => !(Number(c.issue) === number && Boolean(c.onBranch) === Boolean(onBranch))));
    state.coordinators = { ...kept, [onBranch ? `${number}:branch` : number]: rec };
    store.save(state);
    report.started.pid = pid;
    const me = tracker.login(cfg.repo);
    const c = tracker.comment(cfg.repo, number, coordinateComment({ by: me.ok ? me.login : 'unknown', at: rec.startedAt, id, branch, reason: rec.reason, onBranch }));
    return done(EXIT.ok, `started a coordinator for ${id} (#${number}) on ${branch}, pid ${pid}, log ${rec.logPath}${c.ok ? '' : `; the issue comment failed: ${c.error}`}`);
  } finally {
    store.unlock();
  }
}

module.exports = { coordinate, coordinatorPrompt, coordinateComment, stamp, liveCoordinators };
