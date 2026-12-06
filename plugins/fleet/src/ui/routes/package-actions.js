'use strict';

// The Now view's package actions, each through the action runner (one action
// per fleet at a time, 409 naming the running one; each logged to
// <stateDir>/ui-actions.jsonl). Body { issue } names a package of the epic; the
// read model is read fresh (refresh) before anything runs.
//
//   POST /api/fleets/:id/actions/merge         { issue } gh pr merge --merge
//        --match-head-commit <head>: only a package PR that is open, not a
//        draft, with every check passed at the head the model read. A push
//        after the read fails the merge instead of landing unchecked.
//   POST /api/fleets/:id/actions/rerun-checks  { issue } gh run rerun --failed,
//        for each failed workflow run on the PR's head. GitHub only.
//   POST /api/fleets/:id/actions/relaunch      { issue, reason, resetWorktree? }
//        fleet relaunch <issue> --reason <reason> [--reset-worktree] --apply
//        (src/relaunch.js)
//   POST /api/fleets/:id/actions/fix-scope     { issue } fleet fix-scope <issue>
//        --apply (src/scope-fix.js): only a package whose SCOPE.json has a problem
//   POST /api/fleets/:id/actions/lane          { issue, allow?, disallow?, forbid?,
//        unforbid?, reason? } fleet lane <issue> --allow <g> ... --apply
//        (src/lane.js): each list of globs, at least one glob in all
//   POST /api/fleets/:id/actions/coordinate    { issue, reason, onBranch? } fleet
//        coordinate <issue> --reason <reason> [--on-branch] --apply
//        (src/coordinate.js): not a merged package; onBranch true, the change
//        goes on the package's branch, so not while its worker is live
//   POST /api/fleets/:id/actions/allow         { repo, rules, issue?, reason? }
//        adds each permission rule to targets[<repo>].workerAllow in the config
//        file (the checks and the save of PUT /config: a backup, validate, an
//        atomic write, doctor), then, with issue and reason, fleet relaunch
//        <issue> --reason <reason> --apply, so the worker starts with them
//
// Refused before anything runs or is logged: 400 a body without a positive
// integer issue (or, for relaunch, a reason as resume's); 404 the issue is not
// a package of the epic; 409 the package's state does not allow the action,
// with why.
const { spawn } = require('child_process');
const { model, httpError } = require('../model');
const { runExclusive, runFleet, running } = require('../actions');
const configSave = require('./config-save');

const MAX_RULES = 10;
const PERMISSION_RULE = /^[A-Za-z][A-Za-z0-9_]*(\([^()\n]+\))?$/;

const MAX_REASON = 500;
const TIMEOUT_MS = 120000;

const MAX_GLOBS = 20;
const MAX_GLOB = 300;
const LANE_LISTS = ['allow', 'disallow', 'forbid', 'unforbid'];

// The lane edit's lists: each absent or an array of non-blank strings; at least
// one glob in all. A glob beginning "-" is refused, so it cannot read as a flag.
function lanesOf(json) {
  const b = bodyOf(json);
  const out = {};
  for (const k of LANE_LISTS) {
    const v = b[k] === undefined ? [] : b[k];
    if (!Array.isArray(v) || v.length > MAX_GLOBS || v.some(g => typeof g !== 'string' || !g.trim() || g.length > MAX_GLOB || g.startsWith('-') || g.includes('\0'))) {
      throw httpError(400, `${k} must be a list of at most ${MAX_GLOBS} globs, each 1 to ${MAX_GLOB} characters, not beginning "-"`);
    }
    out[k] = v;
  }
  if (!LANE_LISTS.some(k => out[k].length)) throw httpError(400, 'lane needs at least one glob in allow, disallow, forbid or unforbid');
  return out;
}

function bodyOf(json) {
  return json && typeof json === 'object' && !Array.isArray(json) ? json : {};
}

function issueOf(json, name) {
  const n = bodyOf(json).issue;
  if (!Number.isSafeInteger(n) || n <= 0) throw httpError(400, `${name} needs a body { "issue": <issue number> }`);
  return n;
}

function reasonOf(json, name = 'relaunch') {
  const r = bodyOf(json).reason;
  if (typeof r !== 'string') throw httpError(400, `${name} needs a body { "issue": <n>, "reason": "<text>" }; the reason reaches the session`);
  if (!r.trim()) throw httpError(400, 'reason must not be blank');
  if (r.length > MAX_REASON) throw httpError(400, `reason is ${r.length} characters; the limit is ${MAX_REASON}`);
  if (r.includes('\0')) throw httpError(400, 'reason must not contain a NUL character');
  return r;
}

