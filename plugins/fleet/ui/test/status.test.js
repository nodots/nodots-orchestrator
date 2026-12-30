import { expect, test } from 'vitest';
import { attention } from '../src/attention.js';
import { statusOf, MAX_LINES, MAX_LINE_LENGTH } from '../src/status.js';
import programJ from './fixtures/status/program-j.json';

// The status of one fleet in a few plain lines (A0.6): each rule of
// ui/src/status.js, from the package rows, the session records, the newest
// cycle record and what A0.2 (ui/src/attention.js) lists for the operator.
// No React, no request, no model.

const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const ago = minutes => new Date(NOW - minutes * 60000).toISOString();

const FLEET = { id: 'f', peer: false, repo: 'acme/host', epic: 1, targets: ['acme/web'], workers: { a: 'local', x: 'external' } };
const config = (target = {}) => ({
  file: '/fixture/f.json', raw: {},
  loaded: { workers: { a: { mode: 'local' }, x: { mode: 'external' } }, targets: [{ repo: 'acme/web', defaultBranch: 'main', autoMerge: false, ...target }] },
});
const PASS = { state: 'SUCCESS', pass: 5, fail: 0, pending: 0 };
const RED = { state: 'FAILURE', pass: 4, fail: 1, pending: 0 };
const RUN = { state: 'PENDING', pass: 1, fail: 0, pending: 4 };
const pr = (ci, over = {}) => ({
  repo: 'acme/web', number: 9, head: 'a'.repeat(40), state: 'OPEN', isDraft: false, url: 'https://example.invalid/pr/9',
  base: 'main', ci, ready: true, ...over,
});
const STAMP = { suite: 's', sha: 'a'.repeat(40), current: true };
// A row in the shape GET /api/fleets/:id/packages returns (src/ui/model.js).
const row = (over = {}) => ({
  id: 'P1', issue: 1, title: 'P1 title', url: 'https://github.com/acme/host/issues/1', state: 'OPEN', status: 'cell:queued',
  worker: 'a', branch: 'feat/p1', dependsOn: [], problems: [], pr: null, stamp: STAMP, merged: false, session: false,
  lastActivity: { kind: 'label', text: 'labeled cell:queued', at: ago(5) }, alarms: [], package: true, deps: [], depsMerged: true, launchable: false, ...over,
});
const merged = (n, over = {}) => row({ id: `M${n}`, issue: 100 + n, title: `M${n} title`, branch: `feat/m${n}`, state: 'CLOSED', status: 'cell:merged', merged: true, ...over });
// A row that waits for others: deps is [[<id>, <merged>], ...].
const waiting = (over, deps) => row({
  status: 'cell:queued', depsMerged: deps.every(([, m]) => m),
  dependsOn: deps.map(([id]) => `feat/${id.toLowerCase()}`),
  deps: deps.map(([id, m]) => ({ branch: `feat/${id.toLowerCase()}`, id, issue: null, merged: m })),
  ...over,
});
const session = (over = {}) => ({ id: 'P1', issue: 1, worker: 'a', attempt: 1, status: 'closed', outcome: 'pr', pid: 1, startedAt: ago(60), alive: false, ...over });
const live = (over = {}) => session({ status: 'running', outcome: null, alive: true, ...over });
// An inbox item as GET /api/inbox lists it (src/ui/routes/inbox.js).
const inboxItem = (over = {}) => ({
  id: 'ask:P1-a', source: 'blocker', decisionId: 'P1-a', issue: 1, package: 'P1', title: 'P1 title', url: 'https://github.com/acme/host/issues/1',
  gate: false, since: ago(300), question: 'Which of the two?', recommendation: null, optionsParsed: true, recommended: null,
  options: [{ key: 'keep', label: 'Keep parked', steps: [{ kind: 'record' }], hold: true }],
  fleet: 'f', readOnly: false, raisedAt: ago(300), ...over,
});
const LATCHED = { at: ago(10), streak: 3, reason: '3 consecutive cycles without movement' };
const LATCH = inboxItem({
  id: 'latched', source: 'latch', decisionId: 'latched', issue: null, package: null, title: null, url: null, latch: LATCHED,
  question: 'The fleet is latched.', recommended: 'resume', raisedAt: ago(10),
  options: [{ key: 'resume', label: 'Resume', steps: [] }, { key: 'stay', label: 'Stay latched', steps: [], hold: true }],
});
const CYCLE = { cycleId: '20261227T115500Z-aaaa', at: ago(5), outcome: 'movement', alarms: [], latched: null };

