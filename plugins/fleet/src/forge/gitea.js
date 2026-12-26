'use strict';

/*
 * A Gitea forge, through its REST API (/api/v1) with a token. Each method has
 * the signature and the answer shape of the Tracker method of the same name
 * (tracker.js), so a caller cannot tell the forges apart. Gitea's records are
 * mapped to the shapes gh prints:
 *   PR state          open -> OPEN; closed and merged -> MERGED; closed -> CLOSED
 *   PR head and base  head.ref/head.sha -> headRefName/headRefOid; base.ref -> baseRefName
 *   mergeable         true -> MERGEABLE; false -> CONFLICTING
 *   commit status     success -> pass/SUCCESS; pending -> pending/PENDING;
 *                     failure, error -> fail/FAILURE; warning -> fail/FAILURE
 *   label timeline    an event of type "label" with body "1" is a labeled event
 *   last activity     timeline events -> the GraphQL timeline nodes (activityField)
 *
 * Differences from GitHub that the methods absorb:
 *   - Gitea's issue list ignores a label it does not know and returns every
 *     issue, so the label filter is applied again here.
 *   - Gitea has no PR search by head branch alone. listPulls(repo, branches)
 *     asks GET /pulls/{base}/{head} for each branch against each base in
 *     opts.bases (the targets' default and integration branches) and the
 *     repo's default branch. A PR on another base is not seen.
 *   - Removing a label takes its id, read from the repo's labels.
 */

const { request } = require('./http');

const PAGE = 50;
const STATE = pr => (pr.state === 'open' ? 'OPEN' : pr.merged ? 'MERGED' : 'CLOSED');
const CHECK = { success: ['pass', 'SUCCESS'], pending: ['pending', 'PENDING'], failure: ['fail', 'FAILURE'], error: ['fail', 'FAILURE'], warning: ['fail', 'FAILURE'] };

// A timestamp, or null for none and for Go's and Unix's zero times.
function realTime(t) {
  if (!t) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) && ms > 0 ? t : null;
}

function pullShape(p) {
  return {
    number: p.number, title: p.title, body: p.body || '', state: STATE(p),
    headRefName: p.head && p.head.ref, headRefOid: p.head && p.head.sha,
    baseRefName: p.base && p.base.ref, isDraft: Boolean(p.draft), url: p.html_url,
    labels: (p.labels || []).map(l => l.name),
  };
}

class GiteaForge {
  // url: the instance, such as http://127.0.0.1:3000; token: an API token.
  // opts.bases: branches a PR may target, besides each repo's default branch.
  constructor({ url, token, bases = [] }) {
    this.base = String(url).replace(/\/+$/, '') + '/api/v1';
    this.token = token;
    this.bases = bases;
    this.labelIds = new Map();
    this.defaults = new Map();
  }

  call(method, p, body) {
    const r = request({ method, url: this.base + p, token: this.token, body });
    if (r.error) return { ok: false, error: r.error };
    if (r.status < 200 || r.status > 299) {
      const why = (r.json && r.json.message) || r.text.trim().split('\n')[0] || '';
      return { ok: false, status: r.status, error: `${method} ${p}: HTTP ${r.status}${why ? `: ${why}` : ''}` };
    }
    return { ok: true, status: r.status, json: r.json, headers: r.headers };
  }

  // Every page of a list endpoint, up to `limit` rows. truncated when the
  // limit is reached with rows left.
  pages(p, limit) {
    const rows = [];
    for (let page = 1; ; page++) {
      const r = this.call('GET', `${p}${p.includes('?') ? '&' : '?'}limit=${PAGE}&page=${page}`);
      if (!r.ok) return r;
      if (!Array.isArray(r.json)) return { ok: false, error: `GET ${p}: not a list` };
      rows.push(...r.json);
      if (rows.length >= limit) return { ok: true, rows: rows.slice(0, limit), truncated: true };
      if (r.json.length < PAGE) return { ok: true, rows, truncated: false };
    }
  }

  listIssues(repo, { label, limit = 1000 } = {}) {
    const q = `/repos/${repo}/issues?state=all&type=issues${label ? `&labels=${encodeURIComponent(label)}` : ''}`;
    const r = this.pages(q, limit);
    if (!r.ok) return { ok: false, error: r.error, issues: [] };
    if (r.truncated) return { ok: false, error: `issue list filled the page limit of ${limit}; raise FLEET_PAGE_LIMIT`, issues: [], truncated: true };
    const issues = r.rows.map(i => ({ number: i.number, title: i.title, body: i.body || '', state: i.state === 'open' ? 'OPEN' : 'CLOSED', labels: (i.labels || []).map(l => l.name) }));
    return { ok: true, issues: label ? issues.filter(i => i.labels.includes(label)) : issues };
  }

