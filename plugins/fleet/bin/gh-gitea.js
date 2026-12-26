#!/usr/bin/env node
'use strict';

/*
 * gh-gitea: answers the gh commands fleet, its scripts and its workers run,
 * for repos on Gitea, through forge/gitea.js. A repo not on Gitea, and any
 * command not listed here, goes to the real gh unchanged.
 *
 *   FLEET_FORGES       JSON { "<owner/repo>": { "type": "gitea", "url": ..., "bases": [...] } }
 *   FLEET_GITEA_TOKEN  the Gitea API token
 *   FLEET_REAL_GH      the gh to hand everything else to (default: the first
 *                      gh on PATH outside bin/gitea-shim)
 *
 * Answered for a Gitea repo:
 *   issue list   --repo R [--state S] [--limit N] [--label L] [--json F]
 *   issue view   N --repo R [--json F] [--comments]
 *   issue edit   N --repo R [--add-label L]... [--remove-label L]...
 *   issue comment N --repo R (--body B | --body-file F|-)
 *   pr list      --repo R [--state S] [--limit N] [--base B] [--head H] [--json F]
 *   pr view      N|BRANCH --repo R [--json F]
 *   pr create    --repo R --title T (--body B | --body-file F|-) [--base B] [--head H]
 *   pr comment   N --repo R (--body B | --body-file F|-)
 *   pr edit      N --repo R [--title T] [--add-label L]... [--remove-label L]...
 *   pr checks    N --repo R [--json F]
 *   pr merge     N --repo R --merge [--match-head-commit SHA]
 *   label list   --repo R [--json name] [--jq '[.[].name]']
 *   label create NAME --repo R [--color C] [--description D]
 *   label edit   NAME --repo R [--color C] [--description D]
 *   api graphql  the PRs-by-head query of tracker.js pullsByHead, and the
 *                last-activity query of tracker.js lastActivityMany
 *   api repos/R[/...] for the paths and --jq filters the scripts use:
 *                branches, contents (BLOCKER.md presence, a raw manifest),
 *                issues/N/comments, the repo's default_branch
 *   api user [--jq .login]
 * --json prints the named fields of gh's JSON shape. An unknown flag on an
 * answered command, or a --jq this does not emulate, is an error, never a
 * guess.
 */

const fs = require('fs');
const { spawnSync } = require('child_process');
const { GiteaForge, pullShape } = require('../src/forge/gitea');
const { request } = require('../src/forge/http');

const argv = process.argv.slice(2);
let forges = {};
try { forges = JSON.parse(process.env.FLEET_FORGES || '{}'); } catch { die('FLEET_FORGES is not JSON', 2); }

function die(msg, code = 1) { process.stderr.write(`gh-gitea: ${msg}\n`); process.exit(code); }
// The real gh: FLEET_REAL_GH, else the first gh on PATH that is not this
// shim, so a missing variable can never make the shim call itself.
function realGh() {
  if (process.env.FLEET_REAL_GH) return process.env.FLEET_REAL_GH;
  const path = require('path');
  const self = path.resolve(__dirname, 'gitea-shim');
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    if (!d || path.resolve(d) === self) continue;
    const f = path.join(d, 'gh');
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
  }
  return die('no gh on PATH besides this shim, and FLEET_REAL_GH is not set', 69);
}
function real() {
  const r = spawnSync(realGh(), argv, { stdio: 'inherit' });
  process.exit(r.status === null ? 70 : r.status);
}
const out = v => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v) + '\n');

// Flags: --x v, --x=v, and repeated flags; positional arguments in `pos`.
function parse(args, boolFlags = []) {
  const flags = {}, pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-') || a === '-') { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const name = (eq > 0 ? a.slice(0, eq) : a).replace(/^-+/, '');
    const value = boolFlags.includes(name) ? true : eq > 0 ? a.slice(eq + 1) : args[++i];
    (flags[name] = flags[name] || []).push(value);
  }
  const one = n => (flags[n] ? flags[n][flags[n].length - 1] : undefined);
  return { flags, pos, one, all: n => flags[n] || [] };
}

function repoOf(args) {
  const i = args.findIndex(a => a === '--repo' || a === '-R');
  if (i >= 0) return args[i + 1];
  const inline = args.find(a => a.startsWith('--repo='));
  if (inline) return inline.slice(7);
  if (args[0] === 'api') {
    if (args[1] === 'graphql') {
      const v = k => { const f = args.find((x, j) => args[j - 1] === '-f' && x.startsWith(`${k}=`)); return f ? f.slice(k.length + 1) : null; };
      return v('owner') && v('name') ? `${v('owner')}/${v('name')}` : null;
    }
    const m = /^\/?repos\/([^/]+)\/([^/?]+)/.exec(args[1] || '');
    if (m) return `${m[1]}/${m[2]}`;
  }
  return null;
}

