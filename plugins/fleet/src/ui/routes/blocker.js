'use strict';

// GET /api/fleets/:id/packages/:issue/blocker -> { issue, id, branch, repo,
// exists, text, writtenAt, blocker, answered }: the package's BLOCKER.md as it is on
// origin/<branch>, and parsed (src/blocker.js) for the Now view's options and
// recommendation. The branch is the package row's (SCOPE.json on the issue),
// never the request's. Each target's clone is fetched for that branch, at most
// once a minute per branch, then read with git show; the first target that
// has the file answers. A peer's clones are not on this machine: 404, as every
// route that reads local state answers for a peer.
// writtenAt: the time of the last commit that changed the file. answered: for
// each ask id, the latest answer given since writtenAt, { at, how, text }: a
// coordinator's reason (how "coordinator", or "coordinator on the branch") or
// a relaunch's reason (how "relaunch") whose decision starts with the id. The worker clears
// the file; until then an answered ask is shown as answered, not as a choice.
// Read-only for the tracker and the state.
const { execFile } = require('child_process');
const { model, httpError } = require('../model');
const { parseBlocker } = require('../../blocker');
const peers = require('../peers');
const { Store } = require('../../store');

const TTL_MS = 60000;
const TIMEOUT_MS = 20000;
const cache = new Map();

function git(bin, args) {
  return new Promise(resolve => {
    execFile(bin, args, { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || (err && err.message) || '') });
    });
  });
}

async function read(fleet, row) {
  const bin = (fleet.config.bins && fleet.config.bins.git) || 'git';
  const file = `.agentic/cells/${row.branch}/BLOCKER.md`;
  for (const t of fleet.config.targets) {
    if (!t.localPath) continue;
    await git(bin, ['-C', t.localPath, 'fetch', '--quiet', 'origin', `refs/heads/${row.branch}:refs/remotes/origin/${row.branch}`]);
    const r = await git(bin, ['-C', t.localPath, 'show', `refs/remotes/origin/${row.branch}:${file}`]);
    if (!r.ok) continue;
    const l = await git(bin, ['-C', t.localPath, 'log', '-1', '--format=%cI', `refs/remotes/origin/${row.branch}`, '--', file]);
    return { repo: t.repo, exists: true, text: r.stdout, writtenAt: l.ok && l.stdout.trim() ? new Date(l.stdout.trim()).toISOString() : null };
  }
  return { repo: null, exists: false, text: null, writtenAt: null };
}

const escape = t => t.replace(/[.*+?^${}()|[\]\\]/g, m => `\\${m}`);

// answersOf(state, row, asks, since) -> { [askId]: { at, how, text } }
function answersOf(state, row, asks, since) {
  const given = [
    ...Object.values(state.coordinators || {}).filter(c => Number(c.issue) === row.issue)
      .map(c => ({ at: c.startedAt, how: c.onBranch ? 'coordinator on the branch' : 'coordinator', text: c.reason })),
    ...((state.dispatches || {})[row.id] || []).filter(d => d.reason === 'relaunch' && d.note)
      .map(d => ({ at: d.ts, how: 'relaunch', text: d.note })),
  ].filter(g => g.at && typeof g.text === 'string' && (!since || g.at >= since));
  const out = {};
  for (const a of asks) {
    if (!a.id) continue;
    // The id where a decision starts: the reason's start, or after "Decided: "
    // or "answered: " (the UI's forms); a mention inside a quoted question is not one.
    const re = new RegExp(`(^|Decided: |answered: )${escape(a.id)}(?![\\w.-]*\\w)`);
    const hits = given.filter(g => re.test(g.text)).sort((x, y) => (x.at < y.at ? 1 : -1));
    if (hits.length) out[a.id] = hits[0];
  }
  return out;
}

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/packages/:issue/blocker',
    handler: async ({ fleets, params }) => {
      const fleet = model.fleetById(fleets, params.id);
      if (peers.isPeer(fleet)) throw httpError(404, `fleet ${fleet.id} is a peer, read from GitHub: it has no clones here`);
      const issue = Number(params.issue);
      if (!Number.isSafeInteger(issue) || issue <= 0) throw httpError(400, 'issue must be a positive integer');
      const row = (await model.packages(fleet)).packages.find(r => r.issue === issue);
      if (!row) throw httpError(404, `#${issue} is not a package of epic #${fleet.config.epic}`);
      if (!row.branch) throw httpError(409, `${row.id} (#${issue}) names no branch`);
      const key = `${fleet.id}\n${row.branch}`;
      const hit = cache.get(key);
      const got = hit && Date.now() - hit.at < TTL_MS ? hit.value : await read(fleet, row);
      if (!hit || hit.value !== got) cache.set(key, { at: Date.now(), value: got });
      const blocker = got.exists ? parseBlocker(got.text) : null;
      const answered = blocker ? answersOf(new Store(fleet.config.stateDir).load(), row, blocker.asks, got.writtenAt) : {};
      return { issue, id: row.id, branch: row.branch, ...got, blocker, answered };
    },
  },
];
module.exports.answersOf = answersOf;
