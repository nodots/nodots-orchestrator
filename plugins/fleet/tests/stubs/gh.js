#!/usr/bin/env node
'use strict';
// gh stub for the fleet fixture tests. Stateful through files in GH_STUB_DIR:
//   issues.json   base issues [{number,title,body,labels[],state}]
//   labels.json   label overrides written by `issue edit`  {number: [labels]}
//   prs.json      pull requests [{number,title,body,state,headRefName,headRefOid,isDraft,url,repo,baseRefName}];
//                 a PR's baseRefName, absent, reads as main. A PR may carry `commits`
//                 ({nodes:[{commit:{statusCheckRollup}}]}), which the PRs-by-head
//                 query answers when it asks for statusCheckRollup
//   comments.json {"<repo>#<number>": [{id, body, created_at, login}]}, keyed by the repo
//                 the comment was written to (`issue comment` and `pr comment` alike); a
//                 new comment's id is a counter and its login FLEET_STUB_LOGIN's. `api -X
//                 PATCH repos/<r>/issues/comments/<id>` edits one, logging "edit-comment <r> <id>"
//   ci.json       {workflows:[{name,state}], runs:[{created_at}], fail:bool} for the
//                 Actions endpoints; absent means one active workflow and a run just now
//   writes.log    one line per write: "edit <n> +label -label" / "comment <repo> <n>" /
//                 "title <repo> <n> <new title>" (`pr edit --title`, which rewrites prs.json) /
//                 "merge-attempt <repo> <n> <args>" and "merge <repo> <n> <args>" (`pr merge`) /
//                 "pr-label <n> +label -label" (`pr edit --add-label/--remove-label`) /
//                 "close <n>" and "reopen <n>" (`issue close`, `issue reopen`, which set the
//                 issue's state in issues.json)
//   checks.json   {"<repo>#<number>": [{name, state, bucket}]} for `pr checks`
//   reads.log     one line per `pr view` / `pr checks` / timeline read ("timeline <repo> <n>")
//                 / `api user` ("user")
//   timeline.json {"<n>": [{event, label:{name}, actor:{login}}, ...]}, oldest first, any
//                 event type, for `api repos/<r>/issues/<n>/timeline`, printed raw in
//                 pages of GH_STUB_TIMELINE_PAGE (default 100); a value that is not an
//                 array (e.g. "fail") makes that read fail. Every label `issue edit` adds
//                 appends a `labeled` event (a removal, `unlabeled`) by FLEET_STUB_LOGIN.
//   FLEET_STUB_LOGIN  the login gh runs as (`api user`), default "coordinator"
//   bodies.json   {"<n>": body}: an issue body written by `issue edit <n> --body-file -`,
//                 which logs "edit-body <n>"; `issue view` and `issue list` read it
//                 before issues.json's body
//   views.json    {"<n>": count}: how many times `issue view <n>` ran; no other read counts
//   race.json     {"<n>": {after, body}}: once `issue view <n>` has run <after> times,
//                 the stored body of <n> becomes <body> (a person's edit between reads)
//   fail.json     {"edit-body": true}: `issue edit --body-file` fails and writes nothing;
//                 "comment" and "edit-comment" fail a new comment and a comment edit
//   activity.json {"<n>": {createdAt?, nodes: [...]}} for the last-activity query (see below)
// `issue list --label <l>` lists only the issues carrying <l>. `api graphql`
// answers the PRs-by-head query from prs.json (see below).
// Branches, BLOCKER.md and .claude/standards.json come from the bare remote at
// GH_STUB_REMOTE.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DIR = process.env.GH_STUB_DIR;
const LOGIN = process.env.FLEET_STUB_LOGIN || 'coordinator';
const REMOTE = process.env.GH_STUB_REMOTE;
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return d; } };
const wr = (f, v) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(v, null, 2));
const log = line => fs.appendFileSync(path.join(DIR, 'writes.log'), line + '\n');
const out = v => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));

const argv = process.argv.slice(2);
const flag = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const flags = name => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));

function issues() {
  const over = rd('labels.json', {});
  const bodies = rd('bodies.json', {});
  return rd('issues.json', []).map(i => ({ ...i, body: Object.hasOwn(bodies, i.number) ? bodies[i.number] : i.body, labels: over[i.number] || i.labels || [] }));
}

