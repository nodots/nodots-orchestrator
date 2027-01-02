'use strict';

/*
 * The tracker is the bus. This is the only module that talks to the forge, so
 * what the runtime reads and writes there is listable in one place. A repo on
 * GitHub goes through gh; a repo the config puts on Gitea goes through
 * forge/gitea.js, the same reads and writes over its REST API:
 *   reads:  issue list (with bodies, filtered to the program label when the
 *           config names one), issue view, the PRs on given head branches (one
 *           GraphQL query per HEADS_PER_QUERY branches, each PR with its head
 *           commit's check rollup; a Gitea PR has none), the open PRs against
 *           one base with their checks, comments and labels (the ready stage),
 *           PR view, PR checks, issue comments, an issue's timeline (who
 *           applied each label), the last activity on issues and PRs (one
 *           GraphQL query per ACTIVITY_PER_QUERY numbers), the login gh runs as
 *           (with each author's login), the comments of several issues or PRs
 *           in one GraphQL query per batch,
 *   writes: add/remove one label, post one comment, edit one issue comment
 *           (the worker status record, src/worker-status.js), post one PR comment on a
 *           target repo, edit one PR title (the verify stage's retitle), add or
 *           remove one PR label (the ready stage's ready-for-review), merge
 *           one PR at a given head (the merge stage), edit the epic's body
 *           (the epic stage, cycle.js; on GitHub `gh issue edit --body-file -`,
 *           on Gitea PATCH /repos/<r>/issues/<n>)
 * The one body write is limited by epic #460 T-D1: the cycle edits the epic's
 * body only, and only in the places fleet owns (src/epic-body.js): a package's
 * checklist line checked, the lines between the progress markers, the lines
 * between the settings markers. It never edits a package issue body, a PR body
 * or a SCOPE.json, and never touches a session.
 */

const { run, runJson } = require('./exec');

const PAGE_LIMIT = Number(process.env.FLEET_PAGE_LIMIT || 1000);

// The PRs on a set of head branches, without listing the repo's PRs: one
// GraphQL query per HEADS_PER_QUERY branches, each branch an aliased
// pullRequests(headRefName:) field, newest first. The owner, the name and every
// branch are GraphQL variables (gh api graphql -f), never part of the query
// text. A branch with more than PRS_PER_HEAD PRs is an error, not a cut list.
const HEADS_PER_QUERY = 50;
const PRS_PER_HEAD = 20;
// The head commit's check rollup rides along, for the UI's rows (ui/model.js
// ciOf): its state, and the count of check runs and of status contexts in each
// state. contexts(first:1) is the connection the counts hang on; no context
// node is read. No request per PR.
const PR_FIELDS = 'number title body state headRefName headRefOid isDraft url baseRefName '
  + 'commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:1){checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}';
const COMMENT_PRS_PER_QUERY = 50;
const COMMENTS_PER_PR = 100;

function pullsByHeadQuery(count) {
  const vars = Array.from({ length: count }, (_, i) => `$h${i}:String!`).join(',');
  const fields = Array.from({ length: count }, (_, i) =>
    `p${i}:pullRequests(headRefName:$h${i},first:${PRS_PER_HEAD},orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage} nodes{${PR_FIELDS}}}`).join(' ');
  return `query($owner:String!,$name:String!,${vars}){repository(owner:$owner,name:$name){${fields}}}`;
}

// The gh argv for one batch of heads (at most HEADS_PER_QUERY).
function pullsByHeadArgs(repo, heads) {
  const [owner, name] = String(repo).split('/');
  return ['api', 'graphql', '-f', `query=${pullsByHeadQuery(heads.length)}`, '-f', `owner=${owner}`, '-f', `name=${name}`,
    ...heads.flatMap((h, i) => ['-f', `h${i}=${h}`])];
}

