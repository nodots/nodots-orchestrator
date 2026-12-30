'use strict';

/*
 * GET /api/activity?since=<iso>&limit=<n> -> { events, fleets }: what
 * happened across every fleet since a time, in one list (A0.3). A read only:
 * this file has no write route, the read writes nothing, and it makes no
 * tracker call.
 *
 *   since  an ISO 8601 time: the events at or after it. 24 hours ago when absent.
 *   limit  the newest n: a positive integer of at most MAX_LIMIT,
 *          DEFAULT_LIMIT when absent.
 *   A since or limit that is not one is a 400 naming it.
 *
 *   events  newest first; events of one time keep the order of the fleets.
 *           Each is { at, fleet, kind, issue, package, text, ref }; issue,
 *           package and ref are null when the source has none.
 *     From a fleet's cycle records (<stateDir>/cycles/, src/cycle.js):
 *       launched  a movement whose artifact is `dispatch`; ref is the branch
 *       pr        a movement whose artifact is `pr`; ref is the PR number
 *       merged    a movement whose artifact is `merged`; ref is the merge
 *                 commit, or the sync's reason
 *       latched   the record's `latched`, at the latch's own time, once per
 *                 latch: every record carries it while the latch is closed
 *       failed    one of the record's `escalations`: an attempt that failed
 *                 and was escalated
 *     A movement of another artifact (verified, reviewed) gives no event. A
 *     dry-run record gives nothing. One `merged` event per fleet and issue,
 *     the first: the merge stage and the next sync both record a merge, with
 *     different refs (src/merge.js, src/cycle.js). Every other movement is one
 *     event per fleet, issue, kind and ref, the first. A record's events have
 *     its `at`, or the time its id starts with when it has no `at`.
 *     From a fleet's journal (<stateDir>/events.jsonl, src/journal.js):
 *       answered  its type `answered`: the text says who answered and the
 *                 option's label; ref is the exception's key
 *       failed    its type `failed`: a decision whose plan failed; the text
 *                 carries the detail; ref is the exception's key
 *     The journal's other types give no event.
 *   fleets  one entry per fleet, in the server's order: { id, count, error }.
 *           count is the fleet's events in this answer. A fleet whose read
 *           fails (a record that is not JSON, a journal or a snapshot that
 *           cannot be read) has error, the failure's message, and no events;
 *           the other fleets are answered and the answer is still 200. error
 *           is null for a fleet that was read. A GitHub peer has no record
 *           here: count 0, error null. A drop fleet gives its snapshot's
 *           cycles (at most 20, src/snapshot.js) and has no journal here.
 *
 * Only the cycle files whose id is at or after since are opened: an id starts
 * with its UTC time, and records are never pruned. So a merge whose first
 * record is before since and whose second is not is the second's event.
 */

const fs = require('fs');
const path = require('path');
const { model, fleetIds, parseLimit, httpError } = require('../model');
const peers = require('../peers');
const journal = require('../../journal');

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const DEFAULT_SINCE_MS = 24 * 60 * 60 * 1000;

const KIND_OF = { dispatch: 'launched', pr: 'pr', merged: 'merged' };
// The UTC time a cycle id starts with: 20261220T100000Z-ab12.
const ID_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/;

const isSet = v => v !== undefined && v !== null;
const orNull = v => (isSet(v) ? v : null);
const isDate = at => typeof at === 'string' && !Number.isNaN(Date.parse(at));
// The start of a cycle id at a time: what a file name is compared with.
const idPrefix = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function optionsOf(query, now) {
  const limit = parseLimit(query);
  if (limit !== undefined && limit > MAX_LIMIT) throw httpError(400, `limit must be at most ${MAX_LIMIT}, got ${limit}`);
  const since = query.get('since');
  if (since !== null && Number.isNaN(Date.parse(since))) throw httpError(400, `since must be an ISO 8601 time, got ${JSON.stringify(since)}`);
  return { limit: limit === undefined ? DEFAULT_LIMIT : limit, sinceMs: since === null ? now - DEFAULT_SINCE_MS : Date.parse(since) };
}

// A local fleet's cycle records whose id is at or after since, oldest first.
// A file whose id is before it is not opened. One that is opened and does not
// parse throws, naming the file.
function recordsSince(stateDir, sinceMs) {
  const dir = path.join(stateDir, 'cycles');
  const from = idPrefix(sinceMs);
  let names;
  try { names = fs.readdirSync(dir); }
  catch (e) { if (e.code === 'ENOENT') return []; throw new Error(`cycle records in ${dir} cannot be listed: ${e.message}`); }
  return names.filter(n => n.endsWith('.json') && n >= from).sort().map(n => {
    const file = path.join(dir, n);
    let rec;
    try { rec = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error(`cycle record ${file} is not JSON: ${e.message}`); }
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) throw new Error(`cycle record ${file} is not a record`);
    return rec;
  });
}