const [a, b] = argv;
if (a === '--version') { out('gh version 0.0.0-stub\n'); process.exit(0); }

if (a === 'issue' && b === 'list') {
  const state = (flag('--state') || 'open').toUpperCase();
  const lim = Number(flag('--limit') || 1000);
  const label = flag('--label');
  const list = issues().filter(i => state === 'ALL' || String(i.state).toUpperCase() === state)
    .filter(i => label === null || i.labels.includes(label)).slice(0, lim)
    .map(i => ({ number: i.number, title: i.title, body: i.body || '', state: i.state, labels: i.labels.map(name => ({ name })) }));
  out(list); process.exit(0);
}
if (a === 'issue' && b === 'view') {
  const i = issues().find(x => x.number === Number(argv[2]));
  if (!i) { process.stderr.write('not found\n'); process.exit(1); }
  const views = rd('views.json', {});
  views[i.number] = (views[i.number] || 0) + 1; wr('views.json', views);
  out({ number: i.number, title: i.title, body: i.body || '', state: i.state, labels: i.labels.map(name => ({ name })) });
  const race = rd('race.json', {});
  const hook = race[i.number];
  if (hook && views[i.number] >= hook.after) {
    const bodies = rd('bodies.json', {}); bodies[i.number] = hook.body; wr('bodies.json', bodies);
    delete race[i.number]; wr('race.json', race);
  }
  process.exit(0);
}
// `issue edit <n> --body-file -`: the body on stdin replaces the issue's body.
if (a === 'issue' && b === 'edit' && flag('--body-file') !== null) {
  const n = Number(argv[2]);
  if (flag('--body-file') !== '-') { process.stderr.write('gh stub: issue edit --body-file reads stdin only\n'); process.exit(2); }
  if (!issues().some(x => x.number === n)) { process.stderr.write('not found\n'); process.exit(1); }
  const body = fs.readFileSync(0, 'utf8');
  if (rd('fail.json', {})['edit-body']) { process.stderr.write('gh: HTTP 502: Bad Gateway (fail.json)\n'); process.exit(1); }
  const bodies = rd('bodies.json', {}); bodies[n] = body; wr('bodies.json', bodies);
  log(`edit-body ${n}`);
  process.exit(0);
}
if (a === 'issue' && (b === 'close' || b === 'reopen')) {
  const n = Number(argv[2]);
  const all = rd('issues.json', []);
  const i = all.find(x => x.number === n);
  if (!i) { process.stderr.write('not found\n'); process.exit(1); }
  i.state = b === 'close' ? 'CLOSED' : 'OPEN';
  wr('issues.json', all); log(`${b} ${n}`);
  process.exit(0);
}
if (a === 'issue' && b === 'edit') {
  const n = Number(argv[2]);
  const over = rd('labels.json', {});
  const cur = new Set((over[n] || (issues().find(x => x.number === n) || {}).labels || []));
  const events = [];
  const ev = (event, name) => events.push({ event, label: { name }, actor: { login: LOGIN } });
  for (const l of flags('--add-label')) { if (!cur.has(l)) ev('labeled', l); cur.add(l); }
  for (const l of flags('--remove-label')) { if (cur.has(l)) ev('unlabeled', l); cur.delete(l); }
  over[n] = [...cur]; wr('labels.json', over);
  if (events.length) {
    const tl = rd('timeline.json', {});
    tl[n] = [...(Array.isArray(tl[n]) ? tl[n] : []), ...events];
    wr('timeline.json', tl);
  }
  log(`edit ${n} ${flags('--add-label').map(l => '+' + l).join(' ')} ${flags('--remove-label').map(l => '-' + l).join(' ')}`.trim());
  process.exit(0);
}
// A new comment's id is one more than the largest in comments.json (a counter,
// never the clock), its login FLEET_STUB_LOGIN's. The URL printed ends
// #issuecomment-<id>, as gh's does. fail.json {"comment": true} fails it.
if ((a === 'issue' || a === 'pr') && b === 'comment') {
  const n = Number(argv[2]);
  const repo = flag('--repo');
  const body = fs.readFileSync(0, 'utf8');
  if (rd('fail.json', {}).comment) { process.stderr.write('gh: HTTP 502: Bad Gateway (fail.json)\n'); process.exit(1); }
  const all = rd('comments.json', {});
  const key = `${repo}#${n}`;
  const id = Object.values(all).flat().reduce((m, c) => Math.max(m, Number(c && c.id) || 0), 0) + 1;
  all[key] = [...(all[key] || []), { id, body, created_at: new Date().toISOString(), login: LOGIN }];
  wr('comments.json', all); log(`comment ${repo} ${n}`);
  out(`https://example.invalid/${n}#issuecomment-${id}\n`); process.exit(0);
}
// `pr edit --add-label/--remove-label` without --title edits the PR's labels in
// prs.json and logs "pr-label <n> +l -l". A PR with labelFail fails the edit.
if (a === 'pr' && b === 'edit' && flag('--title') === null && (flags('--add-label').length || flags('--remove-label').length)) {
  const n = Number(argv[2]);
  const repo = flag('--repo');
  const prs = rd('prs.json', []);
  const p = prs.find(x => x.number === n && (!x.repo || x.repo === repo));
  if (!p) { process.stderr.write(`gh stub: no PR #${n} in ${repo}\n`); process.exit(1); }
  if (p.labelFail) { process.stderr.write(`gh stub: label edit on ${repo}#${n} refused (labelFail)\n`); process.exit(1); }
  const cur = new Set(p.labels || []);
  for (const l of flags('--add-label')) cur.add(l);
  for (const l of flags('--remove-label')) cur.delete(l);
  p.labels = [...cur]; wr('prs.json', prs);
  log(['pr-label', n, ...flags('--add-label').map(l => '+' + l), ...flags('--remove-label').map(l => '-' + l)].join(' '));
  out(`https://example.invalid/pr/${n}\n`); process.exit(0);
}
if (a === 'pr' && b === 'edit') {
  const n = Number(argv[2]);
  const repo = flag('--repo');
  const title = flag('--title');
  if (title === null) { process.stderr.write('gh stub: pr edit needs --title\n'); process.exit(1); }
  const prs = rd('prs.json', []);
  const p = prs.find(x => x.number === n && (!x.repo || x.repo === repo));
  if (!p) { process.stderr.write(`gh stub: no PR #${n} in ${repo}\n`); process.exit(1); }
  p.title = title; wr('prs.json', prs); log(`title ${repo} ${n} ${title}`);
  out(`https://example.invalid/pr/${n}\n`); process.exit(0);
}
// pr view, pr checks and pr merge serve the merge stage. Each read is logged to
// reads.log ("view <repo> <n>" / "checks <repo> <n>"). A PR's mergeable
// defaults to UNKNOWN and its baseRefName to main.
if (a === 'pr' && b === 'view') {
  const n = Number(argv[2]);
  const repo = flag('--repo');
  const p = rd('prs.json', []).find(x => x.number === n && (!x.repo || x.repo === repo));
  if (!p) { process.stderr.write(`GraphQL: Could not resolve to a PullRequest with the number of ${n}. (repository.pullRequest)\n`); process.exit(1); }
  fs.appendFileSync(path.join(DIR, 'reads.log'), `view ${repo} ${n}\n`);
  // A read that asks for isCrossRepository (the fork check of the PR actions) is
  // answered with it: false unless the PR says otherwise. A PR with
  // isCrossRepository null answers without the field, viewFail fails the read,
  // viewRaw prints that string, freshHeadRefOid is the head that read reports.
  if (/isCrossRepository/.test(flag('--json') || '')) {
    if (p.viewFail) { process.stderr.write('gh: HTTP 502: Bad Gateway (viewFail)\n'); process.exit(1); }
    if (typeof p.viewRaw === 'string') { out(p.viewRaw); process.exit(0); }
    const v = { headRefOid: p.freshHeadRefOid || p.headRefOid };
    if (p.isCrossRepository !== null) v.isCrossRepository = p.isCrossRepository === undefined ? false : p.isCrossRepository;
    out(v); process.exit(0);
  }
  out({ number: p.number, state: p.state, baseRefName: p.baseRefName || 'main', headRefOid: p.headRefOid, mergeable: p.mergeable || 'UNKNOWN', mergeCommit: p.mergeCommit || null });
  process.exit(0);
}
// checks.json {"<repo>#<n>": [{name, state, bucket}]}; absent is gh's "no checks
// reported". Like gh, a failed check exits 1 and a pending one 8, after the JSON.
// A PR with pushAfterChecks has its head moved to that sha once its checks are read.
if (a === 'pr' && b === 'checks') {
  const n = Number(argv[2]);
  const repo = flag('--repo');
  fs.appendFileSync(path.join(DIR, 'reads.log'), `checks ${repo} ${n}\n`);
  let list = rd('checks.json', {})[`${repo}#${n}`];
  // --required: the checks with required: true; gh fails when there are none.
  if (list && argv.includes('--required')) {
    list = list.filter(c => c.required);
    if (!list.length) { process.stderr.write(`no required checks reported on the '${n}' branch\n`); process.exit(1); }
  }
  const prs = rd('prs.json', []);
  const p = prs.find(x => x.number === n && (!x.repo || x.repo === repo));
  if (p && p.pushAfterChecks) { p.headRefOid = p.pushAfterChecks; delete p.pushAfterChecks; wr('prs.json', prs); }
  if (!list) { process.stderr.write(`no checks reported on the '${p ? p.headRefName : n}' branch\n`); process.exit(1); }
  out(list);
  process.exit(list.some(c => c.bucket === 'fail' || c.bucket === 'cancel') ? 1 : list.some(c => c.bucket === 'pending') ? 8 : 0);
}
// Every attempt is logged "merge-attempt <repo> <n> <args>"; a merge that lands,
// "merge <repo> <n> <args>". --match-head-commit other than the head fails as gh does.
if (a === 'pr' && b === 'merge') {
  const n = Number(argv[2]);
  const repo = flag('--repo');
  const rest = argv.slice(3).filter((x, i, all) => x !== '--repo' && all[i - 1] !== '--repo').join(' ');
  log(`merge-attempt ${repo} ${n} ${rest}`);
  const prs = rd('prs.json', []);
  const p = prs.find(x => x.number === n && (!x.repo || x.repo === repo));
  if (!p) { process.stderr.write(`GraphQL: Could not resolve to a PullRequest with the number of ${n}. (repository.pullRequest)\n`); process.exit(1); }
  if (String(p.state).toUpperCase() !== 'OPEN') { process.stderr.write(`X Pull request ${repo}#${n} can't be merged: it is ${String(p.state).toLowerCase()}\n`); process.exit(1); }
  const match = flag('--match-head-commit');
  if (match !== null && match !== p.headRefOid) { process.stderr.write('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)\n'); process.exit(1); }
  p.state = 'MERGED'; p.mergeCommit = { oid: 'c'.repeat(37) + String(n).padStart(3, '0').slice(-3) };
  wr('prs.json', prs); log(`merge ${repo} ${n} ${rest}`);
  process.exit(0);
}
// `pr list --base <b>`: the open PRs on that base (baseRefName, default main),
// with statusCheckRollup (the PR's own, default []), comments (from
// comments.json, as {body}) and labels (as {name}). Logged to reads.log as
// "pulls-for-review <repo> <base>".
if (a === 'pr' && b === 'list' && flag('--base') !== null) {
  const repo = flag('--repo');
  const base = flag('--base');
  fs.appendFileSync(path.join(DIR, 'reads.log'), `pulls-for-review ${repo} ${base}\n`);
  const all = rd('comments.json', {});
  const list = rd('prs.json', []).filter(p => (!p.repo || p.repo === repo) && String(p.state).toUpperCase() === 'OPEN' && (p.baseRefName || 'main') === base)
    .map(p => ({ number: p.number, title: p.title, headRefName: p.headRefName, headRefOid: p.headRefOid,
      statusCheckRollup: p.statusCheckRollup || [], comments: (all[`${repo}#${p.number}`] || []).map(c => ({ body: c.body })),
      labels: (p.labels || []).map(name => ({ name })) }));
  // A list of megabytes outruns one pipe buffer: exit once it is flushed.
  process.stdout.write(JSON.stringify(list), () => process.exit(0));
  return;
}
if (a === 'pr' && b === 'list') {
  const repo = flag('--repo');
  out(rd('prs.json', []).filter(p => !p.repo || p.repo === repo).map(p => ({ baseRefName: 'main', ...p }))); process.exit(0);
}
// `run list --commit <sha> --json ... [--limit n]`: the workflow runs of runs.json
// {"<sha>": [{databaseId, conclusion, name}]}, the first <n> of them, printed whole
// (a long list outruns one pipe buffer: exit once it is flushed). A sha absent has
// none; a sha whose value is a string prints that string raw; runs.json of "fail"
// fails the read. Logged to reads.log as "runs <repo> <sha>".
// `run rerun <id> --failed` logs "rerun <repo> <id>" to writes.log; an id in
// rerun-fail.json ([id, ...]) is refused.
if (a === 'run' && b === 'list') {
  const repo = flag('--repo');
  const sha = flag('--commit');
  fs.appendFileSync(path.join(DIR, 'reads.log'), `runs ${repo} ${sha}\n`);
  const all = rd('runs.json', {});
  if (all === 'fail') { process.stderr.write('gh: HTTP 502: Bad Gateway (runs.json)\n'); process.exit(1); }
  const v = all[sha];
  const text = typeof v === 'string' ? v : JSON.stringify((v || []).slice(0, Number(flag('--limit') || 20)));
  process.stdout.write(text, () => process.exit(0));
  return;
}
// `run view <id> --json jobs`: the jobs of jobs.json {"<id>": [{databaseId, steps}]}.
if (a === 'run' && b === 'view') {
  const jobs = rd('jobs.json', {})[argv[2]];
  if (!jobs) { process.stderr.write(`gh: HTTP 404: run ${argv[2]} (jobs.json)\n`); process.exit(1); }
  out({ jobs }); process.exit(0);
}
if (a === 'run' && b === 'rerun') {
  const id = Number(argv[2]);
  if (rd('rerun-fail.json', []).includes(id)) { process.stderr.write(`gh: HTTP 403: run ${id} cannot be rerun (rerun-fail.json)\n`); process.exit(1); }
  log(`rerun ${flag('--repo')} ${id}`);
  process.exit(0);
}
if (a === 'label' && b === 'list') {
  const names = new Set(); for (const i of issues()) for (const l of i.labels) names.add(l);
  for (const l of ['agent-ready', 'cell:queued', 'cell:active', 'cell:awaiting-review', 'cell:blocked', 'cell:merged', 'cell:contract-change', 'worker:a', 'worker:x']) names.add(l);
  out([...names]); process.exit(0);
}
// `api graphql` answers the PRs-by-head query (tracker.js pullsByHead): each
// -f h<i>=<branch> variable is alias p<i>, the PRs of prs.json in the repo of
// -f owner= and -f name= whose headRefName is that branch, in file order.
if (a === 'api' && b === 'graphql') {
  const vars = {};
  for (const v of flags('-f')) { const i = v.indexOf('='); vars[v.slice(0, i)] = v.slice(i + 1); }
  const repo = `${vars.owner}/${vars.name}`;
  // The last-activity query (tracker.js lastActivityMany): each -F n<i>=<number>
  // is alias a<i>, issueOrPullRequest(number:) with an `...on Issue` or an
  // `...on PullRequest` fragment holding timelineItems(last:<k>,itemTypes:[...]).
  // Answered from activity.json
  // {"<n>": {createdAt?, nodes: [{__typename, ...}]}}, oldest first: the nodes
  // whose __typename is one of the alias's itemTypes, the last <k> of them. A
  // number absent has no events. activity.json of "fail" fails the call. Logged
  // to reads.log as "activity <repo> <n>,<n>,...".
  if (/timelineItems\(/.test(vars.query || '')) {
    // GitHub refuses a query that defines a fragment it does not use.
    for (const m of vars.query.matchAll(/fragment (\w+) on /g)) {
      if (!vars.query.includes(`...${m[1]}}`)) { process.stderr.write(`gh: Fragment ${m[1]} was defined, but not used\n`); process.exit(1); }
    }
    const nums = {};
    for (const v of flags('-F')) { const i = v.indexOf('='); nums[v.slice(0, i)] = Number(v.slice(i + 1)); }
    fs.appendFileSync(path.join(DIR, 'reads.log'), `activity ${repo} ${Object.values(nums).join(',')}\n`);
    const all = rd('activity.json', {});
    if (all === 'fail') { process.stderr.write('gh: HTTP 502: Bad Gateway (activity.json)\n'); process.exit(1); }
    const snake = t => t.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
    const repository = {};
    const field = /a(\d+):issueOrPullRequest\(number:\$n\d+\)\{\.\.\.on (Issue|PullRequest)\{[^{}]*?timelineItems\(last:(\d+),itemTypes:\[([A-Z_,]+)\]\)/g;
    for (const m of (vars.query || '').matchAll(field)) {
      const n = nums[`n${m[1]}`];
      const types = m[4].split(',');
      const entry = all[n] || { nodes: [] };
      const nodes = (entry.nodes || []).filter(x => types.includes(snake(x.__typename))).slice(-Number(m[3]));
      repository[`a${m[1]}`] = { number: n, ...(m[2] === 'PullRequest' ? { createdAt: entry.createdAt || null } : {}), timelineItems: { nodes } };
    }
    out({ data: { repository } }); process.exit(0);
  }
  // The PR-comments query (tracker.js listCommentsMany): each -F n<i>=<number>
  // is alias c<i>, that PR's comments from comments.json. Logged to reads.log
  // as "comments-many <repo> <n>,<n>,...".
  // The issue-comments query (tracker.js listIssueCommentsMany) is the same
  // with issue(number:) and author{login}, logged as "issue-comments-many
  // <repo> <n>,...". A comment with no login has author null, as a deleted
  // account's has.
  const issueForm = /c\d+:issue\(number:/.test(vars.query || '');
  if (issueForm || /pullRequest\(number:/.test(vars.query || '')) {
    const nums = {};
    for (const v of flags('-F')) { const i = v.indexOf('='); nums[v.slice(0, i)] = Number(v.slice(i + 1)); }
    const all = rd('comments.json', {});
    fs.appendFileSync(path.join(DIR, 'reads.log'), `${issueForm ? 'issue-comments-many' : 'comments-many'} ${repo} ${Object.values(nums).join(',')}\n`);
    const author = /author\{login\}/.test(vars.query);
    const repository = {};
    for (const k of Object.keys(nums)) {
      const list = all[`${repo}#${nums[k]}`] || [];
      repository[`c${k.slice(1)}`] = { comments: { pageInfo: { hasNextPage: false }, nodes: list.map(c => ({ databaseId: c.id, body: c.body, createdAt: c.created_at,
        ...(author ? { author: c.login ? { login: c.login } : null } : {}) })) } };
    }
    out({ data: { repository } }); process.exit(0);
  }
  // A PR's `commits` (its head commit's statusCheckRollup, in the GraphQL
  // shape) is answered only when the query asks for statusCheckRollup, as
  // GraphQL answers only the fields asked for.
  const rollup = /statusCheckRollup/.test(vars.query || '');
  const prs = rd('prs.json', []).filter(p => !p.repo || p.repo === repo).map(p => {
    const { commits, ...rest } = { baseRefName: 'main', ...p };
    return rollup && commits !== undefined ? { ...rest, commits } : rest;
  });
  const repository = {};
  for (const k of Object.keys(vars).filter(k => /^h\d+$/.test(k))) {
    repository[`p${k.slice(1)}`] = { pageInfo: { hasNextPage: false }, nodes: prs.filter(p => p.headRefName === vars[k]) };
  }
  out({ data: { repository } }); process.exit(0);
}
// `api -X PATCH repos/<r>/issues/comments/<id> -F body=@-`: the body on stdin
// replaces that comment's, in the repo it was written to; logs
// "edit-comment <repo> <id>". An id not in <repo> is a 404; fail.json
// {"edit-comment": true} fails it and writes nothing.
if (a === 'api' && flag('-X') === 'PATCH') {
  const ep = argv.slice(1).find((x, i, all) => !x.startsWith('-') && !['-X', '-F', '-f', '--jq'].includes(all[i - 1]));
  const m = /^repos\/(.+?)\/issues\/comments\/(\d+)$/.exec(ep || '');
  if (!m) { process.stderr.write(`gh stub: unhandled PATCH ${ep}\n`); process.exit(1); }
  if (flag('-F') !== 'body=@-') { process.stderr.write('gh stub: a comment edit reads its body from stdin only (-F body=@-)\n'); process.exit(2); }
  const body = fs.readFileSync(0, 'utf8');
  if (rd('fail.json', {})['edit-comment']) { process.stderr.write('gh: HTTP 502: Bad Gateway (fail.json)\n'); process.exit(1); }
  const all = rd('comments.json', {});
  const c = Object.entries(all).filter(([k]) => k.startsWith(`${m[1]}#`)).flatMap(([, list]) => list).find(x => x && String(x.id) === m[2]);
  if (!c) { process.stderr.write('gh: Not Found (HTTP 404)\n'); process.exit(1); }
  c.body = body;
  wr('comments.json', all); log(`edit-comment ${m[1]} ${m[2]}`);
  out({ id: c.id, body: c.body }); process.exit(0);
}
if (a === 'api') {
  const ep = b;
  if (/\/branches/.test(ep)) {
    const names = execFileSync('git', ['--git-dir', REMOTE, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    out(names.join('\n') + '\n'); process.exit(0);   // one name per line, as --jq '.[].name' prints
  }
  if (/\/actions\/(workflows|runs)/.test(ep)) {
    const ci = rd('ci.json', {});
    if (ci.fail) { process.stderr.write('gh: HTTP 500\n'); process.exit(1); }
    if (/\/actions\/workflows/.test(ep)) out({ workflows: ci.workflows || [{ name: 'ci', state: 'active' }] });
    else out({ workflow_runs: ci.runs || [{ created_at: new Date().toISOString() }] });
    process.exit(0);
  }
  if (ep === 'user') {
    fs.appendFileSync(path.join(DIR, 'reads.log'), 'user\n');
    out(flag('--jq') === '.login' ? `${LOGIN}\n` : { login: LOGIN }); process.exit(0);
  }
  let m;
  // The timeline raw, every event type, as `gh api --paginate` without --jq or
  // --slurp prints it: each page's JSON array written in turn, nothing between
  // them. Pages hold GH_STUB_TIMELINE_PAGE events (default 100). A --jq filter
  // is refused, so the parse fleet runs is the one this stub's output exercises,
  // never a filter the stub would ignore.
  if ((m = /^repos\/(.+?)\/issues\/(\d+)\/timeline$/.exec(ep))) {
    if (flag('--jq') !== null) { process.stderr.write(`gh stub: --jq on the timeline is not emulated (${flag('--jq')}); parse the raw pages\n`); process.exit(2); }
    fs.appendFileSync(path.join(DIR, 'reads.log'), `timeline ${m[1]} ${Number(m[2])}\n`);
    const list = rd('timeline.json', {})[Number(m[2])];
    if (list !== undefined && !Array.isArray(list)) { process.stderr.write('gh: HTTP 502: Bad Gateway\n'); process.exit(1); }
    const size = Number(process.env.GH_STUB_TIMELINE_PAGE || 100);
    const events = list || [];
    const pages = [];
    for (let i = 0; i < events.length; i += size) pages.push(events.slice(i, i + size));
    out((pages.length ? pages : [[]]).map(p => JSON.stringify(p)).join(''));
    process.exit(0);
  }
  if ((m = /contents\/(.*?BLOCKER\.md)\?ref=(.+)$/.exec(ep))) {
    try { execFileSync('git', ['--git-dir', REMOTE, 'cat-file', '-e', `${m[2]}:${m[1]}`], { stdio: 'ignore' }); process.exit(0); } catch { process.exit(1); }
  }
  // The manifest on the remote's default branch (its HEAD), raw, as the
  // Accept: application/vnd.github.raw+json read prints; absent is a 404.
  if (/^repos\/[^/]+\/[^/]+\/contents\/\.claude\/standards\.json$/.test(ep)) {
    try { out(execFileSync('git', ['--git-dir', REMOTE, 'show', 'HEAD:.claude/standards.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); process.exit(0); }
    catch { process.stderr.write('gh: Not Found (HTTP 404)\n'); process.exit(1); }
  }
  if ((m = /repos\/(.+?)\/issues\/(\d+)\/comments/.exec(ep))) {
    const all = rd('comments.json', {});
    const list = all[`${m[1]}#${Number(m[2])}`] || [];
    // One JSON value per line, as --paginate --jq '... | @json' prints.
    // A projection that names login (.user.login) gets each comment's login,
    // null for a comment stored with none.
    const jq = flag('--jq') || '';
    const rows = /\.body/.test(jq) && !/id/.test(jq) ? list.map(c => c.body)
      : list.map(c => ({ id: c.id, body: c.body, created_at: c.created_at, ...(/login/.test(jq) ? { login: c.login || null } : {}) }));
    out(rows.map(v => JSON.stringify(v)).join('\n') + (rows.length ? '\n' : ''));
    process.exit(0);
  }
  out('[]'); process.exit(0);
}
process.stderr.write(`gh stub: unhandled ${argv.join(' ')}\n`);
process.exit(1);
