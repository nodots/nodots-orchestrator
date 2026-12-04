'use strict';

/*
 * The read model every fleet-ui view uses: views render what this returns and
 * hold no fleet logic. Built on the existing modules, and read-only: it makes
 * no tracker write, and it never writes state.json or a cycle record.
 *
 * Per fleet (one loaded config):
 *   - local state:    Store.load(), and the cycle records in <stateDir>/cycles/
 *   - tracker reads:  through Tracker, the host repo's issues (the epic's
 *                     packages), each target's PRs, and the comments on each
 *                     package's PR (for its VERIFIED stamp). Cached per config
 *                     for 30 s; refresh drops the cache first.
 * A tracker read that fails throws a 502 naming what failed: a fleet with no
 * answer is an error, never an empty fleet.
 *
 * A peer (peers.js, U3.2) is another machine's fleet, read from GitHub only:
 * its packages in the same rows, never launchable, with no session, and the
 * newest cycle summary its coordinators posted. It has no local state, so its
 * sessions, cycles and alarms are a 404.
 */

const fs = require('fs');
const path = require('path');
const { Store } = require('../store');
const { Tracker } = require('../tracker');
const scope = require('../scope');
const { isAlive } = require('../exec');
const peers = require('./peers');

const TTL_MS = 30 * 1000;

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// A fleet's id: its config file's name without .json and a trailing .config,
// characters outside [A-Za-z0-9._-] as "-". A second config of the same name
// gets the first of "-2", "-3", ... no fleet has taken yet, in the order the
// configs were given, so every id is unique. A peer's is peer-<owner>-<repo>-<epic>.
function fleetIds(fleets) {
  const taken = new Set();
  return fleets.map(f => {
    const name = f.peer ? `peer-${f.peer.repo.replace('/', '-')}-${f.peer.epic}` : path.basename(f.file).replace(/\.json$/i, '').replace(/\.config$/i, '');
    const base = name.replace(/[^A-Za-z0-9._-]/g, '-') || 'fleet';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
  });
}

// The "**Phase ...**" segment of a package's header line, or null.
function phaseLine(body) {
  const m = /\*\*(Phase\b[^*\n]*)\*\*/.exec(String(body || ''));
  return m ? m[1].trim() : null;
}

// The newest PR whose head branch is the package branch, across the targets:
// the rule reap.js prFor uses (a title or closing keyword is not evidence).
function prForBranch(pulls, branch) {
  if (!branch) return null;
  const mine = pulls.filter(p => p.headRefName === branch);
  return mine.reduce((best, p) => (!best || p.number > best.number ? p : best), null);
}

// The last VERIFIED stamp in a PR's comments, in comment order, whatever sha it
// names; current when that sha is the PR's head.
function lastStamp(stampMod, comments, headSha) {
  const all = new RegExp(stampMod.STAMP.source, 'gm');
  let last = null;
  for (const c of comments) for (const m of String(c.body || '').matchAll(all)) last = { suite: m[1], sha: m[2] };
  return last && { ...last, current: last.sha === headSha };
}

