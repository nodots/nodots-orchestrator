'use strict';

// POST /api/fleets/:id/actions/launch, body { issue } (U2.3): dispatches one
// package through `fleet launch <issue> --apply` (U-D4), as a child through the
// action runner of U2.1: one action per fleet at a time (409 naming the running
// one), each run logged to <stateDir>/ui-actions.jsonl. Answers the run's
// result, as the other actions do (routes/actions.js). A run that launched
// nothing also answers `reason` (J0.4): the detail of the alarm that stopped
// it, or null.
//
// Refused before anything runs or is logged:
//   400  the body has no issue that is a positive integer
//   409  another action is running on the fleet (checked before any tracker read)
//   404  the issue is not a package of the fleet's epic
//   409  the package is not launchable in the read model (model.js), with why
//
// The read model is read fresh (refresh), not from the 30 s cache. The read is
// synchronous and runExclusive takes the fleet before its first await, so no
// other action can start between the check and the launch.
const { model, httpError } = require('../model');
const { runExclusive, runFleet, running } = require('../actions');

function issueOf(json) {
  const n = json && typeof json === 'object' && !Array.isArray(json) ? json.issue : undefined;
  if (!Number.isSafeInteger(n) || n <= 0) throw httpError(400, 'launch needs a body { "issue": <issue number> }');
  return n;
}

// Why a package is not launchable, from the read model's own fields: the
// predicate model.js computes launchable from.
function whyNot(p, ownedIds) {
  const out = [];
  if (p.state !== 'OPEN') out.push(`the issue is ${p.state}`);
  if (p.status !== 'cell:queued') out.push(p.status ? `it is labeled ${p.status}, not cell:queued` : 'it has no cell: label');
  if (p.worker === null) out.push('it has no worker: label');
  else if (!ownedIds.includes(p.worker)) out.push(`worker ${p.worker} is not an owned worker`);
  if (p.session) out.push('it has a session');
  if (p.pr) out.push(`it has a PR (${p.pr.repo}#${p.pr.number})`);
  if (p.problems.length) out.push(`its SCOPE.json cannot be used: ${p.problems.join('; ')}`);
  const unmerged = p.deps.filter(d => !d.merged).map(d => d.id || d.branch);
  if (unmerged.length) out.push(`its dependencies are not merged: ${unmerged.join(', ')}`);
  return out.length ? out : ['the read model does not mark it launchable'];
}

// Whether the run launched: `fleet launch` lists only this issue's launches.
function launchedIn(result) {
  const report = result && result.report;
  return Boolean(report && Array.isArray(report.launched) && report.launched.length);
}

// Why a run launched nothing, from the alarms `fleet launch` printed: the
// detail of the first alarm with no issue (the fleet's own: latched, locked, a
// failed read), else of the first alarm for the issue, else null. A run with no
// report, or whose alarms carry no detail, has no reason here; its exit and
// its output tails are in the result.
function reasonOf(result, issue) {
  const report = result && result.report;
  const alarms = report && Array.isArray(report.alarms) ? report.alarms.filter(a => a && typeof a === 'object') : [];
  const a = alarms.find(x => x.issue == null) || alarms.find(x => x.issue === issue);
  return a && typeof a.detail === 'string' ? a.detail : null;
}

module.exports = [
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/launch',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const issue = issueOf(json);
      // While another action runs, its 409 answers, with no tracker read.
      const cur = running(fleet);
      if (cur) throw httpError(409, `fleet ${fleet.id}: ${cur.action} is running (started ${cur.at}); one action at a time`);
      // runExclusive refuses (409) an action that started during the read.
      const p = (await model.packages(fleet, { refresh: true })).packages.find(r => r.issue === issue);
      if (!p) throw httpError(404, `#${issue} is not a package of epic #${fleet.config.epic}`);
      if (!p.launchable) throw httpError(409, `${p.id} (#${issue}) is not launchable: ${whyNot(p, fleet.config.ownedIds).join('; ')}`);
      const result = await runExclusive(fleet, 'launch', () => runFleet(fleet, ['launch', String(issue), '--apply']));
      return launchedIn(result) ? result : { ...result, reason: reasonOf(result, issue) };
    },
  },
];