// The status of one local fleet `f`: its rows, inbox items, session records
// (sessions) and the latch of its state. The attention input is what A0.2
// gives for the same reads. sessions that is not a list is the whole answer
// of the read (a failed one); over replaces an input of statusOf.
function input({ rows = [], items = [], sessions = [], latched = null, target = {}, lastCycle = CYCLE, ...over } = {}) {
  const packages = over.packages === undefined ? { fleet: 'f', packages: rows, edges: [] } : over.packages;
  const sess = Array.isArray(sessions) ? { sessions, latched, streak: 0 } : sessions;
  const att = attention({
    fleets: [FLEET],
    inbox: { items, fleets: [{ id: 'f', count: items.length, lock: null, error: null }] },
    packages: { f: packages },
    sessions: { f: sess },
    configs: { f: config(target) },
    blockers: { f: { blockers: [] } },
    now: NOW,
  });
  return { fleet: FLEET, packages, sessions: sess, attention: att, lastCycle, now: NOW, ...over };
}
const status = args => statusOf(input(args));
const texts = s => s.lines.map(l => l.text);
const ofKind = (s, kind) => s.lines.filter(l => l.kind === kind).map(l => l.text);
const last = s => s.lines[s.lines.length - 1];

// --- the headline: one case each, the first that holds ---

test('headline: a failed read is "Cannot be read", with the error', () => {
  const s = status({ rows: [row()], packages: { error: 'issue list for acme/host failed: HTTP 502' } });
  expect(s.state).toBe('unread');
  expect(s.headline).toBe('Cannot be read: packages: issue list for acme/host failed: HTTP 502');
});

test('headline: a failed read comes before every other headline', () => {
  const s = status({ rows: [row({ status: 'cell:active', session: true })], sessions: { error: 'state.json is not JSON' }, latched: LATCHED });
  expect(s.headline).toBe('Cannot be read: sessions: state.json is not JSON');
  expect(status({ lastCycle: { error: 'cycle record x.json is not JSON' } }).headline).toBe('Cannot be read: cycles: cycle record x.json is not JSON');
});

test('headline: a latched fleet is "Stopped", with the latch reason', () => {
  const s = status({ rows: [row()], items: [LATCH, inboxItem()], latched: LATCHED, sessions: [live()] });
  expect(s.state).toBe('stopped');
  expect(s.headline).toBe('Stopped: 3 consecutive cycles without movement');
});

test('headline: an open decision and no live worker is "Stuck on <n> decision(s)"', () => {
  const one = status({ rows: [row({ status: 'cell:blocked', session: true })], items: [inboxItem()], sessions: [session({ status: 'parked' })] });
  expect(one.state).toBe('stuck');
  expect(one.headline).toBe('Stuck on 1 decision');
  const two = status({
    rows: [row({ status: 'cell:blocked' }), row({ id: 'P2', issue: 2, title: 'P2 title', status: 'cell:blocked' })],
    items: [inboxItem(), inboxItem({ id: 'ask:P2-a', decisionId: 'P2-a', issue: 2, package: 'P2', title: 'P2 title' })],
  });
  expect(two.headline).toBe('Stuck on 2 decisions');
});

