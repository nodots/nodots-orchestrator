// What needs the operator, as one ordered list (A0.2): the rules that turn the
// inbox and the package rows into items. Pure: no React, no request, no clock
// but the `now` it is given.
//
// attention({ fleets, inbox, packages, sessions, configs, blockers, now })
//   -> { items, unread }
//
//   fleets    the list of GET /api/fleets: the open fleets. A closed fleet is
//             not in it, and what the other inputs hold for a fleet that is
//             not in it is dropped.
//   inbox     the answer of GET /api/inbox (src/ui/routes/inbox.js):
//             { items, fleets: [{ id, error }] }; or { error } when the
//             request failed.
//   packages  { <fleet id>: the answer of GET /api/fleets/:id/packages }, its
//             rows as src/ui/model.js rowsOf gives them (row.pr with base, ci
//             and ready).
//   sessions  { <fleet id>: the answer of GET /api/fleets/:id/sessions }
//   configs   { <fleet id>: the answer of GET /api/fleets/:id/config }
//   blockers  { <fleet id>: the answer of GET /api/fleets/:id/blockers }
//   now       the time, in milliseconds (Date.now()).
//
// A read that failed is { error: <message> } in place of its answer. For
// sessions, configs and blockers a null, for one fleet or for the whole input,
// means "not known here": a GitHub peer has no such read. A fleet with a failed
// read, or one with no answer at all, gives no items and one entry in unread,
// { fleet, error }, the error naming each read that failed: an empty list is
// never "nothing needs you" when a read failed.
//
// An item: { key, fleet, kind, level, issue, package, title, reason, pr, item, readOnly }
//   key       unique in the list: <fleet>/<inbox item id>, or <fleet>/<kind>:<issue>
//   kind      one of KINDS, below
//   level     error: no cycle runs; warning: a package cannot go on without
//             the operator; info: a step the operator takes for work to move
//   issue, package, title   the package's, or null (a latch has none)
//   reason    why it needs the operator, in a line
//   pr        the row's PR ({ repo, number, url, ... }), the inbox item's, or null
//   item      the inbox item, unchanged (latched and decide; a peer's latch whose
//             packages are all merged is finishedLatch's); else null
//   readOnly  true when it is decided on another machine: the inbox item's
//             readOnly, or a peer's row
//
// Kinds, in the list's order:
//   latched         the inbox item of source `latch`
//   decide          every other inbox item. A `held` item is dropped while its
//                   row's depsMerged is false: a package that waits for
//                   another needs nobody yet.
//   blocker-unread  a BLOCKER.md fleet does not recognize (recognized: false),
//                   unless its row is known and merged (merged, or status
//                   cell:merged) or not OPEN: the file is then old, gives no
//                   item and does not claim the issue. With no row the file is
//                   all that is known, and it is an item.
//   ci-red          an open ready PR, ci.fail > 0, no live session
//   merge           an open ready PR, ci.state SUCCESS with no fail and no
//                   pending, no live session, status neither
//                   cell:awaiting-reviewer nor cell:awaiting-lab, and base the
//                   target's base branch (its integrationBranch, else its
//                   defaultBranch; src/launch.js baseBranch). On a target with
//                   autoMerge it is left out while the row's last activity is
//                   under 60 minutes old: the cycle merges it.
//   checks-unknown  an open ready PR, ci null, no live session,
//                   cell:awaiting-review: a link
//   stalled         cell:active, no open ready PR, a local worker, no live
//                   session, no session in `retry`, and a last activity over
//                   30 minutes old
//
// One kind per package: the first of that order. Several decide items of one
// package stay separate. Inside a kind the oldest comes first, by the inbox
// item's raisedAt or the row's lastActivity.at, and those with no time last;
// ties keep the order of fleets and of each fleet's own lists.
//
// Sessions not known (null) gives no ci-red, blocker-unread or stalled item.
// A config not known gives no merge item: the target's base is not known.

export const KINDS = ['latched', 'decide', 'blocker-unread', 'ci-red', 'merge', 'checks-unknown', 'stalled'];

const LEVELS = {
  latched: 'error',
  decide: 'warning',
  'blocker-unread': 'warning',
  'ci-red': 'warning',
  merge: 'info',
  'checks-unknown': 'info',
  stalled: 'warning',
};

export const STALLED_MINUTES = 30;
export const AUTO_MERGE_MINUTES = 60;
const MINUTE = 60 * 1000;

// A time in milliseconds, or NaN for none or one that is not a date.
const ms = at => (typeof at === 'string' ? Date.parse(at) : NaN);
const own = (all, id) => (all !== undefined && all !== null && Object.hasOwn(all, id) ? all[id] : undefined);
const failed = v => Boolean(v) && typeof v === 'object' && typeof v.error === 'string';

