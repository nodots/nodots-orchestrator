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
 *                     package's PR (for its VERIFIED stamp), batched per repo,
 *                     and each package's last activity (readActivity), batched
 *                     per repo; a failed activity read leaves its rows null.
 *                     Read in a worker thread (offload.js), so one fleet's
 *                     read holds no other request. Cached per config for 30 s;
 *                     refresh reads again.
 * Each package row carries its issue's open alarms (those in the newest cycle
 * record), read from <stateDir>/cycles/ on every packages call, not cached.
 * A tracker read that fails throws a 502 naming what failed: a fleet with no
 * answer is an error, never an empty fleet.
 *
 * A peer (peers.js, U3.2) is another machine's fleet, read from GitHub only:
 * its packages in the same rows, never launchable, with no session, and the
 * newest cycle summary its coordinators posted. It has no local state, so its
 * sessions, cycles and alarms are a 404.
 *
 * A drop fleet (peers.js, L0.3) is a peer read from <dir>/snapshot.json on
 * this machine: its packages are the snapshot's rows, never launchable, with
 * the snapshot's host, time and staleness (FLEET_DROP_STALE_MINUTES); its
 * sessions, cycles and alarms are the snapshot's. Cached as a local fleet's
 * tracker reads are; refresh reads the file again. A snapshot that cannot be
 * read is a 502, except in the fleet list, which shows null for what it lacks.
 */

const fs = require('fs');
const path = require('path');
const { Store } = require('../store');
const { Tracker } = require('../tracker');
const scope = require('../scope');
const { isAlive } = require('../exec');
const peers = require('./peers');
const { offload } = require('./offload');
const { defaultColor } = require('../palette');

const TTL_MS = 30 * 1000;

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// A fleet's id: its config file's name without .json and a trailing .config,
// characters outside [A-Za-z0-9._-] as "-". A second config of the same name
// gets the first of "-2", "-3", ... no fleet has taken yet, in the order the
// configs were given, so every id is unique. A peer's is peer-<owner>-<repo>-<epic>;
// a drop fleet's is drop-<label>, else drop-<dir basename>.
function idName(f) {
  if (peers.isDrop(f)) return `drop-${f.peer.label || path.basename(f.peer.dir)}`;
  if (f.peer) return `peer-${f.peer.repo.replace('/', '-')}-${f.peer.epic}`;
  return path.basename(f.file).replace(/\.json$/i, '').replace(/\.config$/i, '');
}

