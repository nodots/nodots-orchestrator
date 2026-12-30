// The status of one fleet in a few plain lines (A0.6): what the operator gets
// for `status?`, written from the data by rules. Pure: no React, no request,
// no model, no clock but the `now` it is given, so the same state gives the
// same words.
//
// statusOf({ fleet, packages, sessions, attention, lastCycle, now })
//   -> { state, headline, title, lines, forYou }
//
//   fleet      the fleet's entry of GET /api/fleets
//   packages   the answer of GET /api/fleets/:id/packages (rows as
//              src/ui/model.js rowsOf gives them)
//   sessions   the answer of GET /api/fleets/:id/sessions, or null: not known
//              here (a GitHub peer has no such read)
//   attention  what ui/src/attention.js (A0.2) gives, { items, unread }. Only
//              the items and the unread entry of this fleet are read.
//   lastCycle  the newest cycle record (GET /api/fleets/:id/cycles?limit=1),
//              or null: none yet, or not known here
//   now        the time, in milliseconds (Date.now())
//
// A read that failed is { error: <message> } in place of its answer.
//
// headline, the first that holds (state is its key):
//   unread   Cannot be read: <error>          a read failed, here or in A0.2
//   stopped  Stopped: <latch reason>          the fleet is latched
//   stuck    Stuck on <n> decision(s)         a decision is open and no worker
//                                             is live. A decision is an item of
//                                             A0.2 at level warning: a package
//                                             cannot go on without the operator.
//   running  Running: <n> worker(s)           the live sessions; with sessions
//                                             not known (a peer), the open
//                                             packages labeled cell:active
//   ci       Waiting for CI on #<pr>          an open PR whose checks run
//   merge    Waiting for you to merge #<pr>   a merge item of A0.2
//   done     Done: every package merged
//   idle     Idle: nothing can launch, or     nothing above. A fleet with a
//            Idle: <n> package(s) launch(es)  launchable package is never said
//            at the next cycle                to have none.
// title is the headline's whole text; headline is cut as a line is.
//
// lines, each { kind, text, title }, left out when it has nothing to say:
//   progress     10 of 12 merged; left: J0.10, JV0
//   stuck        each stuck package, with its cause: the reason of its A0.2
//                item (an inbox item's question, which for an alarm is its
//                detail), then each open alarm of a row A0.2 lists nothing
//                for, by its detail or else the meaning of its code
//                (ui/src/alarm-codes.js). Never a bare code.
//   recommended  after its stuck line: the item's recommended option and who
//                recommends it: the worker (a BLOCKER.md ask) or fleet
//   running      each live worker: J0.10 runs, attempt 3, 12 min. A peer's
//                is `J0.10 runs`: its attempt and start are not known here.
//   waiting      each package with an unmerged dependency: JV0 waits for J0.10
//   next         what happens with no action: #<pr> is in CI; J0.9 launches at
//                the next cycle (not on a latched fleet: no cycle runs)
//   more         the lines over the limit, counted: and 3 more waiting
//   you          last, always: Nothing for you to do, or <n> for you (with
//                link: 'needs-you'), n the fleet's items in A0.2. When a read
//                failed: Not known whether anything is for you.
//
// A line is at most MAX_LINE_LENGTH characters, cut at a word and ended with
// "…", its whole text in title. At most MAX_LINES lines: the first six, the
// count of the rest, and the `you` line.
//
// forYou is the n of the `you` line, or null when a read failed.
//
// When a read failed the lines are the progress, if the rows were read, and
// the `you` line: what the other lines would say rests on the failed read.

import { entryOf } from './alarm-codes.js';

export const MAX_LINE_LENGTH = 160;
export const MAX_LINES = 8;

const MINUTE = 60 * 1000;

const failed = v => Boolean(v) && typeof v === 'object' && typeof v.error === 'string';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const oneLine = t => String(t).replace(/\s+/g, ' ').trim();
const said = t => typeof t === 'string' && t.trim() !== '';

// A text of at most MAX_LINE_LENGTH characters: the text, or its whole words
// that fit before a "…".
function cut(text) {
  if (text.length <= MAX_LINE_LENGTH) return text;
  const room = MAX_LINE_LENGTH - 1;
  const head = text.slice(0, room);
  const at = /\s/.test(text[room]) ? room : head.lastIndexOf(' ');
  return `${(at > 0 ? head.slice(0, at) : head).trimEnd()}…`;
}

