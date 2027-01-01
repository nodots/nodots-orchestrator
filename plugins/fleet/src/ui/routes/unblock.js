'use strict';

// The unblock wizard's routes (UW). Every write is `fleet unblock apply` run as
// a child through the action runner (src/ui/actions.js); the server runs no
// git or gh write of its own here.
//
//   GET  /api/fleets/:id/unblock           -> { fleet, readOnly, reason?, items, lock }
//        a local fleet: unblock.list, the read `fleet unblock list --json`
//        makes, run in a worker thread (offload.js) as the model's tracker
//        reads are, so a page load starts no fleet command; a read that fails
//        is a 502 naming it. lock is the cycle lock as an apply would meet it
//        (Store.peekLock, read only): { held: false } or { held: true, holder,
//        reason }; GET /api/fleets/:id/packages, which the UI polls, carries
//        the same field.
//        A peer: readOnly true and the reason, its decision alarms as a guide
//        (a drop fleet's, from its snapshot; a GitHub peer has none), lock
//        null. Nothing runs. The read is src/ui/unblock-read.js (list), which
//        the inbox (routes/inbox.js) shares.
//   POST /api/fleets/:id/unblock/preview   `fleet unblock apply ...` (a dry run)
//   POST /api/fleets/:id/unblock/apply     `fleet unblock apply ... --apply`
//        body { item, option, note?, allow? }: item and option non-blank strings
//        of at most 200 characters, note a string of at most 2000, allow an
//        array of at most 50 such strings (--allow, an ask's rules; the command
//        refuses one its refusals do not derive, exit 64); anything else is a
//        400 and runs nothing. An apply is one action per fleet at a time (409),
//        logged to ui-actions.jsonl as unblock-apply. A preview is a dry run: it
//        takes no slot and is not logged. The answer is the run's result, the
//        command's JSON report in report. A peer gets the 403
//        of peers.guardRoutes before any of this.
const { model, httpError } = require('../model');
const { runExclusive, runFleet } = require('../actions');
const { list } = require('../unblock-read');

const MAX_ID = 200;
const MAX_NOTE = 2000;
const MAX_ALLOW = 50;

function argsOf(json) {
  const b = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  const str = (k, max) => {
    const v = b[k];
    if (typeof v !== 'string' || !v.trim()) throw httpError(400, `${k} must be a non-blank string; the body is { "item": "<id>", "option": "<key>", "note": "<text>" }`);
    if (v.length > max) throw httpError(400, `${k} is ${v.length} characters; the limit is ${max}`);
    if (v.includes('\0')) throw httpError(400, `${k} must not contain a NUL character`);
    return v;
  };
  const args = ['unblock', 'apply', '--item', str('item', MAX_ID), '--option', str('option', MAX_ID)];
  if (b.note !== undefined && b.note !== null && b.note !== '') {
    if (typeof b.note !== 'string') throw httpError(400, 'note must be a string');
    if (b.note.length > MAX_NOTE) throw httpError(400, `note is ${b.note.length} characters; the limit is ${MAX_NOTE}`);
    if (b.note.includes('\0')) throw httpError(400, 'note must not contain a NUL character');
    args.push('--note', b.note);
  }
  // allow (A1.0b): rules the answer grants its package, an array of strings.
  // Which rules are allowed is the command's to judge (exit 64, nothing written).
  if (b.allow !== undefined && b.allow !== null) {
    if (!Array.isArray(b.allow)) throw httpError(400, 'allow must be an array of strings');
    if (b.allow.length > MAX_ALLOW) throw httpError(400, `allow has ${b.allow.length} rules; the limit is ${MAX_ALLOW}`);
    for (const r of b.allow) {
      if (typeof r !== 'string' || !r.trim()) throw httpError(400, 'allow must be an array of non-blank strings');
      if (r.length > MAX_ID) throw httpError(400, `an allow rule is ${r.length} characters; the limit is ${MAX_ID}`);
      if (r.includes('\0')) throw httpError(400, 'an allow rule must not contain a NUL character');
      if (r.startsWith('--')) throw httpError(400, 'an allow rule must not start with --');
      args.push('--allow', r);
    }
  }
  return args;
}

// A preview is a dry run: it writes nothing and takes no lock, so it does not
// take the fleet's one-action-at-a-time slot (A1.0b), and an apply that runs or
// waits for the cycle lock does not hold it back. An apply takes the slot.
function action(name, extra) {
  return {
    method: 'POST',
    path: `/api/fleets/:id/unblock/${name}`,
    handler: ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const args = [...argsOf(json), ...extra];
      return name === 'preview' ? runFleet(fleet, args) : runExclusive(fleet, `unblock-${name}`, () => runFleet(fleet, args));
    },
  };
}

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/unblock',
    handler: ({ fleets, params }) => list(model.fleetById(fleets, params.id)),
  },
  action('preview', []),
  action('apply', ['--apply']),
];