// One fleet's answer of a per-fleet read: { value } (null: not known here), or
// { error } for a failed read, a missing one, or one that is not the read's shape.
function readOf(name, all, id, { shape, nullable }) {
  const v = all === null ? null : own(all, id);
  if (v === null && nullable) return { value: null };
  if (failed(v)) return { error: `${name}: ${v.error}` };
  if (!v || !shape(v)) return { error: `${name}: not read` };
  return { value: v };
}

// The fleet's entry in the inbox answer: { error } when the request or the
// fleet's read failed, or when the answer does not name the fleet.
function inboxOf(inbox, id) {
  if (failed(inbox)) return { error: `inbox: ${inbox.error}` };
  if (!inbox || !Array.isArray(inbox.items) || !Array.isArray(inbox.fleets)) return { error: 'inbox: not read' };
  const entry = inbox.fleets.find(f => f && f.id === id);
  if (!entry) return { error: 'inbox: not read' };
  if (typeof entry.error === 'string') return { error: `inbox: ${entry.error}` };
  return { value: inbox.items.filter(i => i && i.fleet === id) };
}

const READS = [
  ['packages', { shape: v => Array.isArray(v.packages), nullable: false }],
  ['sessions', { shape: v => Array.isArray(v.sessions), nullable: true }],
  ['configs', { shape: v => Boolean(v.loaded) && Array.isArray(v.loaded.targets), nullable: true }],
  ['blockers', { shape: v => Array.isArray(v.blockers), nullable: true }],
];

const openReady = row => (row.pr && row.pr.state === 'OPEN' && row.pr.ready === true && !row.pr.isDraft ? row.pr : null);
const baseBranch = target => target.integrationBranch || target.defaultBranch;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The row's kind and reason among ci-red, merge, checks-unknown and stalled,
// the first that holds, or null.
function rowKind(row, { fleet, sessions, config, now }) {
  const mine = sessions === null ? [] : sessions.filter(s => s && s.issue === row.issue);
  const live = mine.some(s => s.alive === true);
  const pr = openReady(row);
  const at = ms(row.lastActivity && row.lastActivity.at);
  if (pr) {
    if (live) return null;
    const ci = pr.ci === undefined ? null : pr.ci;
    if (ci && ci.fail > 0) {
      return sessions === null ? null : { kind: 'ci-red', reason: `${plural(ci.fail, 'check')} failed, and no worker session is live` };
    }
    if (ci && ci.state === 'SUCCESS' && ci.fail === 0 && ci.pending === 0) {
      if (row.status === 'cell:awaiting-reviewer' || row.status === 'cell:awaiting-lab') return null;
      const target = config === null ? undefined : config.loaded.targets.find(t => t && t.repo === pr.repo);
      if (!target || pr.base !== baseBranch(target)) return null;
      const auto = target.autoMerge === true;
      if (auto && now - at < AUTO_MERGE_MINUTES * MINUTE) return null;
      const stamp = !row.stamp ? 'no VERIFIED stamp' : row.stamp.current ? null : 'the VERIFIED stamp names an older commit';
      return { kind: 'merge', reason: [auto ? 'the cycle has not merged it' : 'checks pass', stamp].filter(Boolean).join('; ') };
    }
    if (ci === null && row.status === 'cell:awaiting-review') return { kind: 'checks-unknown', reason: 'checks not known here' };
    return null;
  }
  if (sessions === null || row.status !== 'cell:active' || live) return null;
  if (row.worker === null || row.worker === undefined || own(fleet.workers, row.worker) !== 'local') return null;
  if (mine.some(s => s.status === 'retry')) return null;
  if (!(now - at > STALLED_MINUTES * MINUTE)) return null;
  return { kind: 'stalled', reason: `no live worker session, and no activity for over ${STALLED_MINUTES} minutes` };
}

// A peer's latch item, read from a snapshot, does not know the packages (UW.3).
// When the rows say every package is merged, the item is the server's
// finished latch: complete, Stay latched recommended, and its question in the
// words of latchItem (src/unblock.js), which test/attention.test.js holds equal.
// Any other latch item is returned as it is.
function finishedLatch(it, rows, peer) {
  if (!peer || it.source !== 'latch' || it.complete || !it.latch) return it;
  // The server's rule (completeOf in src/unblock.js) on the rows' state and
  // status (the first cell:* label): one is cell:merged, none is left.
  const isLeft = r => (r.status !== null && r.status !== undefined && r.status !== 'cell:merged') || (r.status !== 'cell:merged' && r.state === 'OPEN');
  if (rows.some(isLeft)) return it;
  const n = rows.filter(r => r.status === 'cell:merged').length;
  if (n === 0) return it;
  const since = `since ${it.latch.at || 'an unknown time'}`;
  return {
    ...it,
    complete: { merged: n },
    recommended: 'stay',
    question: `All ${n} package${n === 1 ? ' is' : 's are'} merged: the fleet is finished. It is latched (${since}): ${it.latch.reason || 'no reason recorded'}. Close it, or resume it if you are about to add packages.`,
  };
}