// The batch's answer -> { ok, pulls } or { ok:false, error }.
function pullsFromGraphql(json, repo, heads) {
  const r = json && json.data && json.data.repository;
  if (!r || typeof r !== 'object') return { ok: false, error: `PR query for ${repo}: no repository in the answer` };
  const pulls = [];
  for (let i = 0; i < heads.length; i++) {
    const f = r[`p${i}`];
    if (!f || !Array.isArray(f.nodes)) return { ok: false, error: `PR query for ${repo}: no answer for branch ${heads[i]}` };
    if (f.pageInfo && f.pageInfo.hasNextPage) return { ok: false, error: `branch ${heads[i]} in ${repo} has more than ${PRS_PER_HEAD} PRs` };
    pulls.push(...f.nodes);
  }
  return { ok: true, pulls };
}

// Each branch once, in order; a branch that is not a string or is empty is dropped.
function uniqueHeads(branches) {
  return [...new Set((branches || []).filter(b => typeof b === 'string' && b))];
}

// runGh(args) -> { json, error }: the caller's gh, so a peer's token reaches it.
function pullsByHead(runGh, repo, branches) {
  const heads = uniqueHeads(branches);
  const pulls = [];
  for (let at = 0; at < heads.length; at += HEADS_PER_QUERY) {
    const batch = heads.slice(at, at + HEADS_PER_QUERY);
    const r = runGh(pullsByHeadArgs(repo, batch));
    if (r.json === null || r.json === undefined) return { ok: false, error: r.error || `PR query for ${repo} failed`, pulls: [] };
    const p = pullsFromGraphql(r.json, repo, batch);
    if (!p.ok) return { ...p, pulls: [] };
    pulls.push(...p.pulls);
  }
  return { ok: true, pulls };
}

// The last activity on issues and PRs (the Board's "what last happened"): one
// GraphQL query per ACTIVITY_PER_QUERY numbers, each number an aliased
// issueOrPullRequest(number:) field with the issue's or the PR's newest
// timeline items of the counted types. The numbers are GraphQL variables.
// ACTIVITY_LAST is 2, not 1: GitHub writes a merge as a MergedEvent and a
// ClosedEvent at the same second, closed last, and the merge is the event.
const ACTIVITY_PER_QUERY = 50;
const ACTIVITY_LAST = 2;
const ISSUE_ITEMS = ['LABELED_EVENT', 'UNLABELED_EVENT', 'ISSUE_COMMENT'];
const PR_ITEMS = ['READY_FOR_REVIEW_EVENT', 'CONVERT_TO_DRAFT_EVENT', 'PULL_REQUEST_COMMIT', 'PULL_REQUEST_REVIEW',
  'ISSUE_COMMENT', 'MERGED_EVENT', 'CLOSED_EVENT', 'REOPENED_EVENT'];
const ACTIVITY_NODE = '__typename ...on LabeledEvent{createdAt label{name}} ...on UnlabeledEvent{createdAt label{name}} '
  + '...on IssueComment{createdAt author{login}}';
const ACTIVITY_PR_NODE = '__typename ...on IssueComment{createdAt author{login}} ...on ReadyForReviewEvent{createdAt} '
  + '...on ConvertToDraftEvent{createdAt} ...on PullRequestCommit{commit{committedDate}} ...on PullRequestReview{createdAt state} '
  + '...on MergedEvent{createdAt} ...on ClosedEvent{createdAt} ...on ReopenedEvent{createdAt}';

// items: [{ kind: 'issue'|'pr', number }] -> the query text for one batch.
function activityQuery(items) {
  const vars = items.map((_, i) => `$n${i}:Int!`).join(',');
  const fields = items.map((it, i) => (it.kind === 'pr'
    ? `a${i}:issueOrPullRequest(number:$n${i}){...on PullRequest{number createdAt timelineItems(last:${ACTIVITY_LAST},itemTypes:[${PR_ITEMS.join(',')}]){nodes{...P}}}}`
    : `a${i}:issueOrPullRequest(number:$n${i}){...on Issue{number timelineItems(last:${ACTIVITY_LAST},itemTypes:[${ISSUE_ITEMS.join(',')}]){nodes{...I}}}}`)).join(' ');
  // Only the fragments the batch uses: GitHub refuses a query that defines
  // another, and a target's batch may hold PRs alone.
  const fragments = [
    items.some(it => it.kind !== 'pr') ? ` fragment I on IssueTimelineItems{${ACTIVITY_NODE}}` : '',
    items.some(it => it.kind === 'pr') ? ` fragment P on PullRequestTimelineItems{${ACTIVITY_PR_NODE}}` : '',
  ].join('');
  return `query($owner:String!,$name:String!,${vars}){repository(owner:$owner,name:$name){${fields}}}${fragments}`;
}