// gh as a child, never through a shell; { args, exit, stdoutTail, stderrTail }.
function gh(fleet, args) {
  const bin = (fleet.config.bins && fleet.config.bins.gh) || 'gh';
  return new Promise(resolve => {
    let out = '';
    let err = '';
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => p.kill('SIGTERM'), TIMEOUT_MS);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(t); resolve({ args: ['gh', ...args], exit: null, stdoutTail: out, stderrTail: `${err}${e.message}` }); });
    p.on('close', code => { clearTimeout(t); resolve({ args: ['gh', ...args], exit: code, stdoutTail: out.slice(-4096), stderrTail: err.slice(-4096) }); });
  });
}

function isGitea(fleet, repo) {
  const f = fleet.config.forges && fleet.config.forges[repo];
  return Boolean(f && f.type === 'gitea');
}

// The package row, read fresh, after the single-flight check: while another
// action runs, its 409 answers with no tracker read.
async function packageOf(fleet, issue) {
  const cur = running(fleet);
  if (cur) throw httpError(409, `fleet ${fleet.id}: ${cur.action} is running (started ${cur.at}); one action at a time`);
  const p = (await model.packages(fleet, { refresh: true })).packages.find(r => r.issue === issue);
  if (!p) throw httpError(404, `#${issue} is not a package of epic #${fleet.config.epic}`);
  return p;
}

function openPr(p, action) {
  const pr = p.pr && p.pr.state === 'OPEN' ? p.pr : null;
  if (!pr) throw httpError(409, `${p.id} (#${p.issue}) has no open PR to ${action}`);
  return pr;
}