test('headline: a live worker is "Running: <n> worker(s)", open decision or not', () => {
  const rows = [row({ status: 'cell:active', session: true }), row({ id: 'P2', issue: 2, title: 'P2 title', status: 'cell:active', session: true })];
  const one = status({ rows, sessions: [live()] });
  expect(one.state).toBe('running');
  expect(one.headline).toBe('Running: 1 worker');
  expect(status({ rows, sessions: [live(), live({ id: 'P2', issue: 2 })] }).headline).toBe('Running: 2 workers');
  const decided = status({ rows, sessions: [live()], items: [inboxItem({ id: 'ask:P2-a', decisionId: 'P2-a', issue: 2, package: 'P2' })] });
  expect(decided.headline).toBe('Running: 1 worker');
});

test('headline: a PR whose checks run, and no worker, is "Waiting for CI on #<pr>"', () => {
  const s = status({ rows: [row({ status: 'cell:awaiting-review', pr: pr(RUN) })], sessions: [session()] });
  expect(s.state).toBe('ci');
  expect(s.headline).toBe('Waiting for CI on #9');
  const two = status({ rows: [
    row({ status: 'cell:awaiting-review', pr: pr(RUN) }),
    row({ id: 'P2', issue: 2, status: 'cell:awaiting-review', pr: pr(RUN, { number: 12 }) }),
  ] });
  expect(two.headline).toBe('Waiting for CI on #9 and 1 more');
});

test('headline: a green PR the operator merges is "Waiting for you to merge #<pr>"', () => {
  const s = status({ rows: [row({ status: 'cell:awaiting-review', pr: pr(PASS), lastActivity: { kind: 'pr', text: 'PR #9 opened', at: ago(600) } })], sessions: [session()] });
  expect(s.state).toBe('merge');
  expect(s.headline).toBe('Waiting for you to merge #9');
});

test('headline: every package merged is "Done"', () => {
  const s = status({ rows: [merged(1), merged(2)] });
  expect(s.state).toBe('done');
  expect(s.headline).toBe('Done: every package merged');
});

test('headline: nothing of the above is "Idle", and says whether a package can launch', () => {
  const none = status({ rows: [merged(1), waiting({ id: 'P2', issue: 2 }, [['P9', false]])] });
  expect(none.state).toBe('idle');
  expect(none.headline).toBe('Idle: nothing can launch');
  // A fleet with no package is not done.
  expect(status({ rows: [] }).headline).toBe('Idle: nothing can launch');
  // "nothing can launch" is never said of a fleet with a launchable package.
  expect(status({ rows: [row({ launchable: true })] }).headline).toBe('Idle: 1 package launches at the next cycle');
});

// --- the lines: one case per kind ---

test('line: progress counts the merged packages and names the rest', () => {
  const s = status({ rows: [merged(1), merged(2), row(), row({ id: 'P2', issue: 2 }), row({ id: 'note', issue: 3, package: false })] });
  expect(s.lines[0]).toEqual({ kind: 'progress', text: '2 of 4 merged; left: P1, P2', title: '2 of 4 merged; left: P1, P2' });
  expect(ofKind(status({ rows: [merged(1)] }), 'progress')).toEqual(['1 of 1 merged']);
  // Nothing to say with no package.
  expect(ofKind(status({ rows: [] }), 'progress')).toEqual([]);
});

test('line: a stuck package has its cause from the inbox item\'s question', () => {
  const s = status({ rows: [row({ status: 'cell:blocked' })], items: [inboxItem({ question: 'Rename the queue, or keep both names?' })] });
  expect(ofKind(s, 'stuck')).toEqual(['P1 is stuck: Rename the queue, or keep both names?']);
});