// A time as ISO 8601 UTC to the second (2026-11-20T13:00:00Z), or null.
function utc(t) {
  if (typeof t !== 'string' || !t) return null;
  const ms = Date.parse(t);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// One timeline node (GraphQL shape; forge/gitea.js maps Gitea's to it) ->
// { kind, text, at, merged } for an issue (prNumber null) or PR #prNumber.
// A node of a type not counted is null. A counted node with no time throws:
// ranking it is not possible, and dropping it would pass an older event off
// as the newest.
function activityEvent(node, prNumber) {
  if (!node || typeof node !== 'object') return null;
  const pr = what => ({ kind: 'pr', text: `PR #${prNumber} ${what}` });
  let e, t = node.createdAt;
  switch (node.__typename) {
    case 'LabeledEvent': if (prNumber !== null) return null; e = { kind: 'label', text: `labeled ${node.label && node.label.name}` }; break;
    case 'UnlabeledEvent': if (prNumber !== null) return null; e = { kind: 'label', text: `unlabeled ${node.label && node.label.name}` }; break;
    case 'IssueComment': e = { kind: 'comment', text: `comment by ${(node.author && node.author.login) || 'ghost'}` }; break;
    case 'ReadyForReviewEvent': e = pr('ready for review'); break;
    case 'ConvertToDraftEvent': e = pr('converted to draft'); break;
    case 'PullRequestCommit': e = pr('commit pushed'); t = node.commit && node.commit.committedDate; break;
    case 'PullRequestReview': e = pr(`review: ${String(node.state || '').toLowerCase().replace(/_/g, ' ')}`); break;
    case 'MergedEvent': e = { ...pr('merged'), merged: true }; break;
    case 'ClosedEvent': e = pr('closed'); break;
    case 'ReopenedEvent': e = pr('reopened'); break;
    default: return null;
  }
  if (prNumber === null && e.kind === 'pr') return null;
  const at = utc(t);
  if (!at) throw new Error(`a ${node.__typename} with no time: ${JSON.stringify(node).slice(0, 200)}`);
  return { ...e, at };
}

// The newer of two events (either may be null). At the same time the later
// argument wins, except that a merge is never displaced by its own close.
function newerEvent(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  if (b.at > a.at) return b;
  if (b.at < a.at) return a;
  return a.merged && !b.merged ? a : b;
}

// One answered field -> the newest counted event of an issue or PR, or null.
// A PR's own creation is its "opened" event.
function activityOf(field, prNumber = null) {
  let best = null;
  if (prNumber !== null && field.createdAt) {
    const at = utc(field.createdAt);
    if (!at) throw new Error(`PR #${prNumber} has a createdAt that is not a time: ${field.createdAt}`);
    best = { kind: 'pr', text: `PR #${prNumber} opened`, at };
  }
  for (const n of (field.timelineItems && field.timelineItems.nodes) || []) best = newerEvent(best, activityEvent(n, prNumber));
  if (!best) return null;
  const { merged, ...e } = best;
  return e;
}

// `gh api --paginate` without --jq or --slurp prints each page's JSON array in
// turn, with nothing guaranteed between them: `[..][..]`. Split the text at
// each top-level value's end (strings and their escapes skipped), parse each
// page, and return the events of every page in order. Anything else, a page
// that is not an array or text that is not JSON, throws.
function timelineEvents(text) {
  const events = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (depth === 0) {
      if (/\s/.test(ch)) continue;
      if (ch !== '[') throw new Error(`a page is not a JSON array at offset ${i}: ${text.slice(i, i + 80)}`);
      start = i;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) {
        let page;
        try { page = JSON.parse(text.slice(start, i + 1)); } catch (e) { throw new Error(`a page is not JSON (${e.message}): ${text.slice(start, start + 80)}`); }
        events.push(...page);
      }
    }
  }
  if (depth !== 0 || inStr) throw new Error(`the last page is cut off: ${text.slice(start, start + 80)}`);
  return events;
}

