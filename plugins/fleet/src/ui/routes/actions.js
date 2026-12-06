'use strict';

// The UI's actions (U2.1), each the fleet command run as a child (U-D4) through
// the action runner: one per fleet at a time (409 naming the running one), each
// logged to <stateDir>/ui-actions.jsonl. Each answers the run's result:
// { args, exit, signal, timedOut, truncated, cycleId?, report, stdoutTail, stderrTail },
// and logError when its log line could not be written.
//
//   POST /api/fleets/:id/actions/dry-run  fleet cycle --json
//   POST /api/fleets/:id/actions/cycle    fleet cycle --apply --json
//   POST /api/fleets/:id/actions/resume   fleet resume --reason <reason>; body
//                                         { reason }, 1-500 characters, not blank;
//                                         anything else is a 400 and runs nothing
//   POST /api/fleets/:id/actions/close-check  fleet close --force --reason <text>,
//                                         a dry run: refusals are what holds even
//                                         with force, overridden what force overrides
//   POST /api/fleets/:id/actions/close    fleet close --apply; body { force, reason }:
//                                         force a boolean, true only with a reason;
//                                         reason optional, as resume's when given
//   POST /api/fleets/:id/actions/reopen   fleet reopen --reason <reason>; body { reason }
const { model, httpError } = require('../model');
const { runExclusive, runFleet } = require('../actions');

const MAX_REASON = 500;

function reasonOf(json, name = 'resume') {
  const r = json && typeof json === 'object' ? json.reason : undefined;
  if (typeof r !== 'string') throw httpError(400, `${name} needs a body { "reason": "<text>" }; the reason is recorded`);
  if (!r.trim()) throw httpError(400, 'reason must not be blank');
  if (r.length > MAX_REASON) throw httpError(400, `reason is ${r.length} characters; the limit is ${MAX_REASON}`);
  if (r.includes('\0')) throw httpError(400, 'reason must not contain a NUL character');
  return r;
}

function action(name, argsFor) {
  return {
    method: 'POST',
    path: `/api/fleets/:id/actions/${name}`,
    handler: ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const args = argsFor(json);
      return runExclusive(fleet, name, () => runFleet(fleet, args));
    },
  };
}

// close: { force, reason }, both optional; force needs a reason.
function closeArgs(json) {
  const b = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  if (b.force !== undefined && typeof b.force !== 'boolean') throw httpError(400, 'force must be true or false');
  const args = ['close', '--apply'];
  if (b.force) {
    if (b.reason === undefined) throw httpError(400, 'close with force needs a reason; it is recorded on the epic');
    args.push('--force');
  }
  if (b.reason !== undefined) args.push('--reason', reasonOf(b, 'close'));
  return args;
}

module.exports = [
  action('dry-run', () => ['cycle', '--json']),
  action('cycle', () => ['cycle', '--apply', '--json']),
  action('resume', json => ['resume', '--reason', reasonOf(json)]),
  action('close-check', () => ['close', '--force', '--reason', 'dry check from fleet-ui']),
  action('close', closeArgs),
  action('reopen', json => ['reopen', '--reason', reasonOf(json, 'reopen')]),
];