  viewIssue(repo, number) {
    const r = this.call('GET', `/repos/${repo}/issues/${number}`);
    if (!r.ok) return { ok: false, error: r.error };
    const i = r.json;
    return { ok: true, issue: { number: i.number, title: i.title, body: i.body || '', state: i.state === 'open' ? 'OPEN' : 'CLOSED', labels: (i.labels || []).map(l => l.name) } };
  }

  defaultBranch(repo) {
    if (!this.defaults.has(repo)) {
      const r = this.call('GET', `/repos/${repo}`);
      this.defaults.set(repo, r.ok ? { ok: true, branch: r.json.default_branch } : r);
    }
    return this.defaults.get(repo);
  }

  // The PRs whose head is one of <branches>, on any base this forge knows.
  listPulls(repo, branches) {
    const heads = [...new Set((branches || []).filter(b => typeof b === 'string' && b))];
    if (!heads.length) return { ok: true, pulls: [] };
    const d = this.defaultBranch(repo);
    if (!d.ok) return { ok: false, error: d.error, pulls: [] };
    const bases = [...new Set([d.branch, ...this.bases])];
    const pulls = [];
    for (const head of heads) {
      for (const base of bases) {
        if (base === head) continue;
        const r = this.call('GET', `/repos/${repo}/pulls/${encodeURIComponent(base)}/${encodeURIComponent(head)}`);
        if (r.ok) { pulls.push(pullShape(r.json)); continue; }
        if (r.status !== 404) return { ok: false, error: r.error, pulls: [] };
      }
    }
    return { ok: true, pulls };
  }

  listOpenPullsForReview(repo, base) {
    const r = this.pages(`/repos/${repo}/pulls?state=open&base_branch=${encodeURIComponent(base)}`, 1000);
    if (!r.ok) return { ok: false, error: r.error, pulls: [] };
    if (r.truncated) return { ok: false, error: `PR list for ${repo}@${base} filled the page limit of 1000`, pulls: [] };
    const pulls = [];
    for (const p of r.rows) {
      const s = this.call('GET', `/repos/${repo}/commits/${p.head.sha}/status`);
      if (!s.ok) return { ok: false, error: s.error, pulls: [] };
      const c = this.listComments(repo, p.number);
      if (!c.ok) return { ok: false, error: c.error, pulls: [] };
      pulls.push({
        ...pullShape(p),
        statusCheckRollup: (s.json.statuses || []).map(x => ({ name: x.context, state: (CHECK[x.status] || ['fail', 'FAILURE'])[1] })),
        comments: c.comments.map(x => ({ body: x.body })),
      });
    }
    return { ok: true, pulls };
  }

  listComments(repo, number) {
    const r = this.pages(`/repos/${repo}/issues/${number}/comments`, 100000);
    if (!r.ok) return { ok: false, error: r.error, comments: [] };
    return { ok: true, comments: r.rows.map(c => ({ id: c.id, body: c.body, created_at: c.created_at })) };
  }

  labelActors(repo, number) {
    const r = this.pages(`/repos/${repo}/issues/${number}/timeline`, 100000);
    if (!r.ok) return { ok: false, error: `timeline of #${number}: ${r.error}` };
    const actors = {};
    for (const e of r.rows) {
      if (!e || e.type !== 'label' || e.body !== '1' || !e.label || typeof e.label.name !== 'string') continue;
      actors[e.label.name] = e.user && typeof e.user.login === 'string' ? e.user.login : null;
    }
    return { ok: true, actors };
  }

