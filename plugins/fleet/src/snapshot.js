'use strict';

/*
 * fleet-snapshot/1 (epic #418, decisions L-D2 and L-D3): one fleet's state as
 * a file that can leave the machine. `fleet export` writes it; a reader of a
 * drop fleet imports this module and accepts this schema only.
 *
 *   {
 *     schema:   "fleet-snapshot/1",
 *     host:     <label, from --host or os.hostname()>,
 *     at:       <ISO time of the export>,
 *     fleet:    { repo, epic, targets: [<owner/repo>], workers: { <id>: <mode> } },
 *     epic:     { title, closed },
 *     packages: <model.packages answer without its fleet field: { fetchedAt, packages, edges }>,
 *     sessions: <model.sessions answer without stateDir, scrubbed>,
 *     cycles:   [<at most 20 cycle records, newest first, scrubbed>],
 *     alarms:   <model.alarms rule over the exported cycles: { newest, open, resolved }>
 *   }
 *
 * SCHEMA, build({ fleet, now, host }), scrub(value) -> { value, leaks },
 * validate(obj) -> { ok, problems }.
 *
 * build makes the tracker reads fleet-ui makes for the fleet (model.packages
 * and programs.readEpic) and no other: no label, comment, state.json or cycle
 * record is written. A read that fails throws; it is never an empty fleet.
 */

const os = require('os');

const SCHEMA = 'fleet-snapshot/1';
const CYCLE_LIMIT = 20;

// L-D3: removed wherever they appear. Taken from the session records
// (tests/fixtures/ui/fleet/state/state.json) and review records (src/review.js).
const REMOVED = ['pid', 'worktree', 'stateDir', 'log', 'logFile', 'logPath', 'exitPath', 'out', 'before', 'sessionId', 'transcript', 'env', 'token', 'terminal'];
const REMOVED_SET = new Set(REMOVED);

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const keyPath = (base, k) => (IDENT.test(k) ? `${base}.${k}` : `${base}[${JSON.stringify(k)}]`);

// An absolute path on any platform the exporter may run on: /x, C:\x or C:/x, \\host\x.
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

// The exporting user's home directory, when it names one. A home of "/" or ""
// would match every path-like string, so it is no marker; ABSOLUTE still applies.
function homeMarker() {
  const h = os.homedir();
  return h && h !== '/' && h !== '\\' ? h : null;
}

const isLeak = (s, home) => ABSOLUTE.test(s) || (home !== null && s.includes(home));

// scrub(value) -> { value, leaks }: a copy of value without the L-D3 keys at
// any depth, and the JSON path of every remaining string (or object key) that
// is an absolute path or holds os.homedir(). The input is not changed.
function scrub(value) {
  const home = homeMarker();
  const leaks = [];
  const walk = (v, at) => {
    if (typeof v === 'string') { if (isLeak(v, home)) leaks.push(at); return v; }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${at}[${i}]`));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        if (REMOVED_SET.has(k)) continue;
        const p = keyPath(at, k);
        if (isLeak(k, home)) leaks.push(p);
        out[k] = walk(x, p);
      }
      return out;
    }
    return v;
  };
  return { value: walk(value, '$'), leaks };
}

// The model.alarms rule (src/ui/model.js alarms), over the given records,
// newest first: an alarm is its code and issue; one in the newest record is
// open, one only in older records is resolved; each carries the first and
// last cycle it appeared in and the detail of the last. A copy of that rule,
// which model.js does not export over a list of records; a change to one is a
// change to both.
function alarmsOf(records) {
  if (!records.length) return { newest: null, open: [], resolved: [] };
  const newest = records[0];
  const seen = new Map();
  for (const rec of records.slice().reverse()) {
    for (const a of rec.alarms || []) {
      const issue = a.issue === undefined ? null : a.issue;
      const key = `${a.code}#${issue === null ? '' : issue}`;
      const cur = seen.get(key) || { code: a.code, issue, firstSeen: rec.cycleId };
      seen.set(key, { ...cur, lastSeen: rec.cycleId, detail: a.detail });
    }
  }
  const open = [], resolved = [];
  for (const a of seen.values()) (a.lastSeen === newest.cycleId ? open : resolved).push(a);
  return { newest: newest.cycleId, open, resolved };
}

// build({ fleet, now, host }) -> Promise<{ snapshot, leaks }>. fleet is
// { file, config } as fleet-ui loads it. The snapshot is scrubbed; leaks lists
// what scrubbing could not remove, and a caller must not write a snapshot
// with any. model and readEpic are for tests.
async function build({ fleet, now = Date.now(), host = os.hostname(), model, readEpic } = {}) {
  if (!fleet || !fleet.config) throw new Error('snapshot.build: fleet { file, config } is required');
  const m = model || require('./ui/model').createModel();
  const epicOf = readEpic || require('./ui/routes/programs').readEpic;
  const cfg = fleet.config;
  const f = { id: 'export', file: fleet.file, config: cfg };

  const pk = await m.packages(f);
  const epic = epicOf(f);
  const { stateDir, ...sessions } = m.sessions(f);
  const cycles = scrub(m.cycles(f, { limit: CYCLE_LIMIT }).cycles).value;

  const snapshot = {
    schema: SCHEMA,
    host,
    at: new Date(now).toISOString(),
    fleet: {
      repo: cfg.repo,
      epic: cfg.epic,
      targets: cfg.targets.map(t => t.repo),
      workers: Object.fromEntries(Object.entries(cfg.workers).map(([id, w]) => [id, w.mode])),
    },
    epic: { title: epic.title, closed: epic.closed },
    packages: { fetchedAt: pk.fetchedAt, packages: pk.packages, edges: pk.edges },
    sessions,
    cycles,
    alarms: alarmsOf(cycles),
  };
  const { value, leaks } = scrub(snapshot);
  return { snapshot: value, leaks };
}

