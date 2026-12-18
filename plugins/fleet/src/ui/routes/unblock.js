'use strict';

// The unblock wizard's routes (UW). Every one runs `fleet unblock` as a child
// through the action runner (src/ui/actions.js); the server runs no git or gh
// of its own here.
//
//   GET  /api/fleets/:id/unblock           -> { fleet, readOnly, reason?, items }
//        a local fleet: `fleet unblock list --json` (runFleet); a command that
//        exits non-zero or prints no JSON is a 502 with its stderr.
//        A peer: readOnly true and the reason, its decision alarms as a guide
//        (a drop fleet's, from its snapshot; a GitHub peer has none). Nothing runs.
//   POST /api/fleets/:id/unblock/preview   `fleet unblock apply ...` (a dry run)
//   POST /api/fleets/:id/unblock/apply     `fleet unblock apply ... --apply`
//        body { item, option, note? }: item and option non-blank strings of at
//        most 200 characters, note a string of at most 2000; anything else is a
//        400 and runs nothing. One action per fleet at a time (409), logged to
//        ui-actions.jsonl as unblock-preview / unblock-apply; the answer is the
//        run's result, the command's JSON report in report. A peer gets the 403
//        of peers.guardRoutes before any of this.
const { model, httpError } = require('../model');
const { runExclusive, runFleet } = require('../actions');
const peers = require('../peers');
const { alarmItems } = require('../../unblock');

const MAX_ID = 200;
const MAX_NOTE = 2000;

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
  return args;
}

function peerAnswer(fleet) {
  if (peers.isDrop(fleet)) {
    const s = model.dropSnapshot(fleet);
    const open = ((s.alarms && s.alarms.open) || []).map(a => ({ ...a, at: (s.cycles.find(c => c.cycleId === a.firstSeen) || {}).at || null }));
    const latched = Boolean(s.sessions && s.sessions.latched);
    return {
      fleet: fleet.id,
      readOnly: true,
      reason: `${fleet.id} is a peer (a drop fleet, read from a snapshot in ${fleet.peer.dir}): the wizard is a guide only; its decisions are applied on its own machine`,
      items: alarmItems(open, { cfg: null, latched }),
    };
  }
  return {
    fleet: fleet.id,
    readOnly: true,
    reason: `${fleet.id} is a peer, read-only from GitHub (${fleet.peer.spec}): the wizard is a guide only; its decisions are applied on its own machine`,
    items: [],
  };
}

async function list(fleet) {
  if (peers.isPeer(fleet)) return peerAnswer(fleet);
  const r = await runFleet(fleet, ['unblock', 'list', '--json']);
  if (r.exit !== 0 || !r.report || !Array.isArray(r.report.items)) {
    throw httpError(502, `fleet unblock list exited ${r.exit === null ? `on ${r.signal || 'a timeout'}` : r.exit}: ${r.stderrTail.trim() || 'no JSON on stdout'}`);
  }
  return { fleet: fleet.id, readOnly: false, items: r.report.items };
}

function action(name, extra) {
  return {
    method: 'POST',
    path: `/api/fleets/:id/unblock/${name}`,
    handler: ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      const args = [...argsOf(json), ...extra];
      return runExclusive(fleet, `unblock-${name}`, () => runFleet(fleet, args));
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
