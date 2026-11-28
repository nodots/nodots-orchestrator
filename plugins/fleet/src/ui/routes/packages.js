'use strict';

// GET /api/fleets/:id/packages[?refresh=1] -> { fleet, fetchedAt, packages, edges }:
// every package of the fleet's epic (model.js packages), and the dependsOn edges
// between them. Tracker reads are cached 30 s; refresh=1 drops the cache.
const { model } = require('../model');

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/packages',
    handler: ({ fleets, params, query }) => model.packages(model.fleetById(fleets, params.id), { refresh: query.get('refresh') === '1' }),
  },
];
