'use strict';

// GET /api/fleets -> { fleets: [{ id, file, repo, epic, targets, workers, stateDir }] }:
// the loaded configs. No tracker read.
const { model } = require('../model');

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets',
    handler: ({ fleets }) => ({ fleets: model.fleetList(fleets) }),
  },
];
