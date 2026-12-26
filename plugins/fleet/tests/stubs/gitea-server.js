#!/usr/bin/env node
'use strict';
// A Gitea API stub for the fixture tests: the /api/v1 endpoints forge/gitea.js
// and bin/gh-gitea.js call, over state in $GITEA_STUB_DIR/state.json:
//   { token, login, repos: { "<o/r>": { default_branch, labels: [{id,name}],
//     issues: [{number,title,body,state,labels:[names],pull?}], pulls: [{number,
//     title,body,state,merged,head:{ref,sha},base:{ref},mergeable,draft,merge_commit_sha}],
//     comments: {"<n>": [{id,body,created_at}]}, timeline: {"<n>": [...]},
//     statuses: {"<sha>": [{context,status}]}, branches: [names],
//     files: {"<ref>:<path>": text}, workflows: [{state}],
//     runs: [{status,started_at,head_sha}], commits: {"<sha>": date},
//     reviews: {"<id>": {state}} } } }
// A pull's created_at, when given, is answered as is. A label added or removed
// appends a timeline event dated now.
// PATCH /issues/<n> with { body } replaces the issue's body.
// Writes go back to state.json. Every request is logged to requests.log as
// "<METHOD> <path>". Like Gitea, an unknown label in ?labels= filters nothing.
// Prints "listening <port>" once bound to 127.0.0.1.
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIR = process.env.GITEA_STUB_DIR;
const file = path.join(DIR, 'state.json');
const load = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = s => fs.writeFileSync(file, JSON.stringify(s, null, 2));