// The methods whose first argument is a repo. For a repo whose forge is
// Gitea (forges[repo].type), each goes to forge/gitea.js instead of gh.
const REPO_METHODS = ['listIssues', 'viewIssue', 'listPulls', 'listOpenPullsForReview', 'addPrLabel', 'removePrLabel',
  'listComments', 'labelActors', 'addLabel', 'removeLabel', 'comment', 'prComment', 'editPrTitle', 'viewPull',
  'prChecks', 'mergePr', 'ciStatus', 'closeIssue', 'reopenIssue', 'editIssueBody', 'editComment'];

class Tracker {
  // forges: { <repo>: { type, url, bases } } from the config (forge/config.js);
  // a repo it does not name is on GitHub.
  constructor(bins, forges = {}) {
    this.gh = bins.gh; this.git = bins.git;
    this.forges = forges || {};
    this.giteas = new Map();
    for (const m of REPO_METHODS) {
      const github = this[m].bind(this);
      this[m] = (repo, ...args) => {
        const g = this.giteaFor(repo);
        if (!g) return github(repo, ...args);
        if (g.error) return { ok: false, error: g.error, issues: [], pulls: [], comments: [] };
        // A method the Gitea client does not have yet (editComment before
        // D0.2) is a refusal, not a TypeError thrown into the caller.
        if (typeof g[m] !== 'function') return { ok: false, error: `${m} is not supported on Gitea (${repo}) yet`, issues: [], pulls: [], comments: [] };
        return m === 'listIssues' ? g.listIssues(repo, { ...(args[0] || {}), limit: PAGE_LIMIT }) : g[m](repo, ...args);
      };
    }
  }

  // The Gitea client for <repo>, null for a GitHub repo, or { error } when
  // FLEET_GITEA_TOKEN is not set.
  giteaFor(repo) {
    const f = this.forges[repo];
    if (!f || f.type !== 'gitea') return null;
    const token = process.env.FLEET_GITEA_TOKEN;
    if (!token) return { error: `${repo} is on Gitea (${f.url}), and FLEET_GITEA_TOKEN is not set` };
    const key = `${f.url}\n${(f.bases || []).join(',')}`;
    if (!this.giteas.has(key)) {
      const { GiteaForge } = require('./forge/gitea');
      this.giteas.set(key, new GiteaForge({ url: f.url, token, bases: f.bases || [] }));
    }
    return this.giteas.get(key);
  }

