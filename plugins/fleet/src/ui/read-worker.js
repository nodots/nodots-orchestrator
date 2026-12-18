'use strict';

// One tracker read for offload.js, in a worker thread: runs it, posts
// { ok, data } or { ok: false, status, message }, and ends.
const { parentPort, workerData } = require('worker_threads');

const READS = {
  local: cfg => require('./model').readLocal(cfg),
  peer: fleet => require('./peers').readPeer(fleet),
  epic: fleet => require('./routes/programs').readEpic(fleet),
  unblock: cfg => {
    const { Store } = require('../store');
    const { Tracker } = require('../tracker');
    try { return require('../unblock').list(cfg, { store: new Store(cfg.stateDir), tracker: new Tracker(cfg.bins, cfg.forges) }); }
    catch (e) { if (e && e.code === 'EREAD') e.status = 502; throw e; }
  },
};

const { kind, arg } = workerData;
try {
  if (!READS[kind]) throw new Error(`no read ${JSON.stringify(kind)}`);
  parentPort.postMessage({ ok: true, data: READS[kind](arg) });
} catch (e) {
  parentPort.postMessage({ ok: false, status: (e && e.status) || null, message: (e && e.message) || String(e) });
}