// The package rows and dependsOn edges of tracker data, for a fleet whose owned
// worker ids and session records are given (a peer has neither).
function rowsOf(data, { stampMod, ownedIds, sessions }) {
  const rows = data.issues.map(i => {
    const d = scope.describe(i);
    const sc = d.scope || {};
    const labels = i.labels || [];
    // An owned worker label first, as cycle.js matches any worker: label of an owned id.
    const workers = labels.filter(l => l.startsWith('worker:')).map(l => l.slice('worker:'.length));
    const worker = workers.find(w => ownedIds.includes(w)) || workers[0];
    const pr = prForBranch(data.pulls, sc.branch);
    const status = labels.find(l => l.startsWith('cell:')) || null;
    return {
      id: d.id,
      issue: i.number,
      title: i.title,
      state: String(i.state).toUpperCase(),
      status,
      worker: worker || null,
      phase: phaseLine(i.body),
      branch: typeof sc.branch === 'string' ? sc.branch : null,
      dependsOn: Array.isArray(sc.dependsOn) ? sc.dependsOn : [],
      problems: d.problems,
      pr: pr && { repo: pr.repo, number: pr.number, head: pr.headRefOid, state: String(pr.state).toUpperCase(), isDraft: Boolean(pr.isDraft), url: pr.url },
      stamp: pr ? lastStamp(stampMod, data.comments[`${pr.repo}#${pr.number}`] || [], pr.headRefOid) : null,
      // Merged: the sync's cell:merged label, or the package PR merged.
      merged: status === 'cell:merged' || Boolean(pr && String(pr.state).toUpperCase() === 'MERGED'),
      session: Boolean(sessions[i.number]),
    };
  });

  const byBranch = new Map(rows.filter(r => r.branch).map(r => [r.branch, r]));
  const edges = [];
  for (const r of rows) {
    r.deps = r.dependsOn.map(b => {
      const dep = byBranch.get(b);
      if (dep) edges.push({ from: dep.id, to: r.id });
      return { branch: b, id: dep ? dep.id : null, issue: dep ? dep.issue : null, merged: Boolean(dep && dep.merged) };
    });
    // A dependsOn branch that names no package of the epic is not merged. A
    // SCOPE.json that cannot be read has no known dependencies: depsMerged is
    // false, never "none to wait for".
    r.depsMerged = r.problems.length === 0 && r.deps.every(x => x.merged);
    // The launch predicate of cycle.js (open, cell:queued, a worker: label of
    // an owned id, no session, no PR yet), every dependency merged, and a
    // SCOPE.json the launch can use (the cycle raises unlaunchable otherwise).
    r.launchable = r.state === 'OPEN' && r.status === 'cell:queued'
      && r.worker !== null && ownedIds.includes(r.worker)
      && !r.session && !r.pr && r.depsMerged;
  }
  return { rows, edges };
}

