'use strict';

/*
 * Peers (U3.2): another machine's fleet, shown in this UI and read from GitHub
 * only, under the account that can see it (U-D5). A peer has no config, no
 * local state and no actions.
 *
 *   --peer <owner/repo>#<epic>[@<account>[:<login>,...]]
 *
 * With @<account>, every gh call for the peer runs with GH_TOKEN set to
 * `gh auth token -u <account>` (that call itself runs with no GH_TOKEN or
 * GITHUB_TOKEN, so gh answers from its own store). Without one, gh runs with
 * this process's environment, as the read model's calls do; nothing is set.
 *
 * A read (read()) is, under that token:
 *   - the repo's issues, kept when **Part of** #<epic> (the read model's rule)
 *   - the PRs of the peer's repo and of each package's **Repo:** repo, on the
 *     packages' SCOPE.json branches only
 *   - the comments on each package's PR, for its VERIFIED stamp
 *   - the epic's comments with their authors, through `gh api`, and the newest
 *     fleet-cycle-summary (U3.1) a coordinator posted: its counts, alarms and
 *     launches. The coordinators are the --peer logins, else the account's own
 *     login (`gh api user`). A summary from anyone else is not read; with none,
 *     summary is null. One that does not parse is summary null and
 *     summaryError naming the comment.
 * Cached per peer for 60 s; refresh drops the cache first. A read that fails
 * is a 502 naming what failed, never an empty peer. A token is never put in
 * an error.
 */

const path = require('path');
const { run, runJson } = require('../exec');
const { pullsByHead } = require('../tracker');
const scope = require('../scope');
const { defaultPluginRoot } = require('../config');

const TTL_MS = 60 * 1000;
const PAGE_LIMIT = Number(process.env.FLEET_PAGE_LIMIT || 1000);
const USAGE = '--peer <owner/repo>#<epic>[@<account>[:<login>,...]]';

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// A GitHub login: letters, digits and single hyphens, not at either end.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const SUMMARY = /<!-- fleet-cycle-summary: (.*?) -->/g;

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const validRepo = r => REPO.test(r) && !r.split('/').some(p => p === '.' || p === '..');