const line = (kind, whole, more = {}) => ({ kind, text: cut(whole), title: whole, ...more });

// "A", "A and B", "A, B and C".
function listed(names) {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// "12 min" under an hour, then "2 h" or "2 h 15 min". A start ahead of now, a
// skewed clock, is 0 min.
function ranFor(milliseconds) {
  const m = Math.max(0, Math.floor(milliseconds / MINUTE));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

// The PRs of a headline: "#9", or "#9 and 2 more".
const prs = numbers => `#${numbers[0]}${numbers.length > 1 ? ` and ${numbers.length - 1} more` : ''}`;

// An open PR whose checks run and none has failed.
function inCi(row) {
  const pr = row.pr;
  if (!pr || pr.state !== 'OPEN') return false;
  const ci = pr.ci;
  return Boolean(ci) && ci.fail === 0 && (ci.pending > 0 || ci.state === 'PENDING');
}

// The cause of an open alarm in words: its detail, else the meaning of its
// code, else null. A detail that is only the code says nothing.
function alarmCause(alarm) {
  if (said(alarm.detail) && alarm.detail.trim() !== alarm.code) return oneLine(alarm.detail);
  const entry = entryOf(alarm.code);
  return entry ? entry.meaning : null;
}

// What the lines over the limit are called when they are counted.
const COUNTED = { progress: 'progress', stuck: 'stuck', recommended: 'recommended', running: 'running', waiting: 'waiting', next: 'coming next' };

function moreLine(dropped) {
  const counts = new Map();
  for (const l of dropped) counts.set(l.kind, (counts.get(l.kind) || 0) + 1);
  const parts = [...counts].map(([kind, n]) => [COUNTED[kind], n]);
  const text = parts.length === 1
    ? `and ${parts[0][1]} more ${parts[0][0]}`
    : `and ${dropped.length} more: ${parts.map(([word, n]) => `${n} ${word}`).join(', ')}`;
  return line('more', text);
}

// The stuck line of an A0.2 item and, when it has one, its recommendation.
function stuckLines(item) {
  const subject = item.package ?? (item.issue === null || item.issue === undefined ? null : `#${item.issue}`);
  const cause = said(item.reason) ? oneLine(item.reason) : 'its question could not be read; it is in Needs you';
  const out = [line('stuck', subject === null ? `Stuck: ${cause}` : `${subject} is stuck: ${cause}`)];
  const it = item.item;
  if (!it) return out;
  const option = said(it.recommended) && Array.isArray(it.options) ? it.options.find(o => o && o.key === it.recommended) : undefined;
  const what = option && said(option.label) ? option.label : said(it.recommendation) ? it.recommendation : null;
  if (what === null) return out;
  const who = it.source === 'blocker' ? 'The worker' : 'Fleet';
  out.push(line('recommended', `${who} recommends${subject === null ? '' : ` for ${subject}`}: ${oneLine(what)}`));
  return out;
}

export function statusOf({ fleet, packages, sessions, attention, lastCycle, now } = {}) {
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError(`statusOf: now must be a time in milliseconds, got ${JSON.stringify(now)}`);
  if (!fleet || typeof fleet.id !== 'string') throw new TypeError('statusOf: fleet must be an entry of GET /api/fleets');
  if (!attention || !Array.isArray(attention.items) || !Array.isArray(attention.unread)) throw new TypeError('statusOf: attention must be what ui/src/attention.js gives, { items, unread }');

  // The reads, and each one that failed.
  const errors = [];
  const fail = e => { if (!errors.some(x => x.includes(e))) errors.push(e); };
  const unread = attention.unread.find(u => u && u.fleet === fleet.id);
  if (unread) fail(String(unread.error));
  let rows = null;
  if (failed(packages)) fail(`packages: ${packages.error}`);
  else if (!packages || !Array.isArray(packages.packages)) fail('packages: not read');
  else rows = packages.packages.filter(r => r && r.package !== false);
  let records = null;   // the session records, or null: not known here
  if (failed(sessions)) fail(`sessions: ${sessions.error}`);
  else if (sessions !== null && (!sessions || !Array.isArray(sessions.sessions))) fail('sessions: not read');
  else if (sessions !== null) records = sessions.sessions.filter(Boolean);
  if (failed(lastCycle)) fail(`cycles: ${lastCycle.error}`);

  const left = rows === null ? [] : rows.filter(r => !r.merged);
  const progress = rows === null || rows.length === 0 ? [] : [
    line('progress', `${rows.length - left.length} of ${rows.length} merged${left.length ? `; left: ${left.map(r => r.id).join(', ')}` : ''}`),
  ];
  const result = (state, whole, lines, forYou) => ({ state, headline: cut(whole), title: whole, lines, forYou });

  if (errors.length) {
    return result('unread', `Cannot be read: ${errors.join('; ')}`, [...progress, line('you', 'Not known whether anything is for you')], null);
  }

  const items = attention.items.filter(i => i && i.fleet === fleet.id);
  const latchItem = items.find(i => i.kind === 'latched');
  const latch = (sessions && sessions.latched) || (latchItem && latchItem.item && latchItem.item.latch) || (lastCycle && lastCycle.latched) || null;
  const latched = Boolean(latch) || Boolean(latchItem);
  const decisions = items.filter(i => i.kind !== 'latched' && i.level === 'warning');
  const merges = items.filter(i => i.kind === 'merge' && i.pr);
  // The live workers: the live session records, or for a fleet whose sessions
  // are not known here, its open packages labeled cell:active.
  const live = records === null
    ? left.filter(r => r.state === 'OPEN' && r.status === 'cell:active').map(r => ({ id: r.id, issue: r.issue }))
    : records.filter(s => s.alive === true);
  const claimed = new Set(items.filter(i => i.issue !== null && i.issue !== undefined).map(i => i.issue));
  const ci = left.filter(r => inCi(r) && !claimed.has(r.issue));
  const launching = latched ? [] : left.filter(r => r.launchable === true);

  let state, headline;
  if (latched) [state, headline] = ['stopped', `Stopped: ${latch && said(latch.reason) ? oneLine(latch.reason) : 'the fleet is latched'}`];
  else if (decisions.length && !live.length) [state, headline] = ['stuck', `Stuck on ${plural(decisions.length, 'decision')}`];
  else if (live.length) [state, headline] = ['running', `Running: ${plural(live.length, 'worker')}`];
  else if (ci.length) [state, headline] = ['ci', `Waiting for CI on ${prs(ci.map(r => r.pr.number))}`];
  else if (merges.length) [state, headline] = ['merge', `Waiting for you to merge ${prs(merges.map(i => i.pr.number))}`];
  else if (rows.length && !left.length) [state, headline] = ['done', 'Done: every package merged'];
  else if (launching.length) [state, headline] = ['idle', `Idle: ${launching.length} ${launching.length === 1 ? 'package launches' : 'packages launch'} at the next cycle`];
  else [state, headline] = ['idle', 'Idle: nothing can launch'];

  const body = [...progress];
  for (const item of decisions) body.push(...stuckLines(item));
  for (const r of left) {
    if (claimed.has(r.issue) || !Array.isArray(r.alarms)) continue;
    for (const a of r.alarms) {
      const cause = alarmCause(a);
      body.push(line('stuck', cause === null ? `${r.id} has an open alarm this page has no description for (${a.code})` : `${r.id} has an open alarm: ${cause}`));
    }
  }
  for (const s of live) {
    const start = typeof s.startedAt === 'string' ? Date.parse(s.startedAt) : NaN;
    const parts = [`${s.id ?? `#${s.issue}`} runs`];
    if (Number.isInteger(s.attempt)) parts.push(`attempt ${s.attempt}`);
    if (!Number.isNaN(start)) parts.push(ranFor(now - start));
    body.push(line('running', parts.join(', ')));
  }
  for (const r of left) {
    const waitsFor = (Array.isArray(r.deps) ? r.deps : []).filter(d => d && !d.merged).map(d => d.id ?? d.branch);
    if (waitsFor.length) body.push(line('waiting', `${r.id} waits for ${listed(waitsFor)}`));
  }
  for (const r of ci) body.push(line('next', `#${r.pr.number} is in CI`));
  for (const r of launching) body.push(line('next', `${r.id} launches at the next cycle`));

  const you = items.length ? line('you', `${items.length} for you`, { link: 'needs-you' }) : line('you', 'Nothing for you to do');
  const keep = MAX_LINES - 2;
  const lines = body.length + 1 > MAX_LINES ? [...body.slice(0, keep), moreLine(body.slice(keep)), you] : [...body, you];
  return result(state, headline, lines, items.length);
}