  // Open and closed: a merged package's issue is closed by GitHub. With
  // { label }, only the issues carrying it (gh issue list --label), so the
  // cost follows the program's size, not the host repo's.
  listIssues(repo, { label } = {}) {
    const r = runJson(this.gh, ['issue', 'list', '--repo', repo, '--state', 'all', '--limit', String(PAGE_LIMIT),
      ...(label ? ['--label', label] : []), '--json', 'number,title,body,labels,state']);
    if (r.json === null) return { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}`, issues: [] };
    if (r.json.length >= PAGE_LIMIT) return { ok: false, error: `issue list filled the page limit of ${PAGE_LIMIT}; raise FLEET_PAGE_LIMIT`, issues: [], truncated: true };
    return { ok: true, issues: r.json.map(i => ({ ...i, labels: (i.labels || []).map(l => (typeof l === 'string' ? l : l.name)) })) };
  }

  viewIssue(repo, number) {
    const r = runJson(this.gh, ['issue', 'view', String(number), '--repo', repo, '--json', 'number,title,body,labels,state']);
    if (r.json === null) return { ok: false, error: r.error || r.stderr.trim() };
    return { ok: true, issue: { ...r.json, labels: (r.json.labels || []).map(l => l.name) } };
  }

  // The PRs, open and closed, whose head is one of <branches>: never the
  // repo's whole PR list. No branches is no call and no PRs.
  listPulls(repo, branches) {
    return pullsByHead(args => {
      const r = runJson(this.gh, args);
      return { json: r.json, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
    }, repo, branches);
  }

  // The open PRs against <base>, with what the ready stage (ready.js) judges.
  // gh's output is read from its stdout, never passed on as an argument.
  listOpenPullsForReview(repo, base) {
    const r = runJson(this.gh, ['pr', 'list', '--repo', repo, '--state', 'open', '--base', base, '--limit', String(PAGE_LIMIT),
      '--json', 'number,title,headRefName,headRefOid,statusCheckRollup,comments,labels']);
    if (r.json === null) return { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}`, pulls: [] };
    if (r.json.length >= PAGE_LIMIT) return { ok: false, error: `PR list for ${repo}@${base} filled the page limit of ${PAGE_LIMIT}; raise FLEET_PAGE_LIMIT`, pulls: [] };
    return { ok: true, pulls: r.json.map(p => ({ ...p, labels: (p.labels || []).map(l => (typeof l === 'string' ? l : l.name)) })) };
  }

  addPrLabel(repo, number, label) {
    const r = run(this.gh, ['pr', 'edit', String(number), '--repo', repo, '--add-label', label]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
  }

  removePrLabel(repo, number, label) {
    const r = run(this.gh, ['pr', 'edit', String(number), '--repo', repo, '--remove-label', label]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
  }

  // Each comment as { id, body, created_at, login }: login is the author's,
  // null for a deleted account. The projection is the one peers.js asks for.
  listComments(repo, number) {
    // --paginate emits one result per page; one JSON value per line survives that.
    const r = run(this.gh, ['api', `repos/${repo}/issues/${number}/comments`, '--paginate', '--jq', '.[] | {id, body, created_at, login: .user.login} | @json']);
    if (r.status !== 0) return { ok: false, error: r.error || r.stderr.trim(), comments: [] };
    const all = [];
    for (const line of r.stdout.split('\n')) { if (!line.trim()) continue; try { all.push(JSON.parse(line)); } catch { /* skip */ } }
    return { ok: true, comments: all };
  }

  // The comments of several PRs of <repo>:
  // { ok, comments: { <number>: [{ id, body, created_at }] } }. On GitHub, one
  // GraphQL query per COMMENT_PRS_PER_QUERY PRs, the numbers GraphQL variables;
  // a PR with more than COMMENTS_PER_PR comments is read again in full by
  // listComments. On Gitea, listComments for each.
  listCommentsMany(repo, numbers) {
    return this.commentsMany(repo, numbers, 'pullRequest');
  }

  // The comments of several issues of <repo>, each with its author's login:
  // { ok, comments: { <number>: [{ id, body, created_at, login }] } }, as
  // listCommentsMany reads PRs' (the worker status reader, D1.1). On Gitea,
  // listComments for each.
  listIssueCommentsMany(repo, numbers) {
    return this.commentsMany(repo, numbers, 'issue');
  }

  // kind: 'pullRequest' (rows without login, as listCommentsMany has always
  // given) or 'issue' (rows with login).
  commentsMany(repo, numbers, kind) {
    const withLogin = kind === 'issue';
    const list = [...new Set(numbers)];
    const comments = {};
    const one = n => {
      const c = this.listComments(repo, n);
      if (!c.ok) return { ok: false, error: `comments on ${repo}#${n}: ${c.error}`, comments: {} };
      comments[n] = c.comments;
      return null;
    };
    if (this.giteaFor(repo)) {
      for (const n of list) { const e = one(n); if (e) return e; }
      return { ok: true, comments };
    }
    const [owner, name] = String(repo).split('/');
    const node = withLogin ? 'databaseId body createdAt author{login}' : 'databaseId body createdAt';
    for (let at = 0; at < list.length; at += COMMENT_PRS_PER_QUERY) {
      const batch = list.slice(at, at + COMMENT_PRS_PER_QUERY);
      const vars = batch.map((_, i) => `$n${i}:Int!`).join(',');
      const fields = batch.map((_, i) => `c${i}:${kind}(number:$n${i}){comments(first:${COMMENTS_PER_PR}){pageInfo{hasNextPage} nodes{${node}}}}`).join(' ');
      const query = `query($owner:String!,$name:String!,${vars}){repository(owner:$owner,name:$name){${fields}}}`;
      const r = runJson(this.gh, ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`,
        ...batch.flatMap((n, i) => ['-F', `n${i}=${n}`])]);
      const repoAnswer = r.json && r.json.data && r.json.data.repository;
      if (!repoAnswer) return { ok: false, error: `comment query for ${repo}: ${r.error || r.stderr.trim() || 'no repository in the answer'}`, comments: {} };
      for (let i = 0; i < batch.length; i++) {
        const f = repoAnswer[`c${i}`];
        if (!f || !f.comments || !Array.isArray(f.comments.nodes)) return { ok: false, error: `comment query for ${repo}: no answer for #${batch[i]}`, comments: {} };
        if (f.comments.pageInfo && f.comments.pageInfo.hasNextPage) {
          const e = one(batch[i]); if (e) return e;
          if (!withLogin) comments[batch[i]] = comments[batch[i]].map(({ id, body, created_at }) => ({ id, body, created_at }));
          continue;
        }
        comments[batch[i]] = f.comments.nodes.map(c => (withLogin
          ? { id: c.databaseId, body: c.body, created_at: c.createdAt, login: c.author && typeof c.author.login === 'string' ? c.author.login : null }
          : { id: c.databaseId, body: c.body, created_at: c.createdAt }));
      }
    }
    return { ok: true, comments };
  }

  // The last activity on issues and PRs of <repo>:
  //   { ok, issues: { <n>: { kind, text, at } | null }, pulls: { <n>: ... } }
  // kind is label, pr or comment; at is ISO 8601 UTC. On GitHub, one GraphQL
  // query per ACTIVITY_PER_QUERY numbers, issues and PRs together; on Gitea,
  // each one's timeline (forge/gitea.js). Any failed read is { ok:false }.
  lastActivityMany(repo, { issues = [], pulls = [] } = {}) {
    const g = this.giteaFor(repo);
    if (g) return g.error ? { ok: false, error: g.error, issues: {}, pulls: {} } : g.lastActivityMany(repo, { issues, pulls });
    const items = [...[...new Set(issues)].map(number => ({ kind: 'issue', number })), ...[...new Set(pulls)].map(number => ({ kind: 'pr', number }))];
    const out = { issues: {}, pulls: {} };
    const [owner, name] = String(repo).split('/');
    const fail = error => ({ ok: false, error: `activity query for ${repo}: ${error}`, issues: {}, pulls: {} });
    for (let at = 0; at < items.length; at += ACTIVITY_PER_QUERY) {
      const batch = items.slice(at, at + ACTIVITY_PER_QUERY);
      const r = runJson(this.gh, ['api', 'graphql', '-f', `query=${activityQuery(batch)}`, '-f', `owner=${owner}`, '-f', `name=${name}`,
        ...batch.flatMap((it, i) => ['-F', `n${i}=${it.number}`])]);
      const answer = r.json && r.json.data && r.json.data.repository;
      if (!answer) return fail(r.error || (r.stderr || '').trim() || `gh exited ${r.status}`);
      for (let i = 0; i < batch.length; i++) {
        const it = batch[i];
        const f = answer[`a${i}`];
        if (!f || !f.timelineItems) return fail(`no answer for #${it.number}`);
        try {
          if (it.kind === 'pr') out.pulls[it.number] = activityOf(f, it.number);
          else out.issues[it.number] = activityOf(f);
        } catch (e) { return fail(`#${it.number}: ${e.message}`); }
      }
    }
    return { ok: true, ...out };
  }

  // For each label name, the login of its latest `labeled` event. The timeline
  // is oldest first, so a later event overwrites an earlier one. A deleted
  // account's events carry no actor: its login is null, which no coordinator
  // list matches. The raw pages are read and the events selected here, not by
  // a --jq filter, so the selection is the code the fixture tests run.
  labelActors(repo, number) {
    const r = run(this.gh, ['api', `repos/${repo}/issues/${number}/timeline`, '--paginate']);
    if (r.status !== 0) return { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
    let events;
    try { events = timelineEvents(r.stdout); } catch (e) { return { ok: false, error: `timeline of #${number}: ${e.message}` }; }
    const actors = {};
    for (const e of events) {
      if (!e || e.event !== 'labeled' || !e.label || typeof e.label.name !== 'string') continue;
      actors[e.label.name] = e.actor && typeof e.actor.login === 'string' ? e.actor.login : null;
    }
    return { ok: true, actors };
  }

  // The login gh runs as: the account fleet's own label writes come from.
  // With <repo>, the login on that repo's forge.
  login(repo) {
    const g = repo ? this.giteaFor(repo) : null;
    if (g) return g.error ? { ok: false, error: g.error } : g.login();
    const r = run(this.gh, ['api', 'user', '--jq', '.login']);
    const login = r.status === 0 ? r.stdout.trim() : '';
    return login ? { ok: true, login } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status} with no login` };
  }

  addLabel(repo, number, label) {
    const r = run(this.gh, ['issue', 'edit', String(number), '--repo', repo, '--add-label', label]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() };
  }

  removeLabel(repo, number, label) {
    const r = run(this.gh, ['issue', 'edit', String(number), '--repo', repo, '--remove-label', label]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() };
  }

  // { ok, url, id }: id is the new comment's, read from the #issuecomment-<id>
  // URL gh prints; null when the URL carries none.
  comment(repo, number, body) {
    const r = run(this.gh, ['issue', 'comment', String(number), '--repo', repo, '--body-file', '-'], { input: body });
    if (r.status !== 0) return { ok: false, error: r.error || r.stderr.trim() };
    const url = r.stdout.trim();
    const m = /#issuecomment-(\d+)\s*$/.exec(url);
    return { ok: true, url, id: m ? Number(m[1]) : null };
  }

  // Replace one issue comment's body (the worker status record, D-D2). The
  // body goes on stdin; the id must be a number, so nothing else reaches the
  // path. { ok, id } or { ok: false, error }.
  editComment(repo, id, body) {
    if (!/^\d+$/.test(String(id))) return { ok: false, error: `comment id [${id}] is not a number` };
    const r = run(this.gh, ['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${id}`, '-F', 'body=@-'], { input: body });
    return r.status === 0 ? { ok: true, id: Number(id) } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
  }

  // The body write (T-D1): the cycle's epic stage only, on the epic only, with
  // a body epic-body.js changed in fleet-owned places. The body goes on stdin.
  editIssueBody(repo, number, body) {
    const r = run(this.gh, ['issue', 'edit', String(number), '--repo', repo, '--body-file', '-'], { input: body });
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
  }

  // Close or reopen an issue: fleet close and fleet reopen, on the epic.
  closeIssue(repo, number) {
    const r = run(this.gh, ['issue', 'close', String(number), '--repo', repo]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
  }

  reopenIssue(repo, number) {
    const r = run(this.gh, ['issue', 'reopen', String(number), '--repo', repo]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
  }

  // A comment on a pull request in the repo that holds it (a target, not the host).
  prComment(repo, number, body) {
    const r = run(this.gh, ['pr', 'comment', String(number), '--repo', repo, '--body-file', '-'], { input: body });
    return r.status === 0 ? { ok: true, url: r.stdout.trim() } : { ok: false, error: r.error || r.stderr.trim() };
  }

  editPrTitle(repo, number, title) {
    const r = run(this.gh, ['pr', 'edit', String(number), '--repo', repo, '--title', title]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.error || r.stderr.trim() };
  }

  // One PR, fresh: the merge stage judges it at this head, not the list's.
  viewPull(repo, number) {
    const r = runJson(this.gh, ['pr', 'view', String(number), '--repo', repo, '--json', 'number,state,baseRefName,headRefOid,mergeable,mergeCommit']);
    if (r.json === null) return { ok: false, error: r.error || r.stderr.trim() || `gh exited ${r.status}` };
    return { ok: true, pull: r.json };
  }

  // The checks on a PR's head. gh exits 1 on a failed check and 8 on a pending
  // one with the JSON still printed, so the JSON is read whatever the status;
  // no JSON (no checks reported, or an error) is { ok:false }.
  // required: only the checks the base branch requires; none is an error too.
  prChecks(repo, number, { required = false } = {}) {
    const r = run(this.gh, ['pr', 'checks', String(number), '--repo', repo, '--json', 'name,state,bucket,link', ...(required ? ['--required'] : [])]);
    let json = null;
    if (!r.error && [0, 1, 8].includes(r.status)) { try { json = JSON.parse(r.stdout); } catch { /* not JSON */ } }
    if (!Array.isArray(json)) return { ok: false, error: r.stderr.trim() || r.error || `gh exited ${r.status}` };
    return { ok: true, checks: json };
  }

  // The name of the first failed step of one job of a workflow run, or null when
  // it cannot be read.
  failedStep(repo, runId, jobId) {
    const r = runJson(this.gh, ['run', 'view', String(runId), '--repo', repo, '--json', 'jobs']);
    const job = r.json && Array.isArray(r.json.jobs) ? r.json.jobs.find(j => String(j.databaseId) === String(jobId)) : null;
    const step = job && Array.isArray(job.steps) ? job.steps.find(x => x.conclusion === 'failure') : null;
    return step ? step.name : null;
  }

  // A merge commit of <n>, only if its head is still <headSha>: a push after
  // the merge condition was checked fails the merge instead of landing unchecked.
  mergePr(repo, number, headSha) {
    const r = run(this.gh, ['pr', 'merge', String(number), '--repo', repo, '--merge', '--match-head-commit', headSha]);
    return r.status === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || r.error || `gh exited ${r.status}` };
  }

  // The CI state a worker would run under: enabled workflows, and the newest
  // workflow run on <branch>. One answer per repo and branch per Tracker, so a
  // cycle asks once however many packages target the repo. A failed query is
  // { ok:false }; the caller refuses on it and never treats it as healthy.
  ciStatus(repo, branch) {
    const key = `${repo}#${branch}`;
    this.ciCache = this.ciCache || new Map();
    if (this.ciCache.has(key)) return this.ciCache.get(key);
    const result = this.queryCi(repo, branch);
    this.ciCache.set(key, result);
    return result;
  }

  queryCi(repo, branch) {
    const w = runJson(this.gh, ['api', `repos/${repo}/actions/workflows?per_page=100`]);
    if (w.json === null || !Array.isArray(w.json.workflows)) return { ok: false, error: `workflows query for ${repo}: ${w.error || w.stderr.trim() || `gh exited ${w.status}`}` };
    const enabled = w.json.workflows.filter(x => x.state === 'active').length;
    const r = runJson(this.gh, ['api', `repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=1`]);
    if (r.json === null || !Array.isArray(r.json.workflow_runs)) return { ok: false, error: `runs query for ${repo}@${branch}: ${r.error || r.stderr.trim() || `gh exited ${r.status}`}` };
    const last = r.json.workflow_runs[0];
    return { ok: true, enabledWorkflows: enabled, lastRunAt: last ? last.created_at : null };
  }

  // Does <branch> exist on the remote of the clone at localPath?
  remoteBranchExists(localPath, branch) {
    const r = run(this.git, ['-C', localPath, 'ls-remote', '--exit-code', '--heads', 'origin', branch], { timeoutMs: 60000 });
    if (r.status === 0) return { ok: true, exists: true, sha: r.stdout.trim().split(/\s/)[0] || null };
    if (r.status === 2) return { ok: true, exists: false, sha: null };
    return { ok: false, error: r.error || r.stderr.trim() };
  }
}

module.exports = { Tracker, timelineEvents, pullsByHead, pullsByHeadArgs, HEADS_PER_QUERY, PRS_PER_HEAD,
  activityOf, activityEvent, newerEvent, ACTIVITY_PER_QUERY, ACTIVITY_LAST, ISSUE_ITEMS, PR_ITEMS };
