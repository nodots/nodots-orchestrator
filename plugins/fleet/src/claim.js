'use strict';

/*
 * fleet claim <issue> <worker> (X1.3): an external worker starts on the
 * package fleet assigned it.
 *
 * The cycle labels a package worker:<id> for an external worker but launches
 * only local ones. A claim is the external worker's operator taking that
 * assignment: the same preflight, worktree, "<ID>: scope" commit, plain push
 * and prompt as a launch (launch.js), then a claude session on this machine.
 * Fleet keeps no session record for it; the worker is not fleet's to reap.
 *
 * Every refusal changes nothing: the checks run before the worktree exists,
 * and the push is the claim, so a branch already on origin is someone else's.
 * A failure after the worktree is cut (a push rejected in the race window, an
 * interactive claude that does not start) is not a refusal: what exists is
 * left in place and the message says so, as launch() leaves it.
 * A worker:<id> label is trusted only when a coordinator applied it (X0.3).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { spawnDetached } = require('./exec');
const scope = require('./scope');
const provenance = require('./provenance');
const launchMod = require('./launch');

// A claim's own refusal carries source 'claim'; one from launch.js (preflight,
// prepareWorktree) is passed through as it is, and is named launch-<stage>
// like the cycle's alarm for the same refusal.
const refuse = (stage, error) => ({ ok: false, stage, error, source: 'claim' });

// claim(cfg, { issue, worker, dryRun, interactive }, deps) ->
//   { ok, dryRun, plan, prompt } | { ok, plan, prompt, pid, logPath } | { ok, plan, prompt, status }
//   | { ok:false, stage, error }
// deps: { tracker }. plan: { issue, id, worktree, branch, base, identity, session, lane }.
function claim(cfg, { issue: number, worker, dryRun, interactive }, deps) {
  const { tracker } = deps;

  const w = Object.prototype.hasOwnProperty.call(cfg.workers, worker) ? cfg.workers[worker] : null;
  if (!w) return refuse('worker-unknown', `worker ${worker} is not in workers (${cfg.workerIds.join(', ')})`);
  if (w.mode !== 'external') return refuse('worker-not-external', `worker ${worker} is ${w.mode}; fleet launches it with fleet cycle, and only an external worker claims its package`);

  const v = tracker.viewIssue(cfg.repo, number);
  if (!v.ok) return refuse('issue-unreadable', `cannot read #${number} in ${cfg.repo}: ${v.error}`);
  const issue = v.issue;
  if (String(issue.state).toUpperCase() !== 'OPEN') return refuse('issue-closed', `#${number} is not open (${String(issue.state).toLowerCase()})`);
  if (!issue.labels.includes('agent-ready')) return refuse('not-agent-ready', `#${number} is not labeled agent-ready`);
  if (!issue.labels.includes(`worker:${worker}`)) return refuse('not-assigned', `#${number} is not labeled worker:${worker}; it is not assigned to worker ${worker}`);

  // Only a coordinator's agent-ready and worker:<id> are an assignment. A
  // timeline that cannot be read is refused: fail closed, as the cycle holds.
  if (cfg.coordinators.length) {
    const p = provenance.foreign(cfg, [issue], tracker);
    if (p.errors.length) return refuse('provenance-unreadable', `#${number}: the timeline cannot be read, so who applied its labels is unknown: ${p.errors[0].error}`);
    const bad = p.flagged.find(f => f.label === 'agent-ready' || f.label === `worker:${worker}`);
    if (bad) return refuse('label-foreign', `${bad.label} on #${number} was applied by ${bad.actor === null ? 'an unknown account (no labeled event by a known login)' : bad.actor}, not a coordinator (${cfg.coordinators.join(', ')})`);
  }

  const d = scope.describe(issue);
  if (d.problems.length) return refuse('scope-invalid', `#${number} ${d.id}: ${d.problems.join('; ')}`);
  const { id, scope: sc } = d;

  const target = launchMod.targetFor(cfg, issue);
  if (!target) return refuse('target', `package names a repo that is not in targets: ${launchMod.declaredRepo(issue.body, cfg.repo)}`);

  const remote = tracker.remoteBranchExists(target.localPath, sc.branch);
  if (!remote.ok) return refuse('ls-remote', `cannot read origin of ${target.localPath}: ${remote.error}`);
  if (remote.exists) return refuse('branch-held', `branch ${sc.branch} already exists on origin: another worker holds it; its own worker resumes with \`fleet claim --resume\``);

  const worktree = scope.worktreePath(cfg.worktreesDir, target.repo, id);
  if (fs.existsSync(worktree)) return refuse('worktree-exists', `${worktree} exists; a claim cuts a new worktree and never adopts one`);

  // The launch preflight, identity included; its refusal is the claim's.
  const pre = launchMod.preflight(cfg, target, issue, sc, { tracker, id });
  if (!pre.ok) return pre;
  const standards = pre.standards ? { manifest: pre.standards } : null;

  const plan = {
    issue: number, id, worktree, branch: sc.branch, base: launchMod.baseRef(target),
    identity: `${pre.identity.name} <${pre.identity.email}>`,
    session: interactive ? 'interactive' : 'headless',
    lane: launchMod.laneScope(target, sc),
  };
  const promptFor = wt => launchMod.buildPrompt(cfg, { issue, id, sc, workerId: worker, target, attempt: 1, worktree: wt, standards });

  if (dryRun) return { ok: true, dryRun: true, plan, prompt: promptFor(worktree) };

  const prep = launchMod.prepareWorktree(cfg, tracker, { target, id, sc, identity: pre.identity });
  if (!prep.ok) return prep;

  const prompt = promptFor(prep.worktree);
  const env = launchMod.workerEnv({ workerId: worker, issue, id });

  if (interactive) {
    const r = spawnSync(cfg.bins.claude, [prompt], { cwd: prep.worktree, env, stdio: 'inherit' });
    if (r.error) return refuse('session', `${cfg.bins.claude} did not start in ${prep.worktree}: ${r.error.message}; the branch is pushed and the worktree kept`);
    return { ok: true, plan, prompt, status: r.status === null ? 1 : r.status };
  }

  const dir = path.join(cfg.stateDir, 'claims');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${scope.slug(id)}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const logPath = `${base}.log`;
  const exitPath = `${base}.exit`;
  const tier = (sc.execution && sc.execution.model) || 'default';
  const args = launchMod.buildArgs(cfg, { prompt, tier, sessionId: crypto.randomUUID() });
  const { pid } = spawnDetached(cfg.bins.claude, args, { cwd: prep.worktree, env, logPath, exitPath });
  return { ok: true, plan, prompt, pid, logPath, exitPath };
}

module.exports = { claim };
