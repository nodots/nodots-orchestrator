'use strict';

// The UI's Stop action (U2.2): `fleet stop <issue> --apply --reason <reason>`
// as a child through the action runner (actions.js), so it is single-flight
// with every other action and logged to <stateDir>/ui-actions.jsonl. It
// answers the run's result, as the other actions do.
//
//   POST /api/fleets/:id/actions/stop  body { issue, reason }: issue a positive
//                                      integer; reason 1-500 characters, not
//                                      blank. Anything else is a 400 and runs
//                                      nothing.
const { model, httpError } = require('../model');
const { runExclusive, runFleet } = require('../actions');

const MAX_REASON = 500;

function bodyOf(json) {
  const b = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  if (!Number.isSafeInteger(b.issue) || b.issue <= 0) throw httpError(400, 'stop needs a body { "issue": <number>, "reason": "<text>" }; issue must be a positive integer');
  const r = b.reason;
  if (typeof r !== 'string') throw httpError(400, 'stop needs a body { "issue": <number>, "reason": "<text>" }; the reason is commented on the issue');
  if (!r.trim()) throw httpError(400, 'reason must not be blank');
  if (r.length > MAX_REASON) throw httpError(400, `reason is ${r.length} characters; the limit is ${MAX_REASON}`);
  if (r.includes('\0')) throw httpError(400, 'reason must not contain a NUL character');
  return { issue: b.issue, reason: r };
}

module.exports = [
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/stop',
    handler: ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const { issue, reason } = bodyOf(json);
      return runExclusive(fleet, 'stop', () => runFleet(fleet, ['stop', String(issue), '--apply', '--reason', reason]));
    },
  },
];