function fleetIds(fleets) {
  const taken = new Set();
  return fleets.map(f => {
    const name = idName(f);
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

// Check-run and status-context states, by the bucket a row counts them in. A
// state this map does not name counts as pending (ciOf), so a state GitHub
// adds later never reads as green. COMPLETED, a check run with no conclusion,
// is left out for that reason.
const CI_BUCKET = {
  SUCCESS: 'pass', NEUTRAL: 'pass', SKIPPED: 'pass',
  FAILURE: 'fail', ERROR: 'fail', TIMED_OUT: 'fail', CANCELLED: 'fail', ACTION_REQUIRED: 'fail', STARTUP_FAILURE: 'fail', STALE: 'fail',
  QUEUED: 'pending', IN_PROGRESS: 'pending', PENDING: 'pending', WAITING: 'pending', EXPECTED: 'pending', REQUESTED: 'pending',
};

// ciOf(pr) -> { state, pass, fail, pending } | null: the head commit's check
// rollup (tracker.js PR_FIELDS). state is the forge's rollup state, as given;
// the counts are of check runs and status contexts together. null when the
// read carries no rollup: a head with no checks, or a Gitea PR, whose rollup
// costs one request per PR (forge/gitea.js listOpenPullsForReview).
function ciOf(pr) {
  const nodes = pr && pr.commits && Array.isArray(pr.commits.nodes) ? pr.commits.nodes : [];
  const last = nodes[nodes.length - 1];
  const roll = last && last.commit ? last.commit.statusCheckRollup : null;
  if (!roll || typeof roll.state !== 'string') return null;
  const ctx = roll.contexts || {};
  const out = { state: roll.state, pass: 0, fail: 0, pending: 0 };
  for (const list of [ctx.checkRunCountsByState, ctx.statusContextCountsByState]) {
    for (const { state, count } of Array.isArray(list) ? list : []) out[CI_BUCKET[state] || 'pending'] += count;
  }
  return out;
}

// Whether a PR is offered for merge: its title starts [READY]: (the prefix
// verify.js retitles to and from) and it is not a draft. Its checks are ci.
function readyOf(pr) {
  return /^\[READY\]:/.test(String(pr.title || '')) && !pr.isDraft;
}

// The last VERIFIED stamp in a PR's comments, in comment order, whatever sha it
// names; current when that sha is the PR's head.
function lastStamp(stampMod, comments, headSha) {
  const all = new RegExp(stampMod.STAMP.source, 'gm');
  let last = null;
  for (const c of comments) for (const m of String(c.body || '').matchAll(all)) last = { suite: m[1], sha: m[2] };
  return last && { ...last, current: last.sha === headSha };
}

// A drop snapshot row's pr, with the fields a snapshot from before A0.1 lacks
// as null. A field the snapshot has is kept as the fleet's machine built it.
function dropPr(pr) {
  if (!pr || typeof pr !== 'object') return null;
  const had = k => (pr[k] === undefined ? null : pr[k]);
  return { ...pr, base: had('base'), ci: had('ci'), ready: had('ready') };
}

// The open alarms by issue, Map<issue number, [{ code, detail }]>, of a list
// of open alarms as model.alarms answers them; one with no issue is on no row.
function alarmsByIssue(open) {
  const by = new Map();
  for (const a of open) {
    if (a.issue === null || a.issue === undefined) continue;
    if (!by.has(a.issue)) by.set(a.issue, []);
    by.get(a.issue).push({ code: a.code, detail: a.detail });
  }
  return by;
}

// An issue's URL on its tracker, as unblock.js builds an unblock item's url
// (issueUrl there): under the repo's forge url when the repo is on Gitea, else
// on github.com. tracker: { repo, forges } (a config's; a peer has no forges).
function issueUrl(tracker, number) {
  const f = (tracker.forges || {})[tracker.repo];
  return f && f.type === 'gitea' && f.url ? `${f.url}/${tracker.repo}/issues/${number}` : `https://github.com/${tracker.repo}/issues/${number}`;
}

// The package rows and dependsOn edges of tracker data, for a fleet whose owned
// worker ids and session records are given (a peer has neither). alarms: the
// open alarms by issue (alarmsByIssue); a row with none, or a peer's, has [].
// tracker: { repo, forges }, the repo the issues are in, for each row's url.
function rowsOf(data, { stampMod, ownedIds, sessions, alarms = new Map(), tracker }) {
  if (!tracker || typeof tracker.repo !== 'string' || !tracker.repo) throw new Error('rowsOf: tracker.repo is required, to build each row\'s issue URL');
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
      // The issue on its tracker (G0.8): what a Blocked card links to.
      url: issueUrl(tracker, i.number),
      state: String(i.state).toUpperCase(),
      status,
      worker: worker || null,
      phase: phaseLine(i.body),
      branch: typeof sc.branch === 'string' ? sc.branch : null,
      dependsOn: Array.isArray(sc.dependsOn) ? sc.dependsOn : [],
      problems: d.problems,
      // base: the branch the PR targets. ci: its head's checks (ciOf), null
      // when the forge gives none. ready: titled [READY]: and no draft (A0.1).
      pr: pr && {
        repo: pr.repo, number: pr.number, head: pr.headRefOid, state: String(pr.state).toUpperCase(), isDraft: Boolean(pr.isDraft), url: pr.url,
        base: typeof pr.baseRefName === 'string' && pr.baseRefName ? pr.baseRefName : null, ci: ciOf(pr), ready: readyOf(pr),
      },
      stamp: pr ? lastStamp(stampMod, data.comments[`${pr.repo}#${pr.number}`] || [], pr.headRefOid) : null,
      // Merged: the sync's cell:merged label, or the package PR merged.
      merged: status === 'cell:merged' || Boolean(pr && String(pr.state).toUpperCase() === 'MERGED'),
      session: Boolean(sessions[i.number]),
      // What last happened to the package and when (readActivity); null when
      // the read supplies none, as a peer's does not.
      lastActivity: (data.lastActivity && data.lastActivity[i.number]) || null,
      // The open alarms on the package's issue: those in the newest cycle record.
      alarms: alarms.get(i.number) || [],
      // A work package: a cell: label, or a SCOPE.json block (even a broken
      // one). An issue with neither (a gate, a decision, a bug) is not one.
      package: status !== null || !(d.problems.length === 1 && d.problems[0] === scope.NO_BLOCK),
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

// A local fleet's tracker reads: the epic's issues, each target's PRs on the
// package branches, and the comments on each package PR. Synchronous (every
// call is spawnSync), so the server runs it in a worker thread (offload.js).
function readLocal(cfg) {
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
  // Each package PR's comments, in one batched read per repo.
  const byRepo = new Map();
  for (const i of issues) {
    const d = scope.describe(i);
    const pr = prForBranch(pulls, d.scope && d.scope.branch);
    if (!pr) continue;
    if (!byRepo.has(pr.repo)) byRepo.set(pr.repo, []);
    byRepo.get(pr.repo).push(pr.number);
  }
  const comments = {};
  for (const [repo, numbers] of byRepo) {
    const c = tracker.listCommentsMany(repo, numbers);
    if (!c.ok) throw httpError(502, `${c.error}`);
    for (const n of Object.keys(c.comments)) comments[`${repo}#${n}`] = c.comments[n];
  }
  return { issues, pulls, comments, lastActivity: readActivity(tracker, cfg.repo, issues, pulls) };
}

// Each package's last activity, { <issue number>: { kind, text, at } | null }:
// the newest of its issue's and its package PR's, in one batched read per repo
// (tracker.js lastActivityMany). A read that fails is logged, adds no error to
// the answer, and leaves null on every row it was to supply: the issue's
// event alone is not the newest when its PR's could not be read.
function readActivity(tracker, hostRepo, issues, pulls) {
  const { newerEvent } = require('../tracker');
  const want = new Map();   // repo -> { issues: [], pulls: [] }
  const ask = (repo, kind, n) => {
    if (!want.has(repo)) want.set(repo, { issues: [], pulls: [] });
    want.get(repo)[kind].push(n);
  };
  const prOf = new Map();
  for (const i of issues) {
    ask(hostRepo, 'issues', i.number);
    const d = scope.describe(i);
    const pr = prForBranch(pulls, d.scope && d.scope.branch);
    if (pr) { prOf.set(i.number, pr); ask(pr.repo, 'pulls', pr.number); }
  }
  const got = new Map();
  for (const [repo, w] of want) {
    let r;
    try { r = tracker.lastActivityMany(repo, w); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r.ok) console.error(`fleet-ui: last activity for ${repo} not read, its rows show none: ${r.error}`);
    got.set(repo, r.ok ? r : null);
  }
  const out = {};
  for (const i of issues) {
    const host = got.get(hostRepo);
    const pr = prOf.get(i.number);
    const prRead = pr ? got.get(pr.repo) : undefined;
    if (!host || prRead === null) { out[i.number] = null; continue; }
    const mine = host.issues[i.number] || null;
    out[i.number] = pr ? newerEvent(mine, prRead.pulls[pr.number] || null) : mine;
  }
  return out;
}

// cached(cache, key, refresh, load) -> Promise<data>: the cached answer while
// it is younger than ttlMs, else load()'s, stamped with the read time. While a
// load runs, every caller for the key shares it; refresh starts a new one.
function makeCached(now, ttlMs) {
  const inflight = new Map();
  return function cached(cache, key, refresh, load) {
    const hit = cache.get(key);
    if (!refresh && hit && now() - hit.at < ttlMs) return Promise.resolve(hit.data);
    if (!refresh && inflight.has(key)) return inflight.get(key);
    const run = load().then(
      raw => {
        const data = { at: new Date(now()).toISOString(), ...raw };
        cache.set(key, { at: now(), data });
        if (inflight.get(key) === run) inflight.delete(key);
        return data;
      },
      e => { if (inflight.get(key) === run) inflight.delete(key); throw e; },
    );
    inflight.set(key, run);
    return run;
  };
}

function createModel({ now = () => Date.now(), ttlMs = TTL_MS, peerReader = peers.createPeerReader({ now }) } = {}) {
  const cache = new Map();   // config file -> { at, data }
  const cached = makeCached(now, ttlMs);
  const dropCache = new Map();   // drop fleet file -> { at, snapshot }

  // A route that reads local state answers 404 for a peer: it has none here.
  function local(fleet, what) {
    if (peers.isPeer(fleet)) throw httpError(404, `fleet ${fleet.id} is a peer, read from GitHub: it has no ${what} here`);
    return fleet;
  }

  // A drop fleet's snapshot, cached for ttlMs; refresh reads the file again.
  // A small local file, read on this thread. A read that fails throws its 502
  // and leaves the cache as it was.
  function dropSnapshot(fleet, { refresh = false } = {}) {
    const hit = dropCache.get(fleet.file);
    if (!refresh && hit && now() - hit.at < ttlMs) return hit.snapshot;
    const snapshot = peers.readDrop(fleet);
    dropCache.set(fleet.file, { at: now(), snapshot });
    return snapshot;
  }

  // A drop fleet's entry in the list: what its snapshot says, null where the
  // snapshot cannot be read. The list never fails on a snapshot.
  function dropEntry(f, id) {
    let s = null;
    try { s = dropSnapshot(f); } catch (e) { if (e.status !== 502) throw e; }
    return {
      id,
      peer: true,
      drop: true,
      file: f.file,
      dir: f.peer.dir,
      host: s ? s.host : null,
      at: s ? s.at : null,
      repo: s ? s.fleet.repo : null,
      epic: s ? s.fleet.epic : null,
      // The default of the snapshot's repo and epic; null with them.
      color: s ? defaultColor(s.fleet.repo, s.fleet.epic) : null,
      targets: s ? s.fleet.targets : null,
      workers: s ? s.fleet.workers : null,
    };
  }

  function fleetList(fleets) {
    const ids = fleetIds(fleets);
    return fleets.map((f, i) => (peers.isDrop(f) ? dropEntry(f, ids[i]) : peers.isPeer(f) ? {
      id: ids[i],
      peer: true,
      file: f.file,
      repo: f.peer.repo,
      epic: f.peer.epic,
      // A peer's config is on its own machine: the default of its repo and epic.
      color: defaultColor(f.peer.repo, f.peer.epic),
      account: f.peer.account,
      // null: the account's own login, read with the peer.
      coordinators: f.peer.coordinators,
    } : {
      id: ids[i],
      peer: false,
      file: f.file,
      repo: f.config.repo,
      epic: f.config.epic,
      // The config's color, or defaultColor(repo, epic) (config.js validate).
      color: f.config.color,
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

  // The tracker reads for one fleet, cached for ttlMs, read in a worker thread.
  // A read already running for the fleet is shared, not started again.
  function trackerData(fleet, { refresh = false } = {}) {
    return cached(cache, fleet.file, refresh, () => offload('local', fleet.config));
  }

  async function packages(fleet, opts) {
    if (peers.isDrop(fleet)) return dropPackages(fleet, opts);
    if (peers.isPeer(fleet)) return peerPackages(fleet, opts);
    const cfg = fleet.config;
    const data = await trackerData(fleet, opts);
    const state = new Store(cfg.stateDir).load();
    const stampMod = require(path.join(cfg.scriptsDir, 'stamp.js'));
    // The open alarms, read from the cycle records on every call (not cached
    // with the tracker data), so a new record shows without refresh.
    const open = alarmsByIssue(alarms(fleet).open);
    const { rows, edges } = rowsOf(data, { stampMod, ownedIds: cfg.ownedIds, sessions: state.sessions, alarms: open, tracker: { repo: cfg.repo, forges: cfg.forges } });
    // The cycle lock, read on every call (not cached with the tracker data):
    // the unblock wizard disables Apply while a cycle holds it.
    const lock = new Store(cfg.stateDir).peekLock(cfg.maxCycleMinutes * 60000);
    return { fleet: fleet.id, fetchedAt: data.at, packages: rows, edges, lock };
  }

  // A peer's packages, as packages() answers them, with the newest summary
  // its coordinators posted (null when there is none) and who they are. No
  // worker is owned here, so no package is launchable.
  async function peerPackages(fleet, opts) {
    const data = await peerReader.read(fleet, opts);
    // The stamp parser only when a package has a PR, so a peer with none reads without the plugin.
    const stampMod = data.pulls.length ? peers.stampModule() : null;
    // A peer is read from GitHub only (peers.js): its issues are on github.com.
    const { rows, edges } = rowsOf(data, { stampMod, ownedIds: [], sessions: {}, tracker: { repo: fleet.peer.repo } });
    return { fleet: fleet.id, fetchedAt: data.at, peer: true, packages: rows, edges, summary: data.summary, summaryError: data.summaryError, coordinators: data.coordinators };
  }

  // A drop fleet's packages: the snapshot's rows and edges. No worker is owned
  // here, so no row is launchable, whatever it was on the fleet's machine.
  // snapshot: who exported it and when, its age, and whether it is older than
  // FLEET_DROP_STALE_MINUTES (L-D4). No summary: the cycles are the snapshot's.
  function dropPackages(fleet, opts) {
    const s = dropSnapshot(fleet, opts);
    const minutes = peers.dropStaleMinutes();
    const ageSeconds = Math.floor((now() - Date.parse(s.at)) / 1000);
    // The open alarms are the snapshot's, so a snapshot from before rows had
    // alarms has them too.
    const open = alarmsByIssue(s.alarms.open);
    return {
      fleet: fleet.id,
      fetchedAt: s.packages.fetchedAt,
      peer: true,
      drop: true,
      // url: the snapshot's, as the fleet's machine built it. A snapshot from
      // before rows had one answers null: its forge is not known here.
      // pr: the snapshot's. One from before a pr had base, ci and ready (A0.1)
      // answers each as null: the PR's title and checks are not known here.
      packages: s.packages.packages.map(r => ({ ...r, url: typeof r.url === 'string' ? r.url : null, pr: dropPr(r.pr), lastActivity: r.lastActivity || null, alarms: open.get(r.issue) || [], launchable: false })),
      edges: s.packages.edges,
      snapshot: { host: s.host, at: s.at, ageSeconds, stale: ageSeconds > minutes * 60 },
    };
  }

  // The `fleet status --json` view (bin/fleet.js status). A drop fleet's is
  // the snapshot's, which carries no stateDir.
  function sessions(fleet) {
    if (peers.isDrop(fleet)) return dropSnapshot(fleet).sessions;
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
    const all = peers.isDrop(fleet) ? dropSnapshot(fleet).cycles : readCycles(local(fleet, 'cycle records'));
    return { cycles: limit === undefined ? all : all.slice(0, limit) };
  }

  // An alarm is its code and package (issue). One in the newest record is
  // open; one in an older record and not the newest is resolved. Each carries
  // the first and last cycle it appeared in, and the detail of the last.
  function alarms(fleet) {
    // A drop fleet's: the snapshot's, which validate checked against its cycles.
    if (peers.isDrop(fleet)) return dropSnapshot(fleet).alarms;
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

  return { fleetList, fleetById, packages, sessions, cycles, alarms, dropSnapshot, drop: () => { cache.clear(); dropCache.clear(); peerReader.drop(); } };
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

module.exports = { model, createModel, makeCached, readLocal, rowsOf, fleetIds, prForBranch, parseLimit, httpError, TTL_MS };
