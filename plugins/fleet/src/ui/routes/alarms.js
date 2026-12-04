'use strict';

// GET /api/fleets/:id/alarms -> { newest, open, resolved }: an alarm (code and
// issue) in the newest cycle record is open, with the first cycle it appeared
// in; one only in older records is resolved.
const { model } = require('../model');

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/alarms',
    handler: ({ fleets, params }) => model.alarms(model.fleetById(fleets, params.id)),
  },
];