const repo = repoOf(argv);
const forge = repo && forges[repo];
if (!forge || forge.type !== 'gitea') real();
const token = process.env.FLEET_GITEA_TOKEN;
if (!token) die(`${repo} is on Gitea (${forge.url}), and FLEET_GITEA_TOKEN is not set`);
const g = new GiteaForge({ url: forge.url, token, bases: forge.bases || [] });

const pick = (obj, fields) => (fields ? Object.fromEntries(fields.split(',').map(f => [f, obj[f]])) : obj);
const ok = r => { if (!r.ok) die(r.error); return r; };
const body = p => {
  const b = p.one('body') !== undefined ? p.one('body') : p.one('b');
  if (b !== undefined) return b;
  const f = p.one('body-file') !== undefined ? p.one('body-file') : p.one('F');
  if (f === undefined) return undefined;
  return fs.readFileSync(f === '-' ? 0 : f, 'utf8');
};
const known = (p, names) => { const bad = Object.keys(p.flags).filter(f => !names.includes(f)); if (bad.length) die(`${argv[0]} ${argv[1]}: --${bad[0]} is not emulated`); };
const issueJson = i => ({ ...i, labels: i.labels.map(name => ({ name })) });

function pullByRef(ref) {
  if (/^\d+$/.test(ref)) {
    const r = g.call('GET', `/repos/${repo}/pulls/${ref}`);
    return r.ok ? pullShape(r.json) : die(r.error);
  }
  const p = ok(g.listPulls(repo, [ref])).pulls;
  const open = p.find(x => x.state === 'OPEN');
  return open || p[0] || die(`no pull requests found for branch "${ref}"`);
}

const [a, b] = argv;
const rest = argv.slice(2);

