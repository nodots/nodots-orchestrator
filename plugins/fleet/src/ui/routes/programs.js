'use strict';

/*
 * GET /api/programs[?refresh=1] -> { programs, edges }: the fleet of fleets (U3.3).
 *
 * One program per epic a fleet here runs or watches, local and peer, in fleet
 * order: { id, repo, epic, title, fleet, fleets, peer, watched: true, merged,
 * total, dependsOn, problems, error }. merged and total count the packages
 * route's rows (model.js). id is <owner/repo>#<epic>, lower-cased, as GitHub
 * compares names; an epic two fleets read is one program, under the first,
 * with both in fleets.
 *
 * Each epic body declares the programs it depends on in one line (U-D7):
 *
 *   **Depends on programs:** <owner/repo>#<epic>, ...
 *
 * Each entry is an edge { from, to }, from the program depended on to the one
 * that depends on it, as the packages' edges run. A program a line names that
 * no fleet here reads follows the fleets' programs with watched: false, and no
 * fleet and no counts. An entry that is not <owner/repo>#<epic>, or that names
 * its own program, is in problems, never an edge and never dropped; so is an
 * entry whose edge would close a cycle of programs.
 *
 * A fleet whose read fails (a 502) is its program with error and null counts,
 * never counts of zero; the other fleets still answer. The epic body is read
 * as the fleet's packages are: a local fleet's through Tracker, a peer's under
 * its account (peers.js). Cached per fleet as they are; refresh=1 reads again.
 * A drop fleet's epic is its snapshot's title and closed mark, with no body.
 */

const { Tracker } = require('../../tracker');
const { run, runJson } = require('../../exec');
const { model, makeCached, httpError, TTL_MS } = require('../model');
const peers = require('../peers');
const { offload } = require('../offload');

const PAGE_LIMIT = Number(process.env.FLEET_PAGE_LIMIT || 1000);
const LINE = /^[ \t]*\*\*Depends on programs:\*\*(.*)$/gm;
const ENTRY = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9]\d*)$/;

const keyOf = (repo, epic) => `${repo}#${epic}`.toLowerCase();

// dependsOnPrograms(body) -> { programs: [id], problems: [text] }, in line order,
// one entry once. An entry may be in backticks; an empty one (a trailing comma) is none.
function dependsOnPrograms(body) {
  const programs = [];
  const problems = [];
  for (const m of String(body || '').matchAll(LINE)) {
    for (const raw of m[1].split(',')) {
      const entry = raw.trim().replace(/^`(.*)`$/, '$1').trim();
      if (!entry) continue;
      const e = ENTRY.exec(entry);
      if (!e || e[1].split('/').some(p => p === '.' || p === '..')) { problems.push(`${entry} is not <owner/repo>#<epic>`); continue; }
      const id = keyOf(e[1], e[2]);
      if (!programs.includes(id)) programs.push(id);
    }
  }
  return { programs, problems };
}

// A peer's gh environment: GH_TOKEN from `gh auth token -u <account>`, as
// peers.js reads it, or this process's when it names no account. The token is
// never put in an error: stdout may hold one, so only stderr and the status
// are reported. A copy of peers.js ghFor's token step, which that module does
// not export; a change to one is a change to both.
function peerEnv(bin, peer) {
  if (!peer.account) return process.env;
  const bare = { ...process.env };
  delete bare.GH_TOKEN;
  delete bare.GITHUB_TOKEN;
  const t = run(bin, ['auth', 'token', '-u', peer.account], { env: bare });
  const token = t.status === 0 && !t.error ? t.stdout.trim() : '';
  if (!token) throw httpError(502, `peer ${peer.repo}#${peer.epic}: gh auth token -u ${peer.account} gave no token: ${t.error || t.stderr.trim() || `gh exited ${t.status}`}`);
  return { ...bare, GH_TOKEN: token };
}

// The epic issue of a fleet. A local fleet's is one `gh issue view`, so its
// cost does not grow with the host repo. A peer's comes from its repo's issue
// list, the list its packages are read from, so it needs no gh call an
// account cannot answer.
function readEpic(fleet) {
  let repo, epic, issues;
  if (peers.isPeer(fleet)) {
    ({ repo, epic } = fleet.peer);
    const bin = process.env.GH_BIN || 'gh';
    const r = runJson(bin, ['issue', 'list', '--repo', repo, '--state', 'all', '--limit', String(PAGE_LIMIT), '--json', 'number,title,body,state'], { env: peerEnv(bin, fleet.peer) });
    if (!Array.isArray(r.json)) throw httpError(502, `peer ${repo}#${epic}: issue list for ${repo} failed: ${r.error || r.stderr.trim() || 'not a list'}`);
    if (r.json.length >= PAGE_LIMIT) throw httpError(502, `peer ${repo}#${epic}: issue list filled the page limit of ${PAGE_LIMIT}; raise FLEET_PAGE_LIMIT`);
    issues = r.json;
  } else {
    // The epic issue itself, not the host repo's issue list.
    ({ repo, epic } = fleet.config);
    const v = new Tracker(fleet.config.bins, fleet.config.forges).viewIssue(repo, epic);
    if (!v.ok) throw httpError(502, `epic #${epic} in ${repo} cannot be read: ${v.error}`);
    issues = [v.issue];
  }
  const found = issues.find(i => i.number === epic);
  if (!found) throw httpError(502, `epic #${epic} is not in ${repo}'s issue list`);
  // closed: the fleet is closed (close.js marks a fleet closed by closing its epic).
  return { title: found.title, body: found.body, closed: String(found.state || '').toUpperCase() === 'CLOSED' };
}

