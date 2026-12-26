'use strict';

// Workspace trust for each of a fleet's targets (G0.4). A launch into an
// untrusted clone is refused with a launch-trust alarm (src/launch.js), and
// this is the UI's way to clear it without a terminal.
//
//   GET  /api/fleets/:id/trust          -> { file, targets: [{ repo, localPath, key, trusted, error, packages }] }
//        key, trusted and error are isTrusted's (src/trust.js); packages are the
//        issues with an open launch-trust alarm for that target in the newest
//        cycle record. The alarm names the target by its localPath, first in
//        its detail (src/launch.js), and that is how it is matched here.
//   POST /api/fleets/:id/actions/trust  body { key }: key must be one target's
//        key, else 400. Sets projects[key].hasTrustDialogAccepted = true with
//        acceptTrust (a backup, then a temp file renamed over the file), and
//        answers the GET shape. A file that cannot be read or does not parse
//        is a 409, and nothing is written.
//
// Local fleets only: a peer has no clone here, so both answer 404 for one.
const trust = require('../../trust');
const { model, httpError } = require('../model');
const peers = require('../peers');

function localFleet(fleets, id) {
  const fleet = model.fleetById(fleets, id);
  if (peers.isPeer(fleet)) throw httpError(404, `fleet ${fleet.id} is a peer: its targets' clones are not on this machine`);
  return fleet;
}

// The issues each localPath's open launch-trust alarms hold, in issue order.
function heldPackages(fleet) {
  const open = model.alarms(fleet).open.filter(a => a.code === 'launch-trust' && Number.isInteger(a.issue));
  return localPath => [...new Set(open.filter(a => String(a.detail || '').startsWith(`${localPath} `)).map(a => a.issue))].sort((a, b) => a - b);
}

function trustView(fleet) {
  const cfg = fleet.config;
  const held = heldPackages(fleet);
  const targets = cfg.targets.map(t => {
    const r = trust.isTrusted(cfg.bins.git, t.localPath);
    return { repo: t.repo, localPath: t.localPath, key: r.key, trusted: r.trusted, error: r.error, packages: held(t.localPath) };
  });
  return { file: trust.configFile(), targets };
}

function keyOf(json) {
  const b = json && typeof json === 'object' && !Array.isArray(json) ? json : null;
  if (!b || typeof b.key !== 'string' || !b.key) throw httpError(400, 'trust needs a body { "key": "<a target\'s key, as GET /trust answers it>" }');
  return b.key;
}

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/trust',
    handler: ({ fleets, params }) => trustView(localFleet(fleets, params.id)),
  },
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/trust',
    handler: ({ fleets, params, json }) => {
      const fleet = localFleet(fleets, params.id);
      const key = keyOf(json);
      const cfg = fleet.config;
      const keys = cfg.targets.map(t => trust.mainClonePath(cfg.bins.git, t.localPath));
      if (!keys.includes(key)) throw httpError(400, `${JSON.stringify(key)} is not the key of any of this fleet's targets (${keys.join(', ')})`);
      try { trust.acceptTrust(key); }
      catch (e) {
        if (e && e.code === 'ETRUSTFILE') throw httpError(409, e.message);
        throw e;
      }
      return trustView(fleet);
    },
  },
];
