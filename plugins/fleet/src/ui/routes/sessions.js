'use strict';

// GET /api/fleets/:id/sessions -> the `fleet status --json` view: local state and
// each session with whether its process is alive. No tracker read.
const { model } = require('../model');

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/sessions',
    handler: ({ fleets, params }) => model.sessions(model.fleetById(fleets, params.id)),
  },
];