// --- validate ------------------------------------------------------------------------------

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string';
const isNonEmpty = v => isStr(v) && v.trim() !== '';
const isIso = v => isStr(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
const isPosInt = v => Number.isInteger(v) && v > 0;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// validate(obj) -> { ok, problems }: every L-D2 field and its type, no L-D3
// key at any depth, no string that is an absolute path, cycles newest first
// and at most 20, and alarms that the cycles give by the model.alarms rule.
function validate(obj) {
  const problems = [];
  const need = (cond, msg) => { if (!cond) problems.push(msg); return cond; };
  if (!need(isObj(obj), 'the snapshot is not a JSON object')) return { ok: false, problems };

  need(obj.schema === SCHEMA, `schema must be ${JSON.stringify(SCHEMA)}, got ${JSON.stringify(obj.schema)}`);
  need(isNonEmpty(obj.host), 'host must be a non-empty string');
  need(isIso(obj.at), 'at must be an ISO time');

  const fl = obj.fleet;
  if (need(isObj(fl), 'fleet must be an object')) {
    need(isStr(fl.repo) && REPO.test(fl.repo), 'fleet.repo must be <owner/repo>');
    need(isPosInt(fl.epic), 'fleet.epic must be a positive integer');
    need(Array.isArray(fl.targets) && fl.targets.every(t => isStr(t) && REPO.test(t)), 'fleet.targets must be a list of <owner/repo>');
    need(isObj(fl.workers) && Object.values(fl.workers).every(isNonEmpty), 'fleet.workers must map each worker id to its mode');
  }

  const ep = obj.epic;
  if (need(isObj(ep), 'epic must be an object')) {
    need(isStr(ep.title), 'epic.title must be a string');
    need(typeof ep.closed === 'boolean', 'epic.closed must be a boolean');
    need(!('body' in ep), 'epic must not carry its body');
  }

  const pk = obj.packages;
  if (need(isObj(pk), 'packages must be an object')) {
    need(!('fleet' in pk), 'packages must not carry a fleet field');
    need(isIso(pk.fetchedAt), 'packages.fetchedAt must be an ISO time');
    need(Array.isArray(pk.packages) && pk.packages.every(r => isObj(r) && isPosInt(r.issue)), 'packages.packages must be a list of rows, each with an issue number');
    need(Array.isArray(pk.edges) && pk.edges.every(e => isObj(e) && isStr(e.from) && isStr(e.to)), 'packages.edges must be a list of { from, to } package ids');
  }

  const ss = obj.sessions;
  if (need(isObj(ss), 'sessions must be an object')) {
    need(Array.isArray(ss.sessions) && ss.sessions.every(s => isObj(s) && isPosInt(s.issue) && typeof s.alive === 'boolean'), 'sessions.sessions must be a list of sessions, each with an issue number and alive');
    need(Number.isInteger(ss.streak) && ss.streak >= 0, 'sessions.streak must be a non-negative integer');
    need(ss.latched === null || isObj(ss.latched), 'sessions.latched must be null or an object');
    need(ss.lastCycleId === null || isStr(ss.lastCycleId), 'sessions.lastCycleId must be null or a string');
    need(Array.isArray(ss.unposted), 'sessions.unposted must be a list');
    need(isObj(ss.dispatches), 'sessions.dispatches must be an object');
  }

  const cy = obj.cycles;
  let cyclesOk = false;
  if (need(Array.isArray(cy), 'cycles must be a list')) {
    need(cy.length <= CYCLE_LIMIT, `cycles must hold at most ${CYCLE_LIMIT} records, got ${cy.length}`);
    cyclesOk = need(cy.every(c => isObj(c) && isNonEmpty(c.cycleId) && (c.alarms === undefined || Array.isArray(c.alarms))), 'cycles must be records, each with a cycleId');
    if (cyclesOk) cyclesOk = need(cy.every((c, i) => i === 0 || String(cy[i - 1].cycleId).localeCompare(String(c.cycleId)) > 0), 'cycles must be newest first, by cycleId, each once');
  }

  const al = obj.alarms;
  if (need(isObj(al), 'alarms must be an object')) {
    const ok = need((al.newest === null || isStr(al.newest)) && Array.isArray(al.open) && Array.isArray(al.resolved), 'alarms must be { newest, open, resolved }');
    if (ok && cyclesOk) need(JSON.stringify(alarmsOf(cy)) === JSON.stringify({ newest: al.newest, open: al.open, resolved: al.resolved }), 'alarms must be the model.alarms rule over the exported cycles');
  }

  // L-D3, and no absolute path, anywhere. The reader's home directory is not
  // the exporter's, so only the exporter's scrub checks for it.
  const walk = (v, at) => {
    if (typeof v === 'string') { if (ABSOLUTE.test(v)) problems.push(`${at} is an absolute path`); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}[${i}]`)); return; }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        const p = keyPath(at, k);
        if (REMOVED_SET.has(k)) problems.push(`${p}: ${k} is a removed key (L-D3)`);
        if (ABSOLUTE.test(k)) problems.push(`${p}: the key is an absolute path`);
        walk(x, p);
      }
    }
  };
  walk(obj, '$');

  return { ok: problems.length === 0, problems };
}

module.exports = { SCHEMA, CYCLE_LIMIT, REMOVED, build, scrub, validate, alarmsOf };
