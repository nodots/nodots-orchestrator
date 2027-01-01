'use strict';

// The Now view's two PR actions (A1.1), each through the action runner (one
// action per fleet at a time, 409 naming the running one; each logged as one
// line to <stateDir>/ui-actions.jsonl). Body { issue, head }: the package's
// issue number and the 40-character head sha the operator saw. The packages
// are read fresh before anything runs, and the action is refused (409) when
// the PR is not open or its head is not the one in the body: the operator acts
// on what they saw.
//
//   POST /api/fleets/:id/actions/merge         gh pr merge --merge
//        --match-head-commit <head>. Refused unless the PR is ready ([READY]:,
//        no draft) with every check passed; and while a worker is live on the
//        package, while it is cell:awaiting-reviewer or cell:awaiting-lab, or
//        when the PR's base, read fresh, is not the target's base branch
//        (launch.baseBranch): the rules the cycle's own merge keeps.
//   POST /api/fleets/:id/actions/rerun-checks  gh run rerun --failed for each
//        failed workflow run of the head. The whole of `gh run list` output is
//        parsed; output that is not JSON is a 502.
//
// Both read the PR fresh first (`gh pr view --json isCrossRepository,headRefOid`)
// and answer 409 naming the fork unless isCrossRepository is exactly false, and
// 409 when its head is not the body's; a read that fails or is not JSON is a 502.
// A Gitea PR is a 409 naming the forge, before any such read. A peer is a 403 (actions.js). The only
// values from the request that reach a command are the issue number and the
// head, both checked.
const { spawn } = require('child_process');
const { model, httpError } = require('../model');
const { runExclusive, running } = require('../actions');
const { Tracker } = require('../../tracker');
const { baseBranch } = require('../../launch');

const TIMEOUT_MS = 120000;
const TAIL = 4096;
const SHA = /^[0-9a-f]{40}$/;
const HOLD_LABELS = ['cell:awaiting-reviewer', 'cell:awaiting-lab'];
const FAILED = ['failure', 'timed_out', 'cancelled', 'startup_failure'];

function bodyOf(json, name) {
  const b = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  const usage = `${name} needs a body { "issue": <issue number>, "head": "<40-character head sha>" }`;
  if (!Number.isSafeInteger(b.issue) || b.issue <= 0) throw httpError(400, `${usage}; issue must be a positive integer`);
  if (typeof b.head !== 'string' || !SHA.test(b.head)) throw httpError(400, `${usage}; head must be 40 lowercase hexadecimal characters`);
  return { issue: b.issue, head: b.head };
}

// gh as a child, never through a shell. stdout is kept whole in `stdout`
// (a JSON list must be parsed whole); the tails are what the log keeps.
function gh(fleet, args) {
  const bin = (fleet.config.bins && fleet.config.bins.gh) || 'gh';
  return new Promise(resolve => {
    let out = '';
    let err = '';
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => p.kill('SIGTERM'), TIMEOUT_MS);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(t); resolve({ args: ['gh', ...args], exit: null, stdout: out, stdoutTail: out.slice(-TAIL), stderrTail: `${err}${e.message}`.slice(-TAIL) }); });
    p.on('close', code => { clearTimeout(t); resolve({ args: ['gh', ...args], exit: code, stdout: out, stdoutTail: out.slice(-TAIL), stderrTail: err.slice(-TAIL) }); });
  });
}

const strip = r => { const { stdout, ...rest } = r; return rest; };

function isGitea(fleet, repo) {
  const f = fleet.config.forges && fleet.config.forges[repo];
  return Boolean(f && f.type === 'gitea');
}

const short = sha => String(sha).slice(0, 7);

// The package row, read fresh, after the single-flight check: while another
// action runs, its 409 answers with no tracker read.
async function packageOf(fleet, issue) {
  const cur = running(fleet);
  if (cur) throw httpError(409, `fleet ${fleet.id}: ${cur.action} is running (started ${cur.at}); one action at a time`);
  const p = (await model.packages(fleet, { refresh: true })).packages.find(r => r.issue === issue);
  if (!p) throw httpError(404, `#${issue} is not a package of epic #${fleet.config.epic}`);
  return p;
}

// The package's open PR at the head the operator saw, or a 409 saying which.
function seenPr(p, head, action) {
  const pr = p.pr && p.pr.state === 'OPEN' ? p.pr : null;
  if (!pr) throw httpError(409, `${p.id} (#${p.issue}) has no open PR to ${action}`);
  if (pr.head !== head) throw httpError(409, `${pr.repo}#${pr.number} is at ${short(pr.head)}, not ${short(head)}; it moved since you looked, so nothing was done`);
  return pr;
}

function refuseGitea(fleet, pr, action) {
  if (isGitea(fleet, pr.repo)) throw httpError(409, `${pr.repo} is on Gitea; ${action} there`);
}

