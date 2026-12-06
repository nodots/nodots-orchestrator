'use strict';

// GET /api/fleet-status[?refresh=1] -> { fleets: { <id>: { closed, error } } }:
// whether each fleet's epic issue is closed (fleet close, close.js), read
// through the programs route's epic cache. closed is null when the epic cannot
// be read, and error says why. Kept apart from GET /api/fleets, which makes no
// tracker call.
const { model } = require('../model');
const programs = require('./programs');

module.exports = [
  {
    method: 'GET',
    path: '/api/fleet-status',
    handler: async ({ fleets, query }) => {
      const refresh = Boolean(query && query.get('refresh') === '1');
      // Every fleet's epic at once; each read is a worker thread.
      const list = model.fleetList(fleets);
      const answers = await Promise.all(list.map(f => programs.epicOf(model.fleetById(fleets, f.id), refresh).then(
        epic => ({ closed: epic.closed, error: null }),
        e => { if (e.status !== 502) throw e; return { closed: null, error: e.message }; },
      )));
      return { fleets: Object.fromEntries(list.map((f, i) => [f.id, answers[i]])) };
    },
  },
];
