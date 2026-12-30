'use strict';

/*
 * GET /api/inbox[?fleet=<id>] -> { items, fleets }: every open exception of
 * every fleet in one list (J0.10). A read only: this file has no write route.
 *
 *   items   every item of every fleet, each as GET /api/fleets/:id/unblock
 *           lists it (src/ui/unblock-read.js, one read per fleet, the fleets
 *           read at once), with three fields more:
 *             fleet     the fleet's id
 *             readOnly  true for a peer's items (a drop fleet's guide items):
 *                       they are decided on the fleet's own machine
 *             raisedAt  when the exception was raised: the newest `raised`
 *                       event of the fleet's journal (src/journal.js) whose
 *                       key is the item's id; else, for an item with an
 *                       issue, the newest `raised` of parked:<issue>; else the
 *                       item's since; else null. A peer has no journal here,
 *                       so its items have their since.
 *           Order: latch items, then gates, then the rest; in each, the oldest
 *           raisedAt first and the items with none last. Items that tie keep
 *           the order of the fleets and of each fleet's own list.
 *   fleets  one entry per fleet read, in the server's order:
 *             { id, count, lock, error }
 *           count is the fleet's items in this answer; lock its cycle lock as
 *           the unblock route gives it (null for a peer). A fleet whose read
 *           fails (its tracker, its snapshot, its journal) has error, the
 *           failure's message, count 0, lock null and no items; the other
 *           fleets are answered and the answer is still 200. error is null
 *           for a fleet that was read.
 *
 * ?fleet=<id> reads that fleet only; an id no fleet has is a 404.
 */

const { model, fleetIds } = require('../model');
const peers = require('../peers');
const journal = require('../../journal');
const { list } = require('../unblock-read');

const ms = at => (typeof at === 'string' ? Date.parse(at) : NaN);

// The newest `raised` of each key in a fleet's journal: Map(key -> at). An
// event whose at is not a date is not counted. Two of one time: the later line.
function newestRaised(stateDir) {
  const out = new Map();
  for (const e of journal.read(stateDir).events) {
    if (e.type !== 'raised' || typeof e.key !== 'string') continue;
    const t = ms(e.at);
    if (Number.isNaN(t)) continue;
    const cur = out.get(e.key);
    if (cur === undefined || t >= ms(cur)) out.set(e.key, e.at);
  }
  return out;
}

function raisedAtOf(item, raised) {
  const own = raised.get(item.id);
  if (own !== undefined) return own;
  if (item.issue !== null && item.issue !== undefined) {
    const parked = raised.get(`parked:${item.issue}`);
    if (parked !== undefined) return parked;
  }
  return item.since || null;
}

// One fleet's items, each with fleet, readOnly and raisedAt, and its lock.
async function readFleet(fleet) {
  const answer = await list(fleet);
  const raised = peers.isPeer(fleet) ? new Map() : newestRaised(fleet.config.stateDir);
  return {
    lock: answer.lock,
    items: answer.items.map(i => ({ ...i, fleet: fleet.id, readOnly: answer.readOnly, raisedAt: raisedAtOf(i, raised) })),
  };
}

const rank = i => (i.source === 'latch' ? 0 : i.gate ? 1 : 2);
// A raisedAt that is null, or not a date, sorts with the nulls.
const when = i => { const t = ms(i.raisedAt); return Number.isNaN(t) ? Infinity : t; };
function inOrder(x, y) {
  if (rank(x) !== rank(y)) return rank(x) - rank(y);
  const a = when(x), b = when(y);
  return a === b ? 0 : a < b ? -1 : 1;
}

async function inbox({ fleets, query }) {
  const want = query.get('fleet');
  const chosen = (want === null ? fleetIds(fleets) : [want]).map(id => model.fleetById(fleets, id));
  const reads = await Promise.all(chosen.map(f => readFleet(f).then(
    r => ({ id: f.id, items: r.items, lock: r.lock, error: null }),
    e => ({ id: f.id, items: [], lock: null, error: (e && e.message) || String(e) }),
  )));
  return {
    // Array.prototype.sort is stable: ties keep the fleets' and the lists' order.
    items: reads.flatMap(r => r.items).sort(inOrder),
    fleets: reads.map(r => ({ id: r.id, count: r.items.length, lock: r.lock, error: r.error })),
  };
}

module.exports = [
  { method: 'GET', path: '/api/inbox', handler: inbox },
];
