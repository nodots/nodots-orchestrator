'use strict';

/*
 * offload(kind, arg) -> Promise<data>: one tracker read run in a worker thread
 * (read-worker.js), so the server keeps answering while it runs and several
 * fleets read at once. Every tracker read is spawnSync (exec.js): run on the
 * server's own thread, one fleet's slow read held every other request.
 *
 *   local  model.readLocal(config)   a local fleet's issues, PRs and comments
 *   peer   peers.readPeer(fleet)     a peer's, under its account
 *   epic   programs.readEpic(fleet)  a fleet's epic issue
 *   unblock  unblock.list(config)    a local fleet's blocked items (a read failure a 502)
 *
 * The argument and the answer cross the thread boundary by structured clone.
 * An error keeps its message and its HTTP status (a 502 stays a 502).
 */

const path = require('path');
const { Worker } = require('worker_threads');

const WORKER = path.join(__dirname, 'read-worker.js');

function offload(kind, arg) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { workerData: { kind, arg } });
    let settled = false;
    const settle = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    w.once('message', m => {
      if (m.ok) return settle(resolve, m.data);
      const e = new Error(m.message);
      if (m.status) e.status = m.status;
      settle(reject, e);
    });
    w.once('error', e => settle(reject, e));
    w.once('exit', code => settle(reject, new Error(`the ${kind} read worker exited ${code} with no answer`)));
  });
}

module.exports = { offload };