function page(list, q) {
  const limit = Number(q.get('limit') || 30), p = Number(q.get('page') || 1);
  return list.slice((p - 1) * limit, p * limit);
}
const prOut = (repo, p) => ({ ...p, html_url: `http://stub/${repo}/pulls/${p.number}`, labels: [] });
const issueOut = (s, i) => ({ number: i.number, title: i.title, body: i.body, state: i.state, labels: (i.labels || []).map(n => ({ name: n, id: (s.labels.find(l => l.name === n) || {}).id })) });

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => { raw += d; }).on('end', () => {
    const u = new URL(req.url, 'http://x');
    fs.appendFileSync(path.join(DIR, 'requests.log'), `${req.method} ${u.pathname}${u.search}\n`);
    const st = load();
    const send = (code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)); };
    if (req.headers.authorization !== `token ${st.token}`) return send(401, { message: 'token is required' });
    const body = raw ? JSON.parse(raw) : {};
    const p = u.pathname.replace(/^\/api\/v1/, '');
    const q = u.searchParams;
    let m;
    if (p === '/user') return send(200, { login: st.login });
    if (!(m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(p))) return send(404, { message: 'not found' });
    const repo = m[1], rest = m[2] || '';
    const s = st.repos[repo];
    if (!s) return send(404, { message: 'repo not found' });
    const issue = n => s.issues.find(i => i.number === Number(n));
    const pull = n => s.pulls.find(x => x.number === Number(n));
    if (rest === '') return send(200, { default_branch: s.default_branch });
    if (rest === '/issues' && req.method === 'GET') {
      const known = (q.get('labels') || '').split(',').filter(n => s.labels.some(l => l.name === n));
      const state = q.get('state') || 'open';
      const list = s.issues.filter(i => !i.pull && (state === 'all' || i.state === state) && known.every(n => (i.labels || []).includes(n)));
      return send(200, page(list, q).map(i => issueOut(s, i)), { 'X-Total-Count': String(list.length) });
    }
    if ((m = /^\/issues\/(\d+)$/.exec(rest))) {
      const i = issue(m[1]);
      if (!i) return send(404, { message: 'issue not found' });
      // PATCH with { body }: the body edit (forge/gitea.js editIssueBody); Gitea answers 201.
      if (req.method === 'PATCH' && typeof body.body === 'string') { i.body = body.body; save(st); return send(201, issueOut(s, i)); }
      return send(200, issueOut(s, i));
    }
    if ((m = /^\/issues\/(\d+)\/labels$/.exec(rest)) && req.method === 'POST') {
      const i = issue(m[1]);
      for (const n of body.labels) {
        if (!s.labels.some(l => l.name === n)) continue;    // Gitea skips a name it does not know
        if (!i.labels.includes(n)) { i.labels.push(n); (s.timeline[m[1]] = s.timeline[m[1]] || []).push({ type: 'label', body: '1', label: { name: n }, user: { login: st.login }, created_at: new Date().toISOString() }); }
      }
      save(st); return send(200, issueOut(s, i).labels);
    }
    if ((m = /^\/issues\/(\d+)\/labels\/(\d+)$/.exec(rest)) && req.method === 'DELETE') {
      const i = issue(m[1]); const l = s.labels.find(x => x.id === Number(m[2]));
      if (!l) return send(404, { message: 'label not found' });
      i.labels = i.labels.filter(n => n !== l.name);
      (s.timeline[m[1]] = s.timeline[m[1]] || []).push({ type: 'label', body: '', label: { name: l.name }, user: { login: st.login }, created_at: new Date().toISOString() });
      save(st); return send(204);
    }
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(rest))) {
      const all = s.comments[m[1]] = s.comments[m[1]] || [];
      if (req.method === 'POST') { const c = { id: Date.now(), body: body.body, created_at: new Date().toISOString(), html_url: `http://stub/${repo}/issues/${m[1]}#c` }; all.push(c); save(st); return send(201, c); }
      return send(200, page(all, q));
    }
    if ((m = /^\/issues\/(\d+)\/timeline$/.exec(rest))) return send(200, page(s.timeline[m[1]] || [], q));
    if (rest === '/labels') {
      if (req.method === 'POST') { const l = { id: s.labels.length + 1, name: body.name }; s.labels.push(l); save(st); return send(201, l); }
      return send(200, page(s.labels, q));
    }
    if (rest === '/branches') return send(200, page(s.branches.map(name => ({ name })), q));
    if (rest === '/pulls' && req.method === 'GET') {
      const state = q.get('state') || 'open', base = q.get('base_branch');
      return send(200, page(s.pulls.filter(x => (state === 'all' || x.state === state) && (!base || x.base.ref === base)), q).map(x => prOut(repo, x)));
    }
    if (rest === '/pulls' && req.method === 'POST') {
      const n = Math.max(0, ...s.issues.map(i => i.number), ...s.pulls.map(x => x.number)) + 1;
      const x = { number: n, title: body.title, body: body.body, state: 'open', merged: false, head: { ref: body.head, sha: 'e'.repeat(40) }, base: { ref: body.base }, mergeable: true };
      s.pulls.push(x); s.issues.push({ number: n, title: body.title, body: body.body, state: 'open', labels: [], pull: true }); save(st);
      return send(201, prOut(repo, x));
    }
    if ((m = /^\/pulls\/([^/]+)\/(.+)$/.exec(rest)) && !/^\d+$/.test(m[1])) {
      const x = s.pulls.filter(y => y.base.ref === decodeURIComponent(m[1]) && y.head.ref === decodeURIComponent(m[2])).pop();
      return x ? send(200, prOut(repo, x)) : send(404, { message: 'pull request does not exist' });
    }
    if ((m = /^\/pulls\/(\d+)$/.exec(rest))) {
      const x = pull(m[1]);
      if (!x) return send(404, { message: 'not found' });
      if (req.method === 'PATCH') { Object.assign(x, body.title ? { title: body.title } : {}); save(st); }
      return send(200, prOut(repo, x));
    }
    if ((m = /^\/pulls\/(\d+)\/reviews\/(\d+)$/.exec(rest))) {
      const r = (s.reviews || {})[m[2]];
      return r ? send(200, { id: Number(m[2]), ...r }) : send(404, { message: 'review not found' });
    }
    if ((m = /^\/pulls\/(\d+)\/merge$/.exec(rest)) && req.method === 'POST') {
      const x = pull(m[1]);
      if (body.head_commit_id && body.head_commit_id !== x.head.sha) return send(409, { message: 'head out of date' });
      x.state = 'closed'; x.merged = true; x.merge_commit_sha = 'c'.repeat(40); save(st);
      return send(200);
    }
    if ((m = /^\/commits\/([0-9a-f]+)\/status$/.exec(rest))) return send(200, { statuses: s.statuses[m[1]] || [] });
    if ((m = /^\/(raw|contents)\/(.+)$/.exec(rest))) {
      const text = s.files[`${q.get('ref') || s.default_branch}:${m[2]}`];
      if (text === undefined) return send(404, { message: 'not found' });
      return m[1] === 'raw' ? (res.writeHead(200, { 'Content-Type': 'text/plain' }), res.end(text)) : send(200, { path: m[2] });
    }
    if (rest === '/actions/workflows') return send(200, { workflows: s.workflows || [] });
    if (rest === '/actions/runs') return send(200, { workflow_runs: s.runs || [] });
    if ((m = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest))) {
      const date = (s.commits || {})[m[1]];
      return date ? send(200, { sha: m[1], created: date, commit: { committer: { date } } }) : send(404, { message: 'not found' });
    }
    return send(404, { message: `stub: ${req.method} ${p} not handled` });
  });
});
server.listen(0, '127.0.0.1', () => process.stdout.write(`listening ${server.address().port}\n`));
