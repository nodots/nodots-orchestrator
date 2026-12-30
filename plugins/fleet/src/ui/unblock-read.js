'use strict';

/*
 * The read of one fleet's blocked items, shared by the unblock wizard's route
 * (routes/unblock.js) and the inbox (routes/inbox.js).
 *
 *   list(fleet) -> Promise<{ fleet, readOnly, reason?, items, lock }>
 *     fleet is model.fleetById's: an entry of the server's fleets with its id.
 *     A local fleet: unblock.list, the read `fleet unblock list --json` makes,
 *     run in a worker thread (offload.js) as the model's tracker reads are, so
 *     it starts no fleet command; a read that fails rejects with a 502 naming
 *     it. lock is the cycle lock as an apply would meet it (Store.peekLock,
 *     read only): { held: false } or { held: true, holder, reason }.
 *     A peer: peerAnswer, and nothing runs.
 *
 *   peerAnswer(fleet) -> { fleet, readOnly: true, reason, items, lock: null }
 *     A drop fleet: its snapshot's latch and queued alarms as a guide. A
 *     GitHub peer has no items. A snapshot that cannot be read throws its 502.
 *
 * Nothing here writes.
 */

const { model } = require('./model');
const peers = require('./peers');
const { alarmItems, latchItem, withManualSteps } = require('../unblock');
const { offload } = require('./offload');
const { Store } = require('../store');

function peerAnswer(fleet) {
  if (peers.isDrop(fleet)) {
    const s = model.dropSnapshot(fleet);
    const open = ((s.alarms && s.alarms.open) || []).map(a => ({ ...a, at: (s.cycles.find(c => c.cycleId === a.firstSeen) || {}).at || null }));
    const latched = s.sessions && s.sessions.latched;
    return {
      fleet: fleet.id,
      readOnly: true,
      reason: `${fleet.id} is a peer (a drop fleet, read from a snapshot in ${fleet.peer.dir}): the wizard is a guide only; its decisions are applied on its own machine`,
      items: [...(latched ? [latchItem(latched)] : []), ...alarmItems(open, { cfg: null })].map(withManualSteps),
      lock: null,
    };
  }
  return {
    fleet: fleet.id,
    readOnly: true,
    reason: `${fleet.id} is a peer, read-only from GitHub (${fleet.peer.spec}): the wizard is a guide only; its decisions are applied on its own machine`,
    items: [],
    lock: null,
  };
}

async function list(fleet) {
  if (peers.isPeer(fleet)) return peerAnswer(fleet);
  const { items } = await offload('unblock', fleet.config);
  const cfg = fleet.config;
  return { fleet: fleet.id, readOnly: false, items, lock: new Store(cfg.stateDir).peekLock(cfg.maxCycleMinutes * 60000) };
}

module.exports = { list, peerAnswer };