test('line: a stuck package has its cause from the alarm\'s detail, never a bare code', () => {
  const detail = 'P1 SCOPE.json names a branch that exists on origin with no worktree';
  const alarmItem = inboxItem({
    id: 'alarm:launch-claim#1', source: 'alarm', decisionId: 'P1 launch-claim', alarm: { code: 'launch-claim', detail, firstSeen: null },
    question: detail, recommended: 'hold', options: [{ key: 'hold', label: 'Hold the package', steps: [] }, { key: 'ack', label: 'Acknowledge', steps: [] }],
  });
  const fromInbox = status({ rows: [row({ alarms: [{ code: 'launch-claim', detail }] })], items: [alarmItem] });
  expect(ofKind(fromInbox, 'stuck')).toEqual([`P1 is stuck: ${detail}`]);
  // An alarm the inbox does not list (acknowledged): the row's own, once.
  const fromRow = status({ rows: [row({ alarms: [{ code: 'launch-claim', detail }] })] });
  expect(ofKind(fromRow, 'stuck')).toEqual([`P1 has an open alarm: ${detail}`]);
  // No detail: the meaning of the code, from the table of ui/src/alarm-codes.js.
  const noDetail = status({ rows: [row({ alarms: [{ code: 'launch-claim', detail: '' }] })] });
  expect(ofKind(noDetail, 'stuck')).toEqual(['P1 has an open alarm: The branch already exists on origin with no local worktree. Another worker (or account) owns it.']);
  // A code the table does not have, and no detail: said so in words.
  const unknown = status({ rows: [row({ alarms: [{ code: 'zz-new-code', detail: null }] })] });
  expect(ofKind(unknown, 'stuck')).toEqual(['P1 has an open alarm this page has no description for (zz-new-code)']);
});

test('line: a red PR, an unread BLOCKER.md and a stalled worker are stuck, with the reason A0.2 gives', () => {
  const s = status({ rows: [row({ status: 'cell:awaiting-review', pr: pr(RED) })], sessions: [session()] });
  expect(s.headline).toBe('Stuck on 1 decision');
  expect(ofKind(s, 'stuck')).toEqual(['P1 is stuck: 1 check failed, and no worker session is live']);
});

test('line: the recommended option, and who recommends it', () => {
  const options = [{ key: 'a', label: 'a: rename the queue', steps: [] }, { key: 'keep', label: 'Keep parked', steps: [], hold: true }];
  const worker = status({ rows: [row({ status: 'cell:blocked' })], items: [inboxItem({ recommended: 'a', recommendation: 'a: one name', options })] });
  expect(ofKind(worker, 'recommended')).toEqual(['The worker recommends for P1: a: rename the queue']);
  // The stuck line, then its recommendation.
  expect(worker.lines.map(l => l.kind)).toEqual(['progress', 'stuck', 'recommended', 'you']);
  // An item fleet makes (an alarm, a held package): fleet recommends.
  const held = status({ rows: [row({ status: null })], items: [inboxItem({
    id: 'held:1', source: 'held', decisionId: 'P1 hold', question: 'P1 is open without agent-ready.', recommended: 'ready',
    options: [{ key: 'ready', label: 'Add agent-ready now', steps: [] }, { key: 'hold', label: 'Keep held', steps: [], hold: true }],
  })] });
  expect(ofKind(held, 'recommended')).toEqual(['Fleet recommends for P1: Add agent-ready now']);
  // A recommendation that names no listed option: the worker's own words.
  const words = status({ rows: [row({ status: 'cell:blocked' })], items: [inboxItem({ recommended: null, recommendation: 'ask the owner of the schema' })] });
  expect(ofKind(words, 'recommended')).toEqual(['The worker recommends for P1: ask the owner of the schema']);
  // None: no line.
  expect(ofKind(status({ rows: [row({ status: 'cell:blocked' })], items: [inboxItem()] }), 'recommended')).toEqual([]);
});

