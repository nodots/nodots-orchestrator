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
    handler: ({ fleets, query }) => {
      const refresh = Boolean(query && query.get('refresh') === '1');
      const out = {};
      for (const f of model.fleetList(fleets)) {
        try {
          out[f.id] = { closed: programs.epicOf(model.fleetById(fleets, f.id), refresh).closed, error: null };
        } catch (e) {
          if (e.status !== 502) throw e;
          out[f.id] = { closed: null, error: e.message };
        }
      }
      return { fleets: out };
    },
  },
];