function createModel({ now = () => Date.now(), ttlMs = TTL_MS, peerReader = peers.createPeerReader({ now }) } = {}) {
  const cache = new Map();   // config file -> { at, data }

  // A route that reads local state answers 404 for a peer: it has none here.
  function local(fleet, what) {
    if (peers.isPeer(fleet)) throw httpError(404, `fleet ${fleet.id} is a peer, read from GitHub: it has no ${what} here`);
    return fleet;
  }

  function fleetList(fleets) {
    const ids = fleetIds(fleets);
    return fleets.map((f, i) => (peers.isPeer(f) ? {
      id: ids[i],
      peer: true,
      file: f.file,
      repo: f.peer.repo,
      epic: f.peer.epic,
      account: f.peer.account,
      // null: the account's own login, read with the peer.
      coordinators: f.peer.coordinators,
    } : {
      id: ids[i],
      peer: false,
      file: f.file,
      repo: f.config.repo,
      epic: f.config.epic,
      targets: f.config.targets.map(t => t.repo),
      workers: Object.fromEntries(Object.entries(f.config.workers).map(([id, w]) => [id, w.mode])),
      stateDir: f.config.stateDir,
    }));
  }

  function fleetById(fleets, id) {
    const i = fleetIds(fleets).indexOf(id);
    if (i < 0) throw httpError(404, `no fleet ${JSON.stringify(id)}`);
    return { id, ...fleets[i] };
  }

  // The tracker reads for one fleet, cached for ttlMs.
  function trackerData(fleet, { refresh = false } = {}) {
    const hit = cache.get(fleet.file);
    if (!refresh && hit && now() - hit.at < ttlMs) return hit.data;
    cache.delete(fleet.file);
    const cfg = fleet.config;
    const tracker = new Tracker(cfg.bins, cfg.forges);
    const list = tracker.listIssues(cfg.repo, { label: cfg.programLabel });
    if (!list.ok) throw httpError(502, `issue list for ${cfg.repo} failed: ${list.error}`);
    const issues = list.issues.filter(i => scope.partOf(i.body) === cfg.epic);
    const heads = scope.packageBranches(issues);
    const pulls = [];
    for (const t of cfg.targets) {
      const p = tracker.listPulls(t.repo, heads);
      if (!p.ok) throw httpError(502, `PR list for ${t.repo} failed: ${p.error}`);
      pulls.push(...p.pulls.map(x => ({ ...x, repo: t.repo })));
    }
    const comments = {};
    for (const i of issues) {
      const d = scope.describe(i);
      const pr = prForBranch(pulls, d.scope && d.scope.branch);
      if (!pr || comments[`${pr.repo}#${pr.number}`]) continue;
      const c = tracker.listComments(pr.repo, pr.number);
      if (!c.ok) throw httpError(502, `comments on ${pr.repo}#${pr.number} failed: ${c.error}`);
      comments[`${pr.repo}#${pr.number}`] = c.comments;
    }
    const data = { at: new Date(now()).toISOString(), issues, pulls, comments };
    cache.set(fleet.file, { at: now(), data });
    return data;
  }

  function packages(fleet, opts) {
    if (peers.isPeer(fleet)) return peerPackages(fleet, opts);
    const cfg = fleet.config;
    const data = trackerData(fleet, opts);
    const state = new Store(cfg.stateDir).load();
    const stampMod = require(path.join(cfg.scriptsDir, 'stamp.js'));
    const { rows, edges } = rowsOf(data, { stampMod, ownedIds: cfg.ownedIds, sessions: state.sessions });
    return { fleet: fleet.id, fetchedAt: data.at, packages: rows, edges };
  }

  // A peer's packages, as packages() answers them, with the newest summary
  // its coordinators posted (null when there is none) and who they are. No
  // worker is owned here, so no package is launchable.
  function peerPackages(fleet, opts) {
    const data = peerReader.read(fleet, opts);
    // The stamp parser only when a package has a PR, so a peer with none reads without the plugin.
    const stampMod = data.pulls.length ? peers.stampModule() : null;
    const { rows, edges } = rowsOf(data, { stampMod, ownedIds: [], sessions: {} });
    return { fleet: fleet.id, fetchedAt: data.at, peer: true, packages: rows, edges, summary: data.summary, summaryError: data.summaryError, coordinators: data.coordinators };
  }

  // The `fleet status --json` view (bin/fleet.js status).
  function sessions(fleet) {
    const cfg = local(fleet, 'sessions').config;
    const state = new Store(cfg.stateDir).load();
    const list = Object.values(state.sessions).map(s => ({ ...s, alive: ['launching', 'running'].includes(s.status) && isAlive(s.pid) }));
    return { stateDir: cfg.stateDir, streak: state.streak, latched: state.latched, lastCycleId: state.lastCycleId, unposted: state.unposted, sessions: list, dispatches: state.dispatches };
  }

  // Every cycle record, newest first by cycle id (an id starts with its UTC
  // time, so the order is the time order). A record that does not parse throws.
  function readCycles(fleet) {
    const dir = path.join(fleet.config.stateDir, 'cycles');
    let names;
    try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    return names.map(n => {
      const file = path.join(dir, n);
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (e) { throw new Error(`cycle record ${file} is not JSON: ${e.message}`); }
    }).sort((a, b) => String(b.cycleId).localeCompare(String(a.cycleId)));
  }

  function cycles(fleet, { limit } = {}) {
    const all = readCycles(local(fleet, 'cycle records'));
    return { cycles: limit === undefined ? all : all.slice(0, limit) };
  }

  // An alarm is its code and package (issue). One in the newest record is
  // open; one in an older record and not the newest is resolved. Each carries
  // the first and last cycle it appeared in, and the detail of the last.
  function alarms(fleet) {
    const all = readCycles(local(fleet, 'cycle records; its alarms are in its packages\' summary'));
    if (!all.length) return { newest: null, open: [], resolved: [] };
    const newest = all[0];
    const seen = new Map();
    for (const rec of all.slice().reverse()) {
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

  return { fleetList, fleetById, packages, sessions, cycles, alarms, drop: () => { cache.clear(); peerReader.drop(); } };
}

// limit from a query string: absent, or a positive integer; anything else is a 400.
function parseLimit(query) {
  const v = query.get('limit');
  if (v === null) return undefined;
  if (!/^[1-9]\d*$/.test(v)) throw httpError(400, `limit must be a positive integer, got ${JSON.stringify(v)}`);
  return Number(v);
}

// The one model the routes share, so its cache is shared across them.
const model = createModel();

module.exports = { model, createModel, fleetIds, prForBranch, parseLimit, httpError, TTL_MS };