if (a === 'issue' && b === 'list') {
  const p = parse(rest); known(p, ['repo', 'R', 'state', 's', 'limit', 'L', 'label', 'l', 'json']);
  const state = String(p.one('state') || p.one('s') || 'open').toUpperCase();
  const label = p.one('label') || p.one('l');
  const limit = Number(p.one('limit') || p.one('L') || 30);
  const r = ok(g.listIssues(repo, { label, limit: Math.max(limit, 1) + 1 }));
  const rows = r.issues.filter(i => state === 'ALL' || i.state === state).slice(0, limit);
  out(rows.map(i => pick(issueJson(i), p.one('json'))));
} else if (a === 'issue' && b === 'view') {
  const p = parse(rest, ['comments']); known(p, ['repo', 'R', 'json', 'comments']);
  const i = ok(g.viewIssue(repo, p.pos[0])).issue;
  if (p.one('json')) out(pick(issueJson(i), p.one('json')));
  else {
    out(`title:\t${i.title}\nstate:\t${i.state}\nlabels:\t${i.labels.join(', ')}\nnumber:\t${i.number}\n--\n${i.body}\n`);
    if (p.one('comments')) for (const c of ok(g.listComments(repo, i.number)).comments) out(`--\n${c.created_at}\n${c.body}\n`);
  }
} else if ((a === 'issue' || a === 'pr') && b === 'edit') {
  const p = parse(rest); known(p, ['repo', 'R', 'add-label', 'remove-label', 'title', 't']);
  const n = p.pos[0];
  const title = p.one('title') || p.one('t');
  if (title !== undefined) ok(a === 'pr' ? g.editPrTitle(repo, n, title) : g.call('PATCH', `/repos/${repo}/issues/${n}`, { title }));
  // Adds first: gh's edit is one request, so a label that cannot be added
  // must not leave the issue with the old one already removed.
  for (const l of p.all('add-label').flatMap(x => x.split(','))) ok(g.addLabel(repo, n, l));
  for (const l of p.all('remove-label').flatMap(x => x.split(','))) ok(g.removeLabel(repo, n, l));
  out(`${forge.url}/${repo}/${a === 'pr' ? 'pulls' : 'issues'}/${n}\n`);
} else if ((a === 'issue' || a === 'pr') && b === 'comment') {
  const p = parse(rest); known(p, ['repo', 'R', 'body', 'b', 'body-file', 'F']);
  const text = body(p);
  if (text === undefined) die(`${a} comment needs --body or --body-file`);
  const n = a === 'pr' ? pullByRef(p.pos[0]).number : p.pos[0];
  out(`${ok(g.comment(repo, n, text)).url}\n`);
} else if (a === 'pr' && b === 'list') {
  const p = parse(rest); known(p, ['repo', 'R', 'state', 's', 'limit', 'L', 'base', 'B', 'head', 'H', 'json']);
  const state = String(p.one('state') || p.one('s') || 'open').toLowerCase();
  const limit = Number(p.one('limit') || p.one('L') || 30);
  const base = p.one('base') || p.one('B');
  const head = p.one('head') || p.one('H');
  let rows;
  if (head) rows = ok(g.listPulls(repo, [head])).pulls;
  else {
    const q = `/repos/${repo}/pulls?state=${state === 'merged' ? 'closed' : state}${base ? `&base_branch=${encodeURIComponent(base)}` : ''}`;
    rows = ok(g.pages(q, limit)).rows.map(pullShape);
  }
  // As gh: closed is every PR that is not open, merged ones included.
  const keep = x => state === 'all' || (state === 'open' ? x.state === 'OPEN' : state === 'merged' ? x.state === 'MERGED' : x.state !== 'OPEN');
  rows = rows.filter(keep).filter(x => !base || x.baseRefName === base).slice(0, limit);
  out(rows.map(x => pick(x, p.one('json'))));
} else if (a === 'pr' && b === 'view') {
  const p = parse(rest); known(p, ['repo', 'R', 'json']);
  const pr = pullByRef(p.pos[0]);
  if (p.one('json')) {
    const v = ok(g.viewPull(repo, pr.number)).pull;
    out(pick({ ...pr, ...v }, p.one('json')));
  } else out(`title:\t${pr.title}\nstate:\t${pr.state}\nnumber:\t${pr.number}\nurl:\t${pr.url}\nbase:\t${pr.baseRefName}\nhead:\t${pr.headRefName}\n--\n${pr.body}\n`);
} else if (a === 'pr' && b === 'create') {
  const p = parse(rest); known(p, ['repo', 'R', 'title', 't', 'body', 'b', 'body-file', 'F', 'base', 'B', 'head', 'H']);
  const title = p.one('title') || p.one('t');
  const text = body(p);
  if (!title || text === undefined) die('pr create needs --title and --body or --body-file');
  let head = p.one('head') || p.one('H');
  if (!head) {
    const r = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
    head = r.status === 0 ? r.stdout.trim() : die('pr create: no --head, and the current branch cannot be read');
  }
  let base = p.one('base') || p.one('B');
  if (!base) base = ok(g.defaultBranch(repo)).branch;
  const r = ok(g.call('POST', `/repos/${repo}/pulls`, { title, body: text, head, base }));
  out(`${r.json.html_url}\n`);
} else if (a === 'pr' && b === 'checks') {
  const p = parse(rest); known(p, ['repo', 'R', 'json']);
  const r = g.prChecks(repo, pullByRef(p.pos[0]).number);
  if (!r.ok) die(r.error);
  if (p.one('json')) out(r.checks.map(c => pick(c, p.one('json'))));
  else out(r.checks.map(c => `${c.name}\t${c.bucket}\n`).join(''));
  process.exit(r.checks.some(c => c.bucket === 'fail') ? 1 : r.checks.some(c => c.bucket === 'pending') ? 8 : 0);
} else if (a === 'pr' && b === 'merge') {
  const p = parse(rest, ['merge']); known(p, ['repo', 'R', 'merge', 'match-head-commit']);
  if (!p.one('merge')) die('pr merge: only --merge is emulated');
  const n = pullByRef(p.pos[0]).number;
  const head = p.one('match-head-commit') || ok(g.viewPull(repo, n)).pull.headRefOid;
  ok(g.mergePr(repo, n, head));
} else if (a === 'label' && b === 'list') {
  const p = parse(rest); known(p, ['repo', 'R', 'limit', 'L', 'json', 'jq', 'q']);
  const names = ok(g.pages(`/repos/${repo}/labels`, 100000)).rows.map(l => l.name);
  if (p.one('jq') === '[.[].name]') out(names);
  else if (p.one('jq')) die(`label list: --jq ${p.one('jq')} is not emulated`);
  else if (p.one('json')) out(names.map(name => ({ name })));
  else out(names.map(n => `${n}\n`).join(''));
} else if (a === 'label' && (b === 'create' || b === 'edit')) {
  const p = parse(rest); known(p, ['repo', 'R', 'color', 'c', 'description', 'd']);
  const name = p.pos[0];
  const color = `#${String(p.one('color') || p.one('c') || 'ededed').replace(/^#/, '')}`;
  const description = p.one('description') || p.one('d') || '';
  const existing = g.labelId(repo, name);
  if (b === 'create') {
    if (existing.ok) die(`label with name "${name}" already exists; use \`--force\` to update its color and description`);
    ok(g.call('POST', `/repos/${repo}/labels`, { name, color, description }));
  } else {
    if (!existing.ok) die(existing.error);
    ok(g.call('PATCH', `/repos/${repo}/labels/${existing.id}`, { color, description }));
  }
} else if (a === 'api' && b === 'graphql') {
  // tracker.js pullsByHead: h<i> variables, alias p<i> per head.
  const vars = {};
  argv.forEach((x, i) => { if (argv[i - 1] === '-f' || argv[i - 1] === '-F') { const k = x.indexOf('='); vars[x.slice(0, k)] = x.slice(k + 1); } });
  // tracker.js lastActivityMany: n<i> variables, alias a<i> per number, an
  // issueOrPullRequest field with an `...on Issue` or `...on PullRequest`
  // fragment; its timelineItems(last:<k>,itemTypes:[...]) from the timeline.
  if (/timelineItems\(/.test(vars.query || '')) {
    const snake = t => t.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
    const field = /a(\d+):issueOrPullRequest\(number:\$n(\d+)\)\{\.\.\.on (Issue|PullRequest)\{[^{}]*?timelineItems\(last:(\d+),itemTypes:\[([A-Z_,]+)\]\)/g;
    const repository = {};
    let count = 0;
    for (const m of vars.query.matchAll(field)) {
      const n = vars[`n${m[2]}`];
      if (!/^\d+$/.test(String(n))) die(`api graphql: no number for $n${m[2]}`);
      const f = ok(g.activityField(repo, n, m[3] === 'PullRequest')).field;
      const types = m[5].split(',');
      repository[`a${m[1]}`] = { ...f, timelineItems: { nodes: f.timelineItems.nodes.filter(x => types.includes(snake(x.__typename))).slice(-Number(m[4])) } };
      count += 1;
    }
    if (!count) die('api graphql: an activity query with no field this emulates');
    out({ data: { repository } });
    process.exit(0);
  }
  if (!/pullRequests\(headRefName:/.test(vars.query || '')) die('api graphql: only the PRs-by-head and last-activity queries are emulated');
  const repository = {};
  for (const k of Object.keys(vars).filter(x => /^h\d+$/.test(x))) {
    repository[`p${k.slice(1)}`] = { pageInfo: { hasNextPage: false }, nodes: ok(g.listPulls(repo, [vars[k]])).pulls };
  }
  out({ data: { repository } });
} else if (a === 'api') {
  const p = parse(argv.slice(1), ['paginate', 'silent']);
  const ep = p.pos[0].replace(/^\//, '');
  const jq = p.one('jq');
  const accept = (p.all('H').find(h => /^accept:/i.test(h)) || '').toLowerCase();
  let m;
  if ((m = /^repos\/[^/]+\/[^/]+\/branches(\?.*)?$/.exec(ep))) {
    if (jq !== '.[].name') die(`api ${ep}: --jq ${jq} is not emulated`);
    out(ok(g.pages(`/repos/${repo}/branches`, 100000)).rows.map(x => `${x.name}\n`).join(''));
  } else if ((m = /^repos\/[^/]+\/[^/]+\/contents\/([^?]+)(?:\?ref=(.+))?$/.exec(ep))) {
    const ref = m[2] ? `?ref=${m[2]}` : '';
    if (accept.includes('raw')) {
      const raw = request({ url: `${g.base}/repos/${repo}/raw/${m[1]}${ref}`, token });
      if (raw.error) die(raw.error);
      if (raw.status === 404) die('Not Found (HTTP 404)');
      if (raw.status < 200 || raw.status > 299) die(`HTTP ${raw.status}`);
      out(raw.text);
    } else {
      const r = g.call('GET', `/repos/${repo}/contents/${m[1]}${ref}`);
      if (!r.ok) die(r.status === 404 ? 'Not Found (HTTP 404)' : r.error);
      if (!p.one('silent')) out(r.json);
    }
  } else if ((m = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(ep))) {
    const list = ok(g.listComments(repo, m[1])).comments;
    if (jq === '.[].body | @json') out(list.map(c => JSON.stringify(c.body) + '\n').join(''));
    else if (jq === '.[] | {id, body, created_at} | @json') out(list.map(c => JSON.stringify({ id: c.id, body: c.body, created_at: c.created_at }) + '\n').join(''));
    else die(`api ${ep}: --jq ${jq} is not emulated`);
  } else if (/^repos\/[^/]+\/[^/]+$/.test(ep)) {
    const d = ok(g.call('GET', `/repos/${repo}`)).json;
    if (jq === '.default_branch') out(`${d.default_branch}\n`);
    else if (!jq) out(d);
    else die(`api ${ep}: --jq ${jq} is not emulated`);
  } else die(`api ${ep} is not emulated`);
} else {
  die(`${argv.slice(0, 2).join(' ')} is not emulated for ${repo}, which is on Gitea`);
}