// parsePeer(spec) -> { spec, repo, epic, account, coordinators }; throws a
// message naming the flag when spec is not one.
function parsePeer(spec) {
  const bad = why => new Error(`${USAGE}: ${JSON.stringify(spec)} ${why}`);
  const m = /^([^#@]+)#([^@]*)(?:@(.*))?$/s.exec(String(spec));
  if (!m) throw bad('is not <owner/repo>#<epic>');
  const [, repo, epicText, who] = m;
  if (!validRepo(repo)) throw bad(`names no owner/repo: ${JSON.stringify(repo)}`);
  if (!/^[1-9]\d*$/.test(epicText) || !Number.isSafeInteger(Number(epicText))) throw bad(`names no epic issue number: ${JSON.stringify(epicText)}`);
  let account = null, coordinators = null;
  if (who !== undefined) {
    const i = who.indexOf(':');
    account = i < 0 ? who : who.slice(0, i);
    if (!LOGIN.test(account)) throw bad(`names no account: ${JSON.stringify(account)}`);
    if (i >= 0) {
      coordinators = who.slice(i + 1).split(',');
      const wrong = coordinators.find(l => !LOGIN.test(l));
      if (wrong !== undefined) throw bad(`names a coordinator that is not a login: ${JSON.stringify(wrong)}`);
    }
  }
  return { spec: String(spec), repo, epic: Number(epicText), account, coordinators };
}

// The fleet entry a peer is in the server's fleets: no config, so nothing that
// reads one can run on it. file keys the read model's and the action runner's
// maps; it names no file.
function peerFleet(spec) {
  const peer = parsePeer(spec);
  return { file: `peer:${peer.spec}`, peer };
}

const isPeer = fleet => Boolean(fleet && fleet.peer);

// The repo of a package's header line: **Repo:** `owner/repo`, or null.
function repoLine(body) {
  const m = /\*\*Repo:\*\*\s*`([^`]+)`/.exec(String(body || ''));
  return m && validRepo(m[1]) ? m[1] : null;
}

const labelNames = labels => (labels || []).map(l => (typeof l === 'string' ? l : l.name));

// One peer's gh: argv only, never a shell, with the peer's environment.
function ghFor(peer) {
  const bin = process.env.GH_BIN || 'gh';
  const fault = (what, r) => httpError(502, `peer ${peer.repo}#${peer.epic}: ${what} failed: ${r.error || r.stderr.trim() || `gh exited ${r.status}`}`);
  let env = process.env;
  if (peer.account) {
    const bare = { ...process.env };
    delete bare.GH_TOKEN;
    delete bare.GITHUB_TOKEN;
    const t = run(bin, ['auth', 'token', '-u', peer.account], { env: bare });
    const token = t.status === 0 && !t.error ? t.stdout.trim() : '';
    // stdout may hold a token: only stderr and the status are reported.
    if (!token) throw httpError(502, `peer ${peer.repo}#${peer.epic}: gh auth token -u ${peer.account} gave no token: ${t.error || t.stderr.trim() || `gh exited ${t.status}`}`);
    env = { ...bare, GH_TOKEN: token };
  }
  const json = (what, args) => {
    const r = runJson(bin, args, { env });
    if (r.json === null) throw fault(what, r);
    return r.json;
  };
  // The PRs of <repo> on <branches> (tracker.js pullsByHead), under the peer's token.
  const pulls = (repo, branches) => {
    const p = pullsByHead(args => {
      const r = runJson(bin, args, { env });
      return { json: r.json, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
    }, repo, branches);
    if (!p.ok) throw httpError(502, `peer ${peer.repo}#${peer.epic}: PR list for ${repo} failed: ${p.error}`);
    return p.pulls;
  };
  // One {id, body, created_at, login} per line, as --paginate --jq '... | @json' prints.
  const comments = (repo, number) => {
    const r = run(bin, ['api', `repos/${repo}/issues/${number}/comments`, '--paginate', '--jq', '.[] | {id, body, created_at, login: .user.login} | @json'], { env });
    if (r.status !== 0 || r.error) throw fault(`comments on ${repo}#${number}`, r);
    return r.stdout.split('\n').filter(l => l.trim()).map(l => {
      try { return JSON.parse(l); } catch (e) { throw httpError(502, `peer ${peer.repo}#${peer.epic}: a comment on ${repo}#${number} is not JSON: ${e.message}`); }
    });
  };
  const login = () => {
    const r = run(bin, ['api', 'user', '--jq', '.login'], { env });
    const l = r.status === 0 && !r.error ? r.stdout.trim() : '';
    if (!l) throw fault('gh api user', r);
    return l;
  };
  return { json, pulls, comments, login };
}

// The newest fleet-cycle-summary in comments by one of coordinators (logins
// compared without case, as GitHub does): the last block of the newest such
// comment, or null. A block that does not parse throws, never a reason to read
// an older one.
function newestSummary(comments, coordinators) {
  const who = new Set(coordinators.map(l => l.toLowerCase()));
  let best = null;
  comments.forEach((c, i) => {
    if (typeof c.login !== 'string' || !who.has(c.login.toLowerCase())) return;
    const blocks = [...String(c.body || '').matchAll(SUMMARY)];
    if (!blocks.length) return;
    const at = String(c.created_at || '');
    if (!best || at > best.at || (at === best.at && i > best.i)) best = { c, at, i, text: blocks[blocks.length - 1][1] };
  });
  if (!best) return null;
  let s;
  try { s = JSON.parse(best.text); } catch (e) { throw httpError(502, `the fleet-cycle-summary in comment ${best.c.id} by ${best.c.login} is not JSON: ${e.message}`); }
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw httpError(502, `the fleet-cycle-summary in comment ${best.c.id} by ${best.c.login} is not an object`);
  return { ...s, comment: { id: best.c.id, author: best.c.login, at: best.c.created_at } };
}

// The read model's own stamp parser, from the plugin fleet runs with.
function stampModule() {
  const root = defaultPluginRoot();
  if (!root) throw httpError(502, 'the agentic-work-packages plugin is not found, so a peer PR\'s VERIFIED stamp cannot be read');
  return require(path.join(root, 'skills', 'agentic-work-packages', 'assets', 'scripts', 'stamp.js'));
}

// readPeer(fleet) -> { issues, pulls, comments, summary, summaryError,
// coordinators }: a peer's tracker reads, under its account. Synchronous
// (every call is spawnSync), so the server runs it in a worker thread
// (offload.js).
function readPeer(fleet) {
  const { peer } = fleet;
  const gh = ghFor(peer);

  const all = gh.json(`issue list for ${peer.repo}`, ['issue', 'list', '--repo', peer.repo, '--state', 'all', '--limit', String(PAGE_LIMIT), '--json', 'number,title,body,labels,state']);
  if (!Array.isArray(all)) throw httpError(502, `peer ${peer.repo}#${peer.epic}: issue list for ${peer.repo} is not a list`);
  if (all.length >= PAGE_LIMIT) throw httpError(502, `peer ${peer.repo}#${peer.epic}: issue list filled the page limit of ${PAGE_LIMIT}; raise FLEET_PAGE_LIMIT`);
  const issues = all.filter(i => scope.partOf(i.body) === peer.epic).map(i => ({ ...i, labels: labelNames(i.labels) }));

  const repos = [peer.repo, ...issues.map(i => repoLine(i.body)).filter(Boolean)].filter((r, i, a) => a.indexOf(r) === i);
  const heads = scope.packageBranches(issues);
  const pulls = [];
  for (const repo of repos) pulls.push(...gh.pulls(repo, heads).map(x => ({ ...x, repo })));

  // The comments on each package's PR, chosen by the read model's rule.
  // Required here, not at the top: model.js requires this module.
  const { prForBranch } = require('./model');
  const comments = {};
  for (const i of issues) {
    const d = scope.describe(i);
    const pr = prForBranch(pulls, d.scope && d.scope.branch);
    if (!pr || comments[`${pr.repo}#${pr.number}`]) continue;
    comments[`${pr.repo}#${pr.number}`] = gh.comments(pr.repo, pr.number);
  }

  const coordinators = peer.coordinators || [gh.login()];
  // A coordinator's summary that does not parse is reported beside the
  // packages, with summary null: it hides neither them nor its own error.
  const epicComments = gh.comments(peer.repo, peer.epic);
  let summary = null, summaryError = null;
  try { summary = newestSummary(epicComments, coordinators); }
  catch (e) { if (e.status !== 502) throw e; summaryError = e.message; }

  return { issues, pulls, comments, summary, summaryError, coordinators };
}

// createPeerReader({ now, ttlMs }) -> { read(fleet, { refresh }), drop() }.
// read answers a Promise of { at, issues, pulls, comments, summary,
// coordinators }: the first four in the shape model.js reads a local fleet's
// tracker data in. Read in a worker thread; a read running for the peer is
// shared.
function createPeerReader({ now = () => Date.now(), ttlMs = TTL_MS } = {}) {
  const cache = new Map();   // fleet file -> { at, data }
  let cached = null;

  function read(fleet, { refresh = false } = {}) {
    // Required on first use, not at the top or at creation: model.js requires
    // this module, and creates its reader while it is still loading.
    if (!cached) cached = require('./model').makeCached(now, ttlMs);
    const { offload } = require('./offload');
    return cached(cache, fleet.file, refresh, () => offload('peer', { file: fleet.file, peer: fleet.peer }));
  }

  return { read, drop: () => cache.clear() };
}

// The read routes a peer answers; every other /api/fleets/:id/ route reads or
// writes local state, and is a 404 for one.
const PEER_READS = new Set(['GET /api/fleets/:id/packages', 'HEAD /api/fleets/:id/packages']);

// guardRoutes(routes, fleetIds) -> routes: each /api/fleets/:id/ route first
// asks whether :id is a peer. For a peer, a route other than GET or HEAD is a
// 403 and a read route a peer does not answer is a 404, before its handler
// runs: before its body is checked, a tracker read, or a fleet command (U-D5).
function guardRoutes(routes, fleetIds) {
  return routes.map(r => {
    if (!r.path.startsWith('/api/fleets/:id/')) return r;
    const read = r.method === 'GET' || r.method === 'HEAD';
    return {
      ...r,
      handler: ctx => {
        const i = fleetIds(ctx.fleets).indexOf(ctx.params.id);
        const fleet = i < 0 ? null : ctx.fleets[i];
        if (isPeer(fleet)) {
          if (!read) throw httpError(403, `fleet ${ctx.params.id} is a peer, read-only from GitHub (${fleet.peer.spec}); its actions are run on its own machine`);
          if (!PEER_READS.has(`${r.method} ${r.path}`)) throw httpError(404, `fleet ${ctx.params.id} is a peer, read from GitHub: it has no ${r.path.slice('/api/fleets/:id/'.length)} here`);
        }
        return r.handler(ctx);
      },
    };
  });
}

module.exports = { parsePeer, peerFleet, isPeer, createPeerReader, readPeer, newestSummary, stampModule, guardRoutes, repoLine, USAGE, TTL_MS };
