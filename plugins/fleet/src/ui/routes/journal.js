'use strict';

/*
 * GET /api/fleets/:id/journal?limit=<n>&since=<iso>&issue=<n> -> { events, skipped }
 *
 * A local fleet's journal (J0.10): journal.read (src/journal.js) on its
 * <stateDir>/events.jsonl, what `fleet journal --json` prints. events are
 * oldest first; skipped counts the lines that are not an event (a torn line).
 * A read only: this file has no write route, and the read writes nothing.
 *
 *   limit  the newest n of what the other filters keep: a positive integer of
 *          at most MAX_LIMIT, DEFAULT_LIMIT when absent
 *   since  an ISO 8601 time: the events at or after it
 *   issue  a package issue number: that issue's events
 *
 * A limit, since or issue that is not one is a 400 naming it. A peer (a
 * GitHub peer or a drop fleet) is a 404: its journal is on its own machine.
 */

const { model, parseLimit, httpError } = require('../model');
const peers = require('../peers');
const journal = require('../../journal');

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;

function optionsOf(query) {
  const limit = parseLimit(query);
  if (limit !== undefined && limit > MAX_LIMIT) throw httpError(400, `limit must be at most ${MAX_LIMIT}, got ${limit}`);
  const out = { limit: limit === undefined ? DEFAULT_LIMIT : limit };
  const since = query.get('since');
  if (since !== null) {
    if (Number.isNaN(Date.parse(since))) throw httpError(400, `since must be an ISO 8601 time, got ${JSON.stringify(since)}`);
    out.since = since;
  }
  const issue = query.get('issue');
  if (issue !== null) {
    if (!/^[1-9]\d*$/.test(issue)) throw httpError(400, `issue must be a positive integer, got ${JSON.stringify(issue)}`);
    out.issue = Number(issue);
  }
  return out;
}

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/journal',
    handler: ({ fleets, params, query }) => {
      const fleet = model.fleetById(fleets, params.id);
      if (peers.isPeer(fleet)) throw httpError(404, `fleet ${fleet.id} is a peer: it has no journal here`);
      return journal.read(fleet.config.stateDir, optionsOf(query));
    },
  },
];
