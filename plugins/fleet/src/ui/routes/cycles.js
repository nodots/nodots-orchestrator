'use strict';

// GET /api/fleets/:id/cycles[?limit=<n>] -> { cycles: [record, ...] }: the cycle
// records in <stateDir>/cycles/, newest first; limit keeps the n newest.
const { model, parseLimit } = require('../model');

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/cycles',
    handler: ({ fleets, params, query }) => {
      const fleet = model.fleetById(fleets, params.id);
      return model.cycles(fleet, { limit: parseLimit(query) });
    },
  },
];