// The PR, read fresh, is the package's own and at the head the operator saw. A
// package row's PR is matched by head branch name alone, and a fork's PR carries
// the same name: only an isCrossRepository of exactly false passes. A read that
// fails or is not JSON is a 502.
async function refuseFork(fleet, pr, head, action) {
  const r = await gh(fleet, ['pr', 'view', String(pr.number), '--repo', pr.repo, '--json', 'isCrossRepository,headRefOid']);
  if (r.exit !== 0) throw httpError(502, `${pr.repo}#${pr.number} could not be read: ${(r.stderrTail.trim() || `gh exited ${r.exit}`)}; nothing was done`);
  let v;
  try { v = JSON.parse(r.stdout); } catch (e) { throw httpError(502, `gh pr view for ${pr.repo}#${pr.number} answered not JSON (${r.stdout.length} characters): ${e.message}; nothing was done`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw httpError(502, `gh pr view for ${pr.repo}#${pr.number} answered JSON that is not an object; nothing was done`);
  if (v.isCrossRepository !== false) throw httpError(409, `${pr.repo}#${pr.number} is from a fork (isCrossRepository is ${JSON.stringify(v.isCrossRepository)}), not a branch of ${pr.repo}; it is not the package's PR, so it is not ${action} from here`);
  if (v.headRefOid !== head) throw httpError(409, `${pr.repo}#${pr.number} is at ${short(v.headRefOid)}, not ${short(head)}; it moved since you looked, so nothing was done`);
}

// Whether a worker is live on the package: a session record that is alive.
function liveWorker(fleet, issue) {
  const s = model.sessions(fleet).sessions.find(x => x.issue === issue);
  return Boolean(s && s.alive);
}

module.exports = [
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/merge',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      running(fleet);   // a peer is a 403 before the body is read
      const { issue, head } = bodyOf(json, 'merge');
      const p = await packageOf(fleet, issue);
      const pr = seenPr(p, head, 'merge');
      refuseGitea(fleet, pr, 'merge it');
      await refuseFork(fleet, pr, head, 'merged');
      const why = [];
      if (!pr.ready) why.push(pr.isDraft ? 'it is a draft' : 'its title does not start [READY]:');
      if (!pr.ci) why.push('no check result is known for its head');
      else if (pr.ci.fail || pr.ci.pending || pr.ci.state !== 'SUCCESS' || !pr.ci.pass) why.push(`its checks are ${pr.ci.state} (${pr.ci.pass} pass, ${pr.ci.fail} fail, ${pr.ci.pending} pending)`);
      if (liveWorker(fleet, issue)) why.push('a worker is live on it');
      if (HOLD_LABELS.includes(p.status)) why.push(`the package is ${p.status}; the cycle's own merge waits for it to leave that stage`);
      const target = fleet.config.targets.find(t => t.repo === pr.repo);
      if (!target) why.push(`${pr.repo} is not a target of this fleet`);
      if (why.length) throw httpError(409, `${pr.repo}#${pr.number} is not merged: ${why.join('; ')}`);
      // The base, read fresh: the list's is as old as the last read.
      const v = new Tracker(fleet.config.bins, fleet.config.forges).viewPull(pr.repo, pr.number);
      if (!v.ok) throw httpError(502, `${pr.repo}#${pr.number} could not be read: ${v.error}; not merged`);
      const want = baseBranch(target);
      if (String(v.pull.state).toUpperCase() !== 'OPEN') throw httpError(409, `${pr.repo}#${pr.number} is ${v.pull.state}, not open`);
      if (v.pull.baseRefName !== want) throw httpError(409, `${pr.repo}#${pr.number} targets ${v.pull.baseRefName || 'an unknown base'}, not ${want}; it is not merged from here`);
      if (v.pull.headRefOid !== head) throw httpError(409, `${pr.repo}#${pr.number} is at ${short(v.pull.headRefOid)}, not ${short(head)}; it moved since you looked, so nothing was done`);
      return runExclusive(fleet, 'merge', async () => strip(await gh(fleet, ['pr', 'merge', String(pr.number), '--repo', pr.repo, '--merge', '--match-head-commit', head])));
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/rerun-checks',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      running(fleet);   // a peer is a 403 before the body is read
      const { issue, head } = bodyOf(json, 'rerun-checks');
      const p = await packageOf(fleet, issue);
      const pr = seenPr(p, head, 'rerun checks on');
      refuseGitea(fleet, pr, 'rerun its checks');
      await refuseFork(fleet, pr, head, 'rerun');
      return runExclusive(fleet, 'rerun-checks', async () => {
        const list = await gh(fleet, ['run', 'list', '--repo', pr.repo, '--commit', head, '--json', 'databaseId,conclusion,name', '--limit', '1000']);
        if (list.exit !== 0) return strip(list);
        let runs;
        try { runs = JSON.parse(list.stdout); } catch (e) { throw httpError(502, `gh run list for ${pr.repo}@${short(head)} answered no JSON (${list.stdout.length} characters): ${e.message}`); }
        if (!Array.isArray(runs)) throw httpError(502, `gh run list for ${pr.repo}@${short(head)} answered JSON that is not a list`);
        const failed = runs.filter(r => FAILED.includes(r.conclusion) && Number.isSafeInteger(r.databaseId));
        if (!failed.length) return { args: list.args, exit: 1, stdoutTail: '', stderrTail: `no failed workflow run on ${pr.repo}@${short(head)}` };
        const lines = [];
        let exit = 0;
        for (const r of failed) {
          const x = await gh(fleet, ['run', 'rerun', String(r.databaseId), '--repo', pr.repo, '--failed']);
          lines.push(`${r.name} (run ${r.databaseId}): ${x.exit === 0 ? 'rerun requested' : `failed: ${x.stderrTail.trim()}`}`);
          if (x.exit !== 0) exit = 1;
        }
        return { args: ['gh', 'run', 'rerun', '--failed', ...failed.map(r => String(r.databaseId))], exit, stdoutTail: lines.join('\n').slice(-TAIL), stderrTail: '' };
      });
    },
  },
];