// One fleet's items, each { kind, at, item }, in the order of its own lists.
function fleetItems(fleet, { inboxItems, rows, sessions, config, blockers, now }) {
  const out = [];
  const peer = fleet.peer === true;
  const byIssue = new Map(rows.map(r => [r.issue, r]));
  const claimed = new Set();   // the issues that have their one kind
  const add = (kind, at, fields) => out.push({
    kind, at,
    item: { fleet: fleet.id, kind, level: LEVELS[kind], issue: null, package: null, title: null, pr: null, item: null, readOnly: peer, ...fields },
  });
  const ofRow = (kind, row, reason, fields = {}) => add(kind, ms(row.lastActivity && row.lastActivity.at), {
    key: `${fleet.id}/${kind}:${row.issue}`, issue: row.issue, package: row.id, title: row.title, reason, pr: row.pr || null, ...fields,
  });

  for (const inboxItem of inboxItems) {
    const it = finishedLatch(inboxItem, rows, peer);
    const issue = it.issue === undefined ? null : it.issue;
    const row = issue === null ? undefined : byIssue.get(issue);
    if (it.source === 'held' && row && row.depsMerged === false) continue;
    if (issue !== null) claimed.add(issue);
    add(it.source === 'latch' ? 'latched' : 'decide', ms(it.raisedAt), {
      key: `${fleet.id}/${it.id}`, issue,
      package: it.package ?? (row ? row.id : null),
      title: it.title ?? (row ? row.title : null),
      reason: it.question || null,
      pr: it.pr || (row && row.pr) || null,
      item: it,
      readOnly: it.readOnly === true,
    });
  }

  if (sessions !== null && blockers !== null) {
    for (const b of blockers) {
      if (!b || b.recognized !== false || claimed.has(b.issue)) continue;
      const known = byIssue.get(b.issue);
      // A merged or closed package needs nobody for a file it left behind.
      if (known && (known.merged === true || known.status === 'cell:merged' || known.state !== 'OPEN')) continue;
      claimed.add(b.issue);
      const row = known || { issue: b.issue, id: b.package ?? null, title: null, pr: null, lastActivity: null };
      ofRow('blocker-unread', row, `BLOCKER.md is not in a form fleet recognizes: ${b.path}`, { pr: null });
    }
  }

  for (const row of rows) {
    if (row.state !== 'OPEN' || claimed.has(row.issue)) continue;
    const k = rowKind(row, { fleet, sessions, config, now });
    if (k) ofRow(k.kind, row, k.reason);
  }
  return out;
}

export function attention({ fleets, inbox, packages, sessions, configs, blockers, now } = {}) {
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError(`attention: now must be a time in milliseconds, got ${JSON.stringify(now)}`);
  if (!Array.isArray(fleets)) throw new TypeError('attention: fleets must be the list of GET /api/fleets');
  const all = { packages, sessions, configs, blockers };
  const found = [];
  const unread = [];
  for (const fleet of fleets) {
    const errors = [];
    const mine = inboxOf(inbox, fleet.id);
    if (mine.error) errors.push(mine.error);
    const read = {};
    for (const [name, rule] of READS) {
      const r = readOf(name, all[name], fleet.id, rule);
      if (r.error) errors.push(r.error); else read[name] = r.value;
    }
    if (errors.length) { unread.push({ fleet: fleet.id, error: errors.join('; ') }); continue; }
    found.push(...fleetItems(fleet, {
      inboxItems: mine.value,
      rows: read.packages.packages,
      sessions: read.sessions && read.sessions.sessions,
      config: read.configs,
      blockers: read.blockers && read.blockers.blockers,
      now,
    }));
  }
  // Array.prototype.sort is stable: ties keep the fleets' and the lists' order.
  const when = e => (Number.isNaN(e.at) ? Infinity : e.at);
  found.sort((x, y) => (KINDS.indexOf(x.kind) - KINDS.indexOf(y.kind)) || (when(x) === when(y) ? 0 : when(x) < when(y) ? -1 : 1));
  return { items: found.map(e => e.item), unread };
}