test('line: each live worker, with its attempt and how long it has run', () => {
  const s = status({
    rows: [row({ status: 'cell:active', session: true }), row({ id: 'P2', issue: 2, status: 'cell:active', session: true })],
    sessions: [live({ attempt: 3, startedAt: ago(12) }), live({ id: 'P2', issue: 2, attempt: 1, startedAt: ago(135) }), session({ id: 'P3', issue: 3 })],
  });
  expect(ofKind(s, 'running')).toEqual(['P1 runs, attempt 3, 12 min', 'P2 runs, attempt 1, 2 h 15 min']);
  // A start that is not a date gives no time, never a made-up one.
  const noStart = status({ rows: [row({ status: 'cell:active', session: true })], sessions: [live({ attempt: 2, startedAt: null })] });
  expect(ofKind(noStart, 'running')).toEqual(['P1 runs, attempt 2']);
});

test('a peer, whose sessions are not known here: its cell:active packages are its workers', () => {
  const s = status({ rows: [row({ status: 'cell:active' }), row({ id: 'P2', issue: 2 })], sessions: null });
  expect(s.headline).toBe('Running: 1 worker');
  expect(ofKind(s, 'running')).toEqual(['P1 runs']);
  expect(last(s).text).toBe('Nothing for you to do');
});

test('line: each waiting package, with what it waits for, from dependsOn', () => {
  const s = status({ rows: [
    merged(1),
    row({ id: 'P1', issue: 1, status: 'cell:active' }),
    waiting({ id: 'P2', issue: 2 }, [['M1', true], ['P1', false]]),
    waiting({ id: 'P3', issue: 3 }, [['P1', false], ['P2', false], ['P8', false]]),
    // A dependsOn branch that names no package of the epic: its branch.
    row({ id: 'P4', issue: 4, dependsOn: ['feat/elsewhere'], deps: [{ branch: 'feat/elsewhere', id: null, issue: null, merged: false }], depsMerged: false }),
  ] });
  expect(ofKind(s, 'waiting')).toEqual(['P2 waits for P1', 'P3 waits for P1, P2 and P8', 'P4 waits for feat/elsewhere']);
});

test('line: what happens next with no action: a PR in CI, a package that launches', () => {
  const s = status({
    rows: [row({ status: 'cell:awaiting-review', pr: pr(RUN, { number: 583 }) }), row({ id: 'P2', issue: 2, launchable: true })],
    sessions: [session()],
  });
  expect(ofKind(s, 'next')).toEqual(['#583 is in CI', 'P2 launches at the next cycle']);
  // A latched fleet runs no cycle: nothing launches.
  const stopped = status({ rows: [row({ launchable: true })], items: [LATCH], latched: LATCHED });
  expect(ofKind(stopped, 'next')).toEqual([]);
});

test('line: the last line is always what is the operator\'s to do, and links to Needs you', () => {
  const none = status({ rows: [row({ status: 'cell:active', session: true })], sessions: [live()] });
  expect(last(none)).toEqual({ kind: 'you', text: 'Nothing for you to do', title: 'Nothing for you to do' });
  expect(none.forYou).toBe(0);
  const some = status({
    rows: [row({ status: 'cell:blocked' }), row({ id: 'P2', issue: 2, status: 'cell:awaiting-review', pr: pr(PASS), lastActivity: { kind: 'pr', text: 'PR #9 opened', at: ago(600) } })],
    items: [inboxItem()], sessions: [session({ id: 'P2', issue: 2 })],
  });
  expect(last(some)).toEqual({ kind: 'you', text: '2 for you', title: '2 for you', link: 'needs-you' });
  expect(some.forYou).toBe(2);
});

test('the lines come in the order: progress, stuck and recommended, running, waiting, next, you', () => {
  const s = status({
    rows: [
      merged(1),
      row({ id: 'P1', issue: 1, status: 'cell:blocked' }),
      row({ id: 'P2', issue: 2, status: 'cell:active', session: true }),
      waiting({ id: 'P3', issue: 3 }, [['P1', false]]),
      row({ id: 'P4', issue: 4, launchable: true }),
    ],
    items: [inboxItem({ recommended: 'a', options: [{ key: 'a', label: 'a: do it', steps: [] }] })],
    sessions: [live({ id: 'P2', issue: 2, attempt: 1, startedAt: ago(3) })],
  });
  expect(texts(s)).toEqual([
    '1 of 5 merged; left: P1, P2, P3, P4',
    'P1 is stuck: Which of the two?',
    'The worker recommends for P1: a: do it',
    'P2 runs, attempt 1, 3 min',
    'P3 waits for P1',
    'P4 launches at the next cycle',
    '1 for you',
  ]);
});