// When a record's events happened: its at, else the time its id starts with.
function recordTime(rec) {
  if (isDate(rec.at)) return rec.at;
  const m = ID_TIME.exec(String(rec.cycleId));
  const at = m && `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
  if (!at || !isDate(at)) throw new Error(`cycle record ${JSON.stringify(rec.cycleId)} has no time: no at, and its id starts with none`);
  return at;
}

const list = v => (Array.isArray(v) ? v : []);

// The events of cycle records, given oldest first, so "the first" is the oldest.
function recordEvents(records) {
  const out = [];
  const seen = new Set();
  const once = key => { if (seen.has(key)) return false; seen.add(key); return true; };
  for (const rec of records) {
    if (rec.dryRun) continue;
    const at = recordTime(rec);
    for (const m of list(rec.movement)) {
      const a = (m && m.artifact) || {};
      const kind = KIND_OF[a.type];
      if (!kind) continue;
      if (!once(kind === 'merged' ? `merged ${m.issue}` : `${kind} ${m.issue} ${a.ref}`)) continue;
      const pkg = isSet(m.package) ? String(m.package) : `#${m.issue}`;
      const text = kind === 'launched' ? `${pkg} launched on ${a.ref}${a.detail ? `, ${a.detail}` : ''}`
        : kind === 'pr' ? `${pkg} opened PR #${a.ref}`
          : `${pkg} merged${a.detail ? `: ${a.detail}` : ''}`;
      out.push({ at, kind, issue: orNull(m.issue), package: orNull(m.package), text, ref: orNull(a.ref) });
    }
    for (const x of list(rec.escalations)) {
      out.push({ at, kind: 'failed', issue: orNull(x.issue), package: orNull(x.package), text: `${x.package} failed: ${x.reason}; escalated from ${x.from} to ${x.to} (escalation ${x.n})`, ref: null });
    }
    const l = rec.latched;
    if (l && once(`latched ${l.at}`)) {
      if (!isDate(l.at)) throw new Error(`cycle record ${JSON.stringify(rec.cycleId)} has a latch with no time`);
      out.push({ at: l.at, kind: 'latched', issue: null, package: null, text: `latched: ${l.reason}`, ref: null });
    }
  }
  return out;
}

// The events of a fleet's journal since a time: answered, and failed.
function journalEvents(stateDir, sinceMs) {
  let read;
  try { read = journal.read(stateDir, { since: new Date(sinceMs) }); }
  catch (e) { throw new Error(`journal ${path.join(stateDir, journal.FILE_NAME)} cannot be read: ${e.message}`); }
  const out = [];
  for (const e of read.events) {
    if (e.type !== 'answered' && e.type !== 'failed') continue;
    const what = isSet(e.package) ? `${e.package} (${e.key})` : String(e.key);
    const chose = isSet(e.label) ? e.label : e.option;
    const text = e.type === 'answered'
      ? `${isSet(e.by) ? `${e.by} answered` : 'answered:'} ${what}${isSet(chose) ? `: ${chose}` : ''}`
      :`${what} failed${isSet(e.label) ? ` on "${e.label}"` : ''}${isSet(e.detail) ? `: ${e.detail}` : ''}`;
    out.push({ at: e.at, kind: e.type, issue: orNull(e.issue), package: orNull(e.package), text, ref: orNull(e.key) });
  }
  return out;
}

// One fleet's events at or after since, in no order.
function readFleet(fleet, sinceMs) {
  let events;
  if (peers.isDrop(fleet)) {
    const from = idPrefix(sinceMs);
    const records = model.cycles(fleet).cycles.filter(c => String(c.cycleId) >= from);
    // The snapshot's cycles are newest first.
    events = recordEvents(records.slice().reverse());
  } else if (peers.isPeer(fleet)) {
    // A GitHub peer's records and journal are on its own machine.
    events = [];
  } else {
    const dir = fleet.config.stateDir;
    events = [...recordEvents(recordsSince(dir, sinceMs)), ...journalEvents(dir, sinceMs)];
  }
  // A record at or after since can carry a latch that closed before it.
  return events.filter(e => Date.parse(e.at) >= sinceMs);
}

function activity({ fleets, query }) {
  const { limit, sinceMs } = optionsOf(query, Date.now());
  const reads = fleetIds(fleets).map(id => {
    const fleet = model.fleetById(fleets, id);
    try { return { id, events: readFleet(fleet, sinceMs), error: null }; }
    catch (e) { return { id, events: [], error: (e && e.message) || String(e) }; }
  });
  // Array.prototype.sort is stable: events of one time keep the fleets' order.
  const events = reads
    .flatMap(r => r.events.map(e => ({ at: e.at, fleet: r.id, kind: e.kind, issue: e.issue, package: e.package, text: e.text, ref: e.ref })))
    .sort((x, y) => Date.parse(y.at) - Date.parse(x.at))
    .slice(0, limit);
  return {
    events,
    fleets: reads.map(r => ({ id: r.id, count: events.filter(e => e.fleet === r.id).length, error: r.error })),
  };
}

module.exports = [
  { method: 'GET', path: '/api/activity', handler: activity },
];