module.exports = [
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/merge',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json, 'merge');
      const p = await packageOf(fleet, issue);
      const pr = openPr(p, 'merge');
      const why = [];
      if (pr.isDraft) why.push('it is a draft');
      if (!pr.ci) why.push('no check result is known for its head');
      else if (pr.ci.fail || pr.ci.pending || pr.ci.state !== 'SUCCESS') why.push(`its checks are ${pr.ci.state} (${pr.ci.pass} pass, ${pr.ci.fail} fail, ${pr.ci.pending} pending)`);
      if (why.length) throw httpError(409, `${pr.repo}#${pr.number} is not merged: ${why.join('; ')}`);
      return runExclusive(fleet, 'merge', () => gh(fleet, ['pr', 'merge', String(pr.number), '--repo', pr.repo, '--merge', '--match-head-commit', pr.head]));
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/rerun-checks',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json, 'rerun-checks');
      const p = await packageOf(fleet, issue);
      const pr = openPr(p, 'rerun checks on');
      if (isGitea(fleet, pr.repo)) throw httpError(409, `${pr.repo} is on Gitea; rerun its checks there`);
      return runExclusive(fleet, 'rerun-checks', async () => {
        const list = await gh(fleet, ['run', 'list', '--repo', pr.repo, '--commit', pr.head, '--json', 'databaseId,conclusion,name', '--limit', '100']);
        if (list.exit !== 0) return list;
        let runs;
        try { runs = JSON.parse(list.stdoutTail); } catch (e) { return { ...list, exit: 1, stderrTail: `gh run list answered no JSON: ${e.message}` }; }
        const failed = runs.filter(r => ['failure', 'timed_out', 'cancelled', 'startup_failure'].includes(r.conclusion));
        if (!failed.length) return { args: list.args, exit: 1, stdoutTail: '', stderrTail: `no failed workflow run on ${pr.repo}@${pr.head.slice(0, 7)}` };
        const lines = [];
        let exit = 0;
        for (const r of failed) {
          const x = await gh(fleet, ['run', 'rerun', String(r.databaseId), '--repo', pr.repo, '--failed']);
          lines.push(`${r.name} (run ${r.databaseId}): ${x.exit === 0 ? 'rerun requested' : `failed: ${x.stderrTail.trim()}`}`);
          if (x.exit !== 0) exit = 1;
        }
        return { args: ['gh', 'run', 'rerun', '--failed', ...failed.map(r => String(r.databaseId))], exit, stdoutTail: lines.join('\n'), stderrTail: '' };
      });
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/fix-scope',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json, 'fix-scope');
      const p = await packageOf(fleet, issue);
      if (!p.problems.length) throw httpError(409, `${p.id} (#${issue}): its SCOPE.json has no problem`);
      return runExclusive(fleet, 'fix-scope', () => runFleet(fleet, ['fix-scope', String(issue), '--apply']));
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/lane',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json, 'lane');
      const lists = lanesOf(json);
      const reason = bodyOf(json).reason === undefined ? '' : reasonOf(json, 'lane');
      const p = await packageOf(fleet, issue);
      if (p.merged) throw httpError(409, `${p.id} (#${issue}) is merged`);
      const args = ['lane', String(issue)];
      for (const k of LANE_LISTS) for (const g of lists[k]) args.push(`--${k}`, g);
      if (reason) args.push('--reason', reason);
      args.push('--apply');
      return runExclusive(fleet, 'lane', () => runFleet(fleet, args));
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/coordinate',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json, 'coordinate');
      const reason = reasonOf(json, 'coordinate');
      const p = await packageOf(fleet, issue);
      if (p.merged) throw httpError(409, `${p.id} (#${issue}) is merged`);
      const onBranch = bodyOf(json).onBranch;
      if (onBranch !== undefined && typeof onBranch !== 'boolean') throw httpError(400, 'onBranch must be true or false');
      if (onBranch && p.sessionLive) throw httpError(409, `${p.id} (#${issue}) has a live worker session on its branch; stop it first`);
      return runExclusive(fleet, 'coordinate', () => runFleet(fleet, ['coordinate', String(issue), '--reason', reason, ...(onBranch ? ['--on-branch'] : []), '--apply']));
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/allow',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const b = bodyOf(json);
      const rules = b.rules;
      if (!Array.isArray(rules) || !rules.length || rules.length > MAX_RULES || rules.some(r => typeof r !== 'string' || !PERMISSION_RULE.test(r))) {
        throw httpError(400, `allow needs { "repo", "rules": [1 to ${MAX_RULES} permission rules such as "Bash(docker compose *)"] }`);
      }
      const idx = fleet.config.targets.findIndex(t => t.repo === b.repo);
      if (idx < 0) throw httpError(400, `repo must be one of the fleet's targets: ${fleet.config.targets.map(t => t.repo).join(', ')}`);
      const relaunch = b.issue !== undefined;
      let issue = null;
      let reason = null;
      if (relaunch) {
        issue = issueOf(json, 'allow');
        reason = reasonOf(json, 'allow');
        const p = await packageOf(fleet, issue);
        if (p.merged) throw httpError(409, `${p.id} (#${issue}) is merged`);
        if (p.sessionLive) throw httpError(409, `${p.id} (#${issue}) has a live worker session; stop it first`);
        if ((p.coordinators || []).some(c => c.onBranch)) throw httpError(409, `${p.id} (#${issue}) has a coordinator working on its branch; wait for it to end`);
      } else {
        const cur = running(fleet);
        if (cur) throw httpError(409, `fleet ${fleet.id}: ${cur.action} is running (started ${cur.at}); one action at a time`);
      }
      const raw = configSave.readRaw(fleet.file);
      const t = raw.targets[idx];
      const had = Array.isArray(t.workerAllow) ? t.workerAllow : [];
      const added = rules.filter((r, i) => rules.indexOf(r) === i && !had.includes(r));
      const body = { ...raw, targets: raw.targets.map((x, i) => (i === idx ? { ...x, workerAllow: [...had, ...added] } : x)) };
      if (added.length) configSave.check(fleet.file, body);
      const entry = fleets.find(f => f.file === fleet.file);
      return runExclusive(fleet, 'allow', async () => {
        const lines = [];
        if (added.length) {
          const s = await configSave.save(entry, body);
          lines.push(`${b.repo}: workers may now run ${added.join(', ')} (config saved; backup ${s.backup})`);
        } else lines.push(`${b.repo}: workers already have ${rules.join(', ')}`);
        if (!relaunch) return { args: ['allow', b.repo, ...rules], exit: 0, stdoutTail: lines.join('\n'), stderrTail: '' };
        const r = await runFleet(entry, ['relaunch', String(issue), '--reason', reason, '--apply']);
        return { ...r, stdoutTail: `${lines.join('\n')}\n${r.stdoutTail || ''}` };
      });
    },
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/relaunch',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json, 'relaunch');
      const reason = reasonOf(json);
      const p = await packageOf(fleet, issue);
      if (p.merged) throw httpError(409, `${p.id} (#${issue}) is merged`);
      if (p.sessionLive) throw httpError(409, `${p.id} (#${issue}) has a live worker session; stop it first`);
      if ((p.coordinators || []).some(c => c.onBranch)) throw httpError(409, `${p.id} (#${issue}) has a coordinator working on its branch; wait for it to end`);
      const reset = bodyOf(json).resetWorktree;
      if (reset !== undefined && typeof reset !== 'boolean') throw httpError(400, 'resetWorktree must be true or false');
      return runExclusive(fleet, 'relaunch', () => runFleet(fleet, ['relaunch', String(issue), '--reason', reason, ...(reset ? ['--reset-worktree'] : []), '--apply']));
    },
  },
];
