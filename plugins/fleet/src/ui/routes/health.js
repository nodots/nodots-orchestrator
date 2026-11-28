'use strict';

// GET /api/health -> { ok, fleets: [<config file>, ...] }: the server is up,
// and these are the config files it loaded.
module.exports = [
  {
    method: 'GET',
    path: '/api/health',
    handler: ({ fleets }) => ({ ok: true, fleets: fleets.map(f => f.file) }),
  },
];