  // One issue's or PR's counted timeline events, as the GraphQL field
  // tracker.js lastActivityMany reads: { number, createdAt, timelineItems:
  // { nodes } }, oldest first, every counted node (GitHub's last:<k> is the
  // caller's slice). Gitea's types: label (body "1" added, else removed),
  // comment, pull_push (a push; its time is the push's), review, merge_pull,
  // close, reopen. Gitea has no draft events (a draft is a WIP title). A
  // review's state is read for the newest review only, the one that can be the
  // newest event. A PR's created_at is read only when it has no counted event:
  // its opening is older than any of them.
  activityField(repo, number, isPr) {
    const r = this.pages(`/repos/${repo}/issues/${number}/timeline`, 100000);
    if (!r.ok) return { ok: false, error: `timeline of #${number}: ${r.error}` };
    const nodes = [];
    let lastReview = null;
    for (const e of r.rows) {
      if (!e) continue;
      const at = e.created_at;
      if (e.type === 'label' && e.label) nodes.push({ __typename: e.body === '1' ? 'LabeledEvent' : 'UnlabeledEvent', createdAt: at, label: { name: e.label.name } });
      else if (e.type === 'comment') nodes.push({ __typename: 'IssueComment', createdAt: at, author: e.user ? { login: e.user.login } : null });
      else if (!isPr) continue;
      else if (e.type === 'pull_push') nodes.push({ __typename: 'PullRequestCommit', commit: { committedDate: at } });
      else if (e.type === 'review') { lastReview = { __typename: 'PullRequestReview', createdAt: at, state: null, reviewId: e.review_id }; nodes.push(lastReview); }
      else if (e.type === 'merge_pull') nodes.push({ __typename: 'MergedEvent', createdAt: at });
      else if (e.type === 'close') nodes.push({ __typename: 'ClosedEvent', createdAt: at });
      else if (e.type === 'reopen') nodes.push({ __typename: 'ReopenedEvent', createdAt: at });
    }
    if (lastReview) {
      const v = this.call('GET', `/repos/${repo}/pulls/${number}/reviews/${lastReview.reviewId}`);
      if (!v.ok) return { ok: false, error: `review ${lastReview.reviewId} of #${number}: ${v.error}` };
      const s = String((v.json && v.json.state) || '');
      lastReview.state = { REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' }[s] || s;
    }
    for (const n of nodes) delete n.reviewId;
    let createdAt = null;
    if (isPr && !nodes.length) {
      const p = this.call('GET', `/repos/${repo}/pulls/${number}`);
      if (!p.ok) return { ok: false, error: p.error };
      createdAt = p.json.created_at || null;
    }
    return { ok: true, field: { number: Number(number), ...(isPr ? { createdAt } : {}), timelineItems: { nodes } } };
  }

  // tracker.js lastActivityMany: each issue's and PR's timeline.
  lastActivityMany(repo, { issues = [], pulls = [] } = {}) {
    const { activityOf } = require('../tracker');
    const out = { issues: {}, pulls: {} };
    const fail = error => ({ ok: false, error: `activity of ${repo}: ${error}`, issues: {}, pulls: {} });
    for (const [list, isPr] of [[issues, false], [pulls, true]]) {
      for (const n of new Set(list)) {
        const f = this.activityField(repo, n, isPr);
        if (!f.ok) return fail(f.error);
        try { (isPr ? out.pulls : out.issues)[n] = activityOf(f.field, isPr ? Number(n) : null); } catch (e) { return fail(`#${n}: ${e.message}`); }
      }
    }
    return { ok: true, ...out };
  }

  login() {
    const r = this.call('GET', '/user');
    return r.ok && r.json && r.json.login ? { ok: true, login: r.json.login } : { ok: false, error: r.error || 'no login' };
  }

  addLabel(repo, number, label) {
    const r = this.call('POST', `/repos/${repo}/issues/${number}/labels`, { labels: [label] });
    if (!r.ok) return { ok: false, error: r.error };
    if (!(r.json || []).some(l => l.name === label)) return { ok: false, error: `label ${label} does not exist in ${repo}` };
    return { ok: true };
  }

  labelId(repo, label) {
    const key = `${repo}\n${label}`;
    if (!this.labelIds.has(key)) {
      const r = this.pages(`/repos/${repo}/labels`, 100000);
      if (!r.ok) return r;
      for (const l of r.rows) this.labelIds.set(`${repo}\n${l.name}`, l.id);
    }
    return this.labelIds.has(key) ? { ok: true, id: this.labelIds.get(key) } : { ok: false, error: `label ${label} does not exist in ${repo}` };
  }

  removeLabel(repo, number, label) {
    const id = this.labelId(repo, label);
    if (!id.ok) return { ok: false, error: id.error };
    const r = this.call('DELETE', `/repos/${repo}/issues/${number}/labels/${id.id}`);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  // A PR is an issue in Gitea: its labels and comments are the issue's.
  addPrLabel(repo, number, label) { return this.addLabel(repo, number, label); }
  removePrLabel(repo, number, label) { return this.removeLabel(repo, number, label); }

  comment(repo, number, body) {
    const r = this.call('POST', `/repos/${repo}/issues/${number}/comments`, { body });
    return r.ok ? { ok: true, url: r.json.html_url } : { ok: false, error: r.error };
  }
  prComment(repo, number, body) { return this.comment(repo, number, body); }

  closeIssue(repo, number) {
    const r = this.call('PATCH', `/repos/${repo}/issues/${number}`, { state: 'closed' });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  reopenIssue(repo, number) {
    const r = this.call('PATCH', `/repos/${repo}/issues/${number}`, { state: 'open' });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  // The epic stage's body write (tracker.js editIssueBody).
  editIssueBody(repo, number, body) {
    const r = this.call('PATCH', `/repos/${repo}/issues/${number}`, { body });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  editPrTitle(repo, number, title) {
    const r = this.call('PATCH', `/repos/${repo}/pulls/${number}`, { title });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  viewPull(repo, number) {
    const r = this.call('GET', `/repos/${repo}/pulls/${number}`);
    if (!r.ok) return { ok: false, error: r.error };
    const p = r.json;
    return { ok: true, pull: {
      number: p.number, state: STATE(p), baseRefName: p.base && p.base.ref, headRefOid: p.head && p.head.sha,
      mergeable: p.mergeable === true ? 'MERGEABLE' : p.mergeable === false ? 'CONFLICTING' : 'UNKNOWN',
      mergeCommit: p.merge_commit_sha ? { oid: p.merge_commit_sha } : null,
    } };
  }

  // The commit statuses on the PR's head, as gh pr checks reports checks.
  prChecks(repo, number) {
    const v = this.viewPull(repo, number);
    if (!v.ok) return { ok: false, error: v.error };
    const s = this.call('GET', `/repos/${repo}/commits/${v.pull.headRefOid}/status`);
    if (!s.ok) return { ok: false, error: s.error };
    const statuses = s.json.statuses || [];
    if (!statuses.length) return { ok: false, error: 'no checks reported' };
    return { ok: true, checks: statuses.map(x => { const [bucket, state] = CHECK[x.status] || ['fail', 'FAILURE']; return { name: x.context, state, bucket }; }) };
  }

  // A merge commit, only while the head is still <headSha>.
  mergePr(repo, number, headSha) {
    const r = this.call('POST', `/repos/${repo}/pulls/${number}/merge`, { Do: 'merge', head_commit_id: headSha });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  ciStatus(repo, branch) {
    const key = `${repo}#${branch}`;
    this.ciCache = this.ciCache || new Map();
    if (!this.ciCache.has(key)) this.ciCache.set(key, this.queryCi(repo, branch));
    return this.ciCache.get(key);
  }

  queryCi(repo, branch) {
    const w = this.call('GET', `/repos/${repo}/actions/workflows`);
    if (!w.ok || !w.json || !Array.isArray(w.json.workflows)) return { ok: false, error: `workflows query for ${repo}: ${w.error || 'no workflows list'}` };
    const enabled = w.json.workflows.filter(x => x.state === 'active').length;
    const r = this.call('GET', `/repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&limit=1`);
    if (!r.ok || !r.json || !Array.isArray(r.json.workflow_runs)) return { ok: false, error: `runs query for ${repo}@${branch}: ${r.error || 'no runs list'}` };
    const last = r.json.workflow_runs[0];
    if (!last) return { ok: true, enabledWorkflows: enabled, lastRunAt: null };
    // Gitea gives a run no created_at, and a queued run a zero started_at
    // (1970-01-01). Such a run is dated by its head commit, the push that queued it.
    let at = realTime(last.created_at) || realTime(last.started_at);
    if (!at && last.head_sha) {
      const c = this.call('GET', `/repos/${repo}/git/commits/${last.head_sha}?stat=false&verification=false&files=false`);
      if (!c.ok) return { ok: false, error: `commit query for ${repo}@${last.head_sha}: ${c.error}` };
      at = realTime(c.json && (c.json.created || (c.json.commit && c.json.commit.committer && c.json.commit.committer.date)));
    }
    return { ok: true, enabledWorkflows: enabled, lastRunAt: at };
  }
}

module.exports = { GiteaForge, pullShape };