// reaches(edges, from, to) -> whether a path of edges runs from `from` to `to`.
function reaches(edges, from, to) {
  const seen = new Set();
  const todo = [from];
  while (todo.length) {
    const id = todo.pop();
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of edges) if (e.from === id) todo.push(e.to);
  }
  return false;
}

function createPrograms({ now = () => Date.now() } = {}) {
  const cache = new Map();   // fleet file -> { at, data: epic }
  const local = makeCached(now, TTL_MS);
  const peer = makeCached(now, peers.TTL_MS);

  // A fleet's epic, cached as its packages are; read in a worker thread. A
  // drop fleet's is its snapshot's (L0.3), which carries no body: no gh call,
  // and so no Depends on programs line.
  async function epicOf(fleet, refresh) {
    if (peers.isDrop(fleet)) {
      const s = model.dropSnapshot(fleet, { refresh });
      return { title: s.epic.title, body: '', closed: s.epic.closed };
    }
    const cached = peers.isPeer(fleet) ? peer : local;
    const arg = peers.isPeer(fleet) ? { file: fleet.file, peer: fleet.peer } : { file: fleet.file, config: fleet.config };
    const { at, ...epic } = await cached(cache, fleet.file, refresh, () => offload('epic', arg));
    return epic;
  }

  async function programs(fleets, { refresh = false } = {}) {
    const list = model.fleetList(fleets);
    // Every fleet's packages and epic at once; each read is a worker thread.
    const reads = new Map(list.map(f => {
      const fleet = model.fleetById(fleets, f.id);
      return [f.id, Promise.all([model.packages(fleet, { refresh }), epicOf(fleet, refresh)]).then(v => ({ v }), e => ({ e }))];
    }));
    const byId = new Map();
    for (const f of list) {
      const { repo } = f;
      // A drop fleet whose snapshot cannot be read names no epic: its own
      // program, keyed by its file, carrying the read's error.
      const id = repo === null ? f.file : keyOf(repo, f.epic);
      const seen = byId.get(id);
      if (seen) { seen.fleets.push(f.id); continue; }
      const node = { id, repo, epic: f.epic, title: null, fleet: f.id, fleets: [f.id], peer: f.peer, watched: true, merged: null, total: null, dependsOn: [], problems: [], error: null };
      byId.set(id, node);
      const read = await reads.get(f.id);
      try {
        if (read.e) throw read.e;
        const rows = read.v[0].packages;
        const epic = read.v[1];
        const deps = dependsOnPrograms(epic.body);
        node.title = epic.title;
        node.merged = rows.filter(r => r.merged).length;
        node.total = rows.length;
        node.dependsOn = deps.programs.filter(d => d !== id);
        node.problems = [...(deps.programs.includes(id) ? [`${id} names its own program`] : []), ...deps.problems];
      } catch (e) {
        if (e.status !== 502) throw e;
        Object.assign(node, { title: null, merged: null, total: null, dependsOn: [], problems: [], error: e.message });
      }
    }

    const edges = [];
    const watched = [...byId.values()];
    for (const node of watched) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) {
          const [repo, epic] = dep.split('#');
          byId.set(dep, { id: dep, repo, epic: Number(epic), title: null, fleet: null, fleets: [], peer: false, watched: false, merged: null, total: null, dependsOn: [], problems: [], error: null });
        }
        // An edge that closes a cycle has no layout: it is the dependent's
        // problem, and the rest of the graph is still drawn.
        if (reaches(edges, node.id, dep)) node.problems.push(`${dep} -> ${node.id} closes a cycle of programs; not drawn`);
        else edges.push({ from: dep, to: node.id });
      }
    }
    return { programs: [...byId.values()], edges };
  }

  return { programs, epicOf, drop: () => cache.clear() };
}

const shared = createPrograms();

// The fleets route (fleets.js) reads each fleet's closed mark through the same
// cache. A property on the routes array: the server reads only its elements.
module.exports = [
  {
    method: 'GET',
    path: '/api/programs',
    handler: ({ fleets, query }) => shared.programs(fleets, { refresh: query.get('refresh') === '1' }),
  },
];
module.exports.epicOf = (fleet, refresh) => shared.epicOf(fleet, refresh);
module.exports.readEpic = readEpic;