// --- the form of a line ---

test('a line is at most 160 characters, cut at a word, with the whole text in its title', () => {
  const question = `Which name does the queue keep: ${'the longer of the two names '.repeat(8)}or neither?`;
  const s = status({ rows: [row({ status: 'cell:blocked' })], items: [inboxItem({ question })] });
  const [line] = s.lines.filter(l => l.kind === 'stuck');
  expect(line.title).toBe(`P1 is stuck: ${question}`);
  expect(line.text.length).toBeLessThanOrEqual(MAX_LINE_LENGTH);
  expect(MAX_LINE_LENGTH).toBe(160);
  expect(line.text.endsWith('…')).toBe(true);
  // Cut at a word: what is kept is whole words of the text.
  const kept = line.text.slice(0, -1);
  expect(line.title.startsWith(`${kept} `)).toBe(true);
  // A text of several lines is one line.
  const multi = status({ rows: [row({ status: 'cell:blocked' })], items: [inboxItem({ question: 'First part,\n  second part?' })] });
  expect(ofKind(multi, 'stuck')).toEqual(['P1 is stuck: First part, second part?']);
  // A headline is cut the same way.
  const long = status({ packages: { error: 'x '.repeat(200).trim() } });
  expect(long.headline.length).toBeLessThanOrEqual(160);
  expect(long.title).toBe(`Cannot be read: packages: ${'x '.repeat(200).trim()}`);
});

test('at most eight lines per fleet; the rest are counted by kind', () => {
  const rows = [row({ id: 'P0', issue: 50, status: 'cell:active' })];
  for (let n = 1; n <= 9; n++) rows.push(waiting({ id: `W${n}`, issue: n }, [['P0', false]]));
  const s = status({ rows });
  expect(MAX_LINES).toBe(8);
  expect(s.lines).toHaveLength(8);
  expect(texts(s).slice(0, 6)).toEqual(['0 of 10 merged; left: P0, W1, W2, W3, W4, W5, W6, W7, W8, W9', 'W1 waits for P0', 'W2 waits for P0', 'W3 waits for P0', 'W4 waits for P0', 'W5 waits for P0']);
  expect(s.lines[6]).toEqual({ kind: 'more', text: 'and 4 more waiting', title: 'and 4 more waiting' });
  expect(last(s).text).toBe('Nothing for you to do');
  // Exactly eight is not cut.
  const eight = status({ rows: rows.slice(0, 7) });
  expect(eight.lines).toHaveLength(8);
  expect(ofKind(eight, 'more')).toEqual([]);
  const other = status({ rows: [...rows.slice(0, 6), row({ id: 'L1', issue: 61, launchable: true }), row({ id: 'L2', issue: 62, launchable: true })] });
  expect(ofKind(other, 'more')).toEqual(['and 2 more coming next']);
  // The rest of more than one kind: each is counted.
  expect(status({ rows: [...rows.slice(0, 7), row({ id: 'L1', issue: 61, launchable: true })] }).lines[6].text).toBe('and 2 more: 1 waiting, 1 coming next');
});

// --- program J, 2026-12-30 18:58Z ---

function programJInput() {
  const now = Date.parse(programJ.now);
  const id = programJ.fleets[0].id;
  const att = attention({ fleets: programJ.fleets, inbox: programJ.inbox, packages: programJ.packages, sessions: programJ.sessions, configs: programJ.configs, blockers: programJ.blockers, now });
  return { fleet: programJ.fleets[0], packages: programJ.packages[id], sessions: programJ.sessions[id], attention: att, lastCycle: programJ.lastCycle, now };
}

test('program J on 2026-12-30 18:58Z: stuck on one decision, with the progress, the question, the recommendation and what waits', () => {
  const s = statusOf(programJInput());
  expect(s.headline).toBe('Stuck on 1 decision');
  expect(texts(s)).toEqual([
    '10 of 12 merged; left: J0.10, JV0',
    'J0.10 is stuck: PR #583 is red on gate-gv0.spec.js:195, a spec outside this lane, which expects P1.8\'s Blocked card to be an alarm; it is an ask. Which changes?',
    'The worker recommends for J0.10: a: widen the lane to gate-gv0.spec.js and expect ask',
    'JV0 waits for J0.10',
    '1 for you',
  ]);
  for (const l of s.lines) expect(l.text).toBe(l.title);
  expect(last(s).link).toBe('needs-you');
});

// --- negative ---

test('a failed read never gives "Nothing for you to do"', () => {
  const failures = [
    { packages: { error: 'HTTP 502' } },
    { sessions: { error: 'state.json is not JSON' } },
    { lastCycle: { error: 'not JSON' } },
    // The inbox of the fleet was not read: A0.2 lists the fleet as unread.
    { attention: { items: [], unread: [{ fleet: 'f', error: 'inbox: HTTP 500' }] } },
  ];
  for (const over of failures) {
    const s = status({ rows: [merged(1), row()], ...over });
    expect(s.state).toBe('unread');
    expect(s.forYou).toBe(null);
    expect(texts(s)).not.toContain('Nothing for you to do');
    expect(last(s)).toEqual({ kind: 'you', text: 'Not known whether anything is for you', title: 'Not known whether anything is for you' });
    expect(JSON.stringify(s)).not.toMatch(/Nothing for you/);
  }
  expect(status({ attention: { items: [], unread: [{ fleet: 'f', error: 'inbox: HTTP 500' }] } }).headline).toBe('Cannot be read: inbox: HTTP 500');
  // The rows that were read still give the progress.
  expect(texts(status({ rows: [merged(1), row()], sessions: { error: 'x' } }))).toEqual(['1 of 2 merged; left: P1', 'Not known whether anything is for you']);
});

test('no line holds an alarm code with no meaning beside it', () => {
  const codes = ['launch-claim', 'launch-ci-stale', 'escalation-cap', 'zz-new-code'];
  for (const code of codes) {
    for (const detail of ['', null, undefined, code, 'the detail of the alarm']) {
      const s = status({ rows: [row({ alarms: [{ code, detail }] })] });
      for (const l of s.lines) {
        // The code alone, or the code after the subject with nothing else.
        expect(l.text.trim()).not.toBe(code);
        expect(l.text).not.toMatch(new RegExp(`: ${code}$`));
        if (l.text.includes(code)) expect(l.text.replace(code, '').replace(/[^A-Za-z]/g, ' ').trim().split(/\s+/).length).toBeGreaterThan(4);
      }
      expect(ofKind(s, 'stuck')).toHaveLength(1);
    }
  }
});

// --- the same state gives the same words ---

test('the same input gives the same output twice, and the input is not changed', () => {
  const a = programJInput();
  const before = JSON.stringify(a);
  const first = statusOf(a);
  const second = statusOf(a);
  expect(second).toEqual(first);
  expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  expect(JSON.stringify(a)).toBe(before);
  // No clock but the now it is given.
  expect(statusOf(programJInput())).toEqual(first);
});

test('an input that is not a read at all is refused, never read as an empty fleet', () => {
  expect(() => statusOf({ ...input(), now: undefined })).toThrow(/now/);
  expect(() => statusOf({ ...input(), fleet: null })).toThrow(/fleet/);
  expect(() => statusOf({ ...input(), attention: undefined })).toThrow(/attention/);
});
