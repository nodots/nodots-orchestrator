'use strict';

/*
 * One pass: lock → decide → sync → promote → assign → reap → refused → verify → review → rework → merge → ready → launch → epic → journal → report → unlock.
 * journal appends raised and cleared to <stateDir>/events.jsonl for the exceptions that are open (journalExceptions, J0.7).
 * refused re-dispatches a parked package whose refused commands are all approved (refusalStage, F0.9).
 * epic edits the epic body in fleet-owned places only (epicStage, epic #460 T-D1).
 * decide runs only under decisionPolicy "recommended" (decideStage, F0.7).
 * verify runs only for targets with `verify` (src/verify.js); review only
 * with `reviewers` configured, or a review still in flight (src/review.js);
 * merge only for targets with `autoMerge` (src/merge.js); ready only with
 * `readyForReview` (src/ready.js). With `coordinators`
 * set, a package whose coordinator labels came from another account is held
 * out of every step after sync (src/provenance.js).
 *
 * Every step reads the tracker fresh; the only local memory is the session
 * table, the dispatch history and the no-movement streak. A failure in sync
 * or assign aborts before anything is launched: labels derived from partial
 * state are wrong, and a launch on top of them compounds it.
 *
 * Dry run (the default) runs the same code with every write disabled: the
 * scripts in dry-run mode, promotion and assignment computed but not applied,
 * launches described but not made, sessions classified but not persisted.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Store } = require('./store');
const { Tracker } = require('./tracker');
const scripts = require('./scripts');
const { promote } = require('./promote');
const scope = require('./scope');
const launchMod = require('./launch');
const reapMod = require('./reap');
const report = require('./report');
const verifyMod = require('./verify');
const reviewMod = require('./review');
const reworkMod = require('./rework');
const redCiMod = require('./red-ci');
const mergeMod = require('./merge');
const provenance = require('./provenance');
const progress = require('./progress');
const readyMod = require('./ready');
const notifyMod = require('./notify');
const { requireReviewers, requireFleetCoordinator } = require('./config');
const epicBody = require('./epic-body');
const unblockMod = require('./unblock');
const { parseBlocker } = require('./blocker-parse');
const journal = require('./journal');
const { entryOf } = require('./alarm-catalog');

// GitHub's limit on an issue body; a longer one is not sent (T-D5).
const EPIC_BODY_MAX = 65536;

const EXIT ={ ok: 0, labelWriteFailed: 1, usage: 64, missingBinary: 69, internal: 70, truncated: 75, latched: 78, locked: 79, closed: 80 };

function cycleId() { return `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${crypto.randomBytes(2).toString('hex')}`; }

// awaitingLab and verifying exist only for a config with a verify target, and
// awaitingReviewer and reviewing only for one with reviewers, so every other
// config's report renders as it did before those stages.
function counts(issues, syncState, live, cfg, verifying = 0, reviewing = 0) {
  const labelOf = i => (i.labels || []).find(l => l.startsWith('cell:')) || null;
  const open = issues.filter(i => String(i.state).toUpperCase() === 'OPEN');
  const n = l => open.filter(i => labelOf(i) === l).length;
  const merged = issues.filter(i => labelOf(i) === 'cell:merged').length;
  const inFlight = n('cell:active') + open.filter(i => labelOf(i) === 'cell:queued' && (i.labels || []).some(l => l.startsWith('worker:'))).length;
  const c = { open: open.length, queued: n('cell:queued'), active: n('cell:active'), awaitingReview: n('cell:awaiting-review'), blocked: n('cell:blocked'), merged, live: live.length, wipCap: cfg.wipCap, wipFree: Math.max(0, cfg.wipCap - inFlight) };
  if ((cfg.targets || []).some(t => t.verify)) { c.awaitingLab = n('cell:awaiting-lab'); c.verifying = verifying; }
  if ((cfg.reviewers || []).length) { c.awaitingReviewer = n('cell:awaiting-reviewer'); c.reviewing = reviewing; }
  return c;
}

// The ready-for-review stage. For each target, the open PRs against its base
// ref (launch.js baseBranch) are classified (ready.js) with the branches of
// this machine's live sessions, the PRs whose package is held, and the
// target's review records; the label goes on a ready PR without it and comes
// off any other that has it. Records r.ready = [{ target, pr, ready, state,
// change }], change one of none, added, removed, would-add, would-remove,
// failed. Returns the exit it calls for: labelWriteFailed when a write failed.
const READY_LABEL = 'ready-for-review';
function readyStage({ cfg, state, apply, tracker, synced, issues, live, held, alarm, r }) {
  r.ready = [];
  let exit = EXIT.ok;
  const stamp = require(path.join(cfg.scriptsDir, 'stamp.js'));
  const liveBranches = live.map(l => (state.sessions[l.issue] || {}).branch).filter(Boolean);
  const heldIssues = new Set(held);
  const issueOf = new Map(issues.map(i => [i.number, i]));
  for (const t of cfg.targets) {
    const base = launchMod.baseBranch(t);
    const list = tracker.listOpenPullsForReview(t.repo, base);
    if (!list.ok) { alarm('ready-list-failed', `${t.repo}@${base}: ${list.error}; no ready-for-review label changed there`); continue; }
    // A package is held when this cycle has held it so far (provenance, the
    // progress check on an external worker), it has no agent-ready, it has
    // been re-dispatched maxEscalations times, or its session waits in retry
    // on a hold a person clears (a held progress check, a removed label): the
    // launch stage below re-checks that hold every cycle, after this stage. A
    // retry for capacity (wip-cap), a failed launch or a latch is not a hold
    // on the package: fleet sends the worker once it can.
    const heldPrs = new Set();
    for (const si of synced.values()) {
      if (!si.pr || si.repo !== t.repo) continue;
      const iss = issueOf.get(si.number);
      const id = scope.packageId(si.title);
      const escalations = Math.max(0, ((id && state.dispatches[id]) || []).length - 1);
      const s = state.sessions[si.number];
      const retryHeld = Boolean(s && s.status === 'retry' && s.retry && s.retry.why && !/^(wip-cap$|launch-|latched)/.test(s.retry.why));
      if (heldIssues.has(si.number) || (iss && !iss.labels.includes('agent-ready')) || escalations >= cfg.maxEscalations || retryHeld) heldPrs.add(si.pr.number);
    }
    const records = (state.review && state.review[t.repo] && state.review[t.repo].failed) || {};
    const rows = readyMod.classify({ prs: list.pulls, live: liveBranches, held: heldPrs, records, stamp });
    for (const row of rows) {
      const p = list.pulls.find(x => x.number === row.number);
      const has = (p.labels || []).includes(READY_LABEL);
      const add = row.ready && !has;
      const remove = !row.ready && has;
      let change = add ? 'would-add' : remove ? 'would-remove' : 'none';
      if (apply && (add || remove)) {
        const w = add ? tracker.addPrLabel(t.repo, row.number, READY_LABEL) : tracker.removePrLabel(t.repo, row.number, READY_LABEL);
        if (w.ok) change = add ? 'added' : 'removed';
        else {
          change = 'failed';
          alarm('ready-label-write-failed', `${add ? 'adding' : 'removing'} ${READY_LABEL} on ${t.repo}#${row.number} failed: ${String(w.error).split('\n')[0]}; retried next cycle`);
          exit = EXIT.labelWriteFailed;
        }
      }
      r.ready.push({ target: t.repo, pr: row.number, ready: row.ready, state: row.state, change });
    }
  }
  return exit;
}

// The progress queue after this cycle (epic #460 T-D5): what state.epicPending
// held, then each state.resumes entry not queued before (key resume@<at>), then
// this cycle's line: its report.summarize text on movement, its latch reason
// when it latched. No line for an alarm or exhaustion cycle. A key already
// queued is not queued twice. The caller keeps the result only under --apply.
// A cycle with policy decisions (r.decided) queues its line as well.
function epicQueue(state, r) {
  const pending = (state.epicPending || []).slice();
  const add = line => { if (!pending.some(p => p.key === line.key)) pending.push(line); };
  const resumes = state.resumes || [];
  for (const x of resumes.slice(state.epicResumesQueued || 0)) add({ key: `resume@${x.at}`, at: x.at, text: `resumed: ${x.reason}` });
  // A cycle that moved, or that the decision policy decided in (r.decided).
  if (r.outcome === 'movement' || (r.decided && r.decided.length)) add({ key: r.cycleId, at: r.at, text: report.summarize(r) });
  else if (state.latched && state.latched.at === r.at) add({ key: r.cycleId, at: r.at, text: state.latched.reason });
  return { pending, resumesQueued: resumes.length };
}

// The epic stage (epic #460 T-D1 to T-D7): the fleet-owned places of the epic
// body brought up to date by epic-body.js, from the body the cycle read at its
// start (first). No change, no call. Otherwise, under --apply, the body is read
// again: a mismatch notes epic-body-raced and edits nothing; a match edits. A
// failed read, render or edit, or a body over EPIC_BODY_MAX, raises
// epic-edit-failed naming which. The pending lines leave state.epicPending
// only once they are in the region: after a successful edit, or when the
// region already holds them. A dry run reads, renders and writes nothing.
// Returns { changes, notes, edited }.
function epicStage({ cfg, apply, tracker, store, state, first, merged, pending, alarm }) {
  const out = { changes: [], notes: [], edited: false };
  const fail = (what, detail) => {
    alarm('epic-edit-failed', `epic #${cfg.epic}: ${what}: ${detail}; nothing was written, and the pending progress lines are kept for the next cycle`);
    return out;
  };
  if (!first || !first.ok) return fail('read failed', first ? first.error : 'not read');
  const before = first.issue.body || '';
  let next;
  try { next = epicBody.apply(before, { merged, progress: pending, config: cfg }); }
  catch (e) { return fail('render failed', e.message); }
  out.changes = next.changes; out.notes = next.notes.slice();
  const written = () => {
    if (!apply || next.notes.some(n => n.endsWith(':progress'))) return;
    const keys = new Set(pending.map(p => p.key));
    state.epicPending = (state.epicPending || []).filter(p => !keys.has(p.key));
    store.save(state);
  };
  if (!next.changes.length) { written(); return out; }
  if (next.body.length > EPIC_BODY_MAX) return fail('body too long', `${next.body.length} characters, over ${EPIC_BODY_MAX}; not sent`);
  if (!apply) return out;
  const again = tracker.viewIssue(cfg.repo, cfg.epic);
  if (!again.ok) return fail('re-read failed', again.error);
  if ((again.issue.body || '') !== before) { out.notes.push('epic-body-raced'); return out; }
  const w = tracker.editIssueBody(cfg.repo, cfg.epic, next.body);
  if (!w.ok) return fail('edit failed', String(w.error).split('\n')[0]);
  out.edited = true;
  written();
  return out;
}

// The decide stage (F0.7, #486), under decisionPolicy "recommended" on a full
// cycle: the blocked items (unblock.list, on the cycle's in-memory state), and
// for each whose policy verdict is apply, its recommended option applied through
// unblock.applyPlan, recorded "<id> decided (policy recommended, <date>)". The
// asks and alarms first, the latch last: the latch is resumed only when no item
// of a parked session (an ask, or an unpark) is left undecided; otherwise it
// stays and r.decideNotes says why. Each attempt, applied or failed, counts in
// state.policyDecisions[<package, or the item id>] toward the cap. A failed
// step stops that item and raises decision-policy-failed; the stage goes on.
// Records r.decided = [{ id, issue, package, option, label, class }] and
// r.decideNotes. A dry run lists the would-be decisions and changes nothing.
// Under --apply each decision is journaled around its plan
// (unblock.applyJournaled, J0.8): answered by "policy recommended", then
// applied or failed; a journal write that throws goes to r.journalError.
// Returns whether the state changed.
function decideStage({ cfg, apply, state, store, tracker, alarm, r }) {
  r.decided = [];
  r.decideNotes = [];
  let items;
  try { ({ items } = unblockMod.list(cfg, { store, tracker, state })); }
  catch (e) {
    if (e.code !== 'EREAD') throw e;
    alarm('decision-policy-failed', `the blocked items cannot be read: ${e.message}; nothing was decided`);
    return false;
  }
  const counts = { ...(state.policyDecisions || {}) };
  let changed = false;
  // decide(item) -> "applied" | "failed" | the verdict that kept it.
  const decide = it => {
    const verdict = unblockMod.policyVerdict(cfg, it, counts);
    if (verdict !== 'apply') {
      if (/^stay \(cap /.test(verdict)) r.decideNotes.push(`${it.id} stays for a person: ${verdict}`);
      return verdict;
    }
    let p;
    try { p = unblockMod.plan(cfg, it, it.recommended, unblockMod.POLICY_DECIDER, { tracker, by: unblockMod.POLICY_DECIDER }); }
    catch (e) {
      if (e.code !== 'EUSAGE' && e.code !== 'EREAD') throw e;
      alarm('decision-policy-failed', `${it.id}: no plan for option ${it.recommended}: ${e.message}; nothing ran`, it.issue === null ? undefined : it.issue);
      return 'failed';
    }
    const key = it.package || it.id;
    counts[key] = (counts[key] || 0) + 1;
    const row = { id: it.id, issue: it.issue, package: it.package, option: it.recommended, label: p.option.label, class: it.class };
    if (!apply) { r.decided.push(row); return 'applied'; }
    const out = unblockMod.applyJournaled(cfg, it, p, { state, tracker, configFile: null, cycleId: r.cycleId });
    if (out.journalError && !r.journalError) r.journalError = out.journalError;
    state.policyDecisions = { ...counts };
    changed = true;
    if (!out.ok) {
      alarm('decision-policy-failed', out.summary, it.issue === null ? undefined : it.issue);
      return 'failed';
    }
    r.decided.push(row);
    return 'applied';
  };
  const latch = items.find(it => it.source === 'latch') || null;
  const left = [];
  for (const it of items) {
    if (it === latch) continue;
    const v = decide(it);
    if (v !== 'applied' && it.source === 'blocker') left.push(`${it.id} is undecided (${v})`);
  }
  if (latch) {
    if (left.length) r.decideNotes.push(`latched stays: ${left.join('; ')}`);
    else {
      const v = decide(latch);
      if (v !== 'applied' && v !== 'failed') r.decideNotes.push(`latched stays: ${v}`);
    }
  }
  return changed;
}

// The refusal stage (F0.9, #490), after reap. Each refused command a session
// reaped this cycle recorded (session.refused, F0.8) is a row of r.refused:
// { id, issue, command, rule, status }, status approved (rule: the allow rule
// that approves it) or asked (rule: the rule `fleet unblock` asks for), or
// refused for a session that is not parked. Then each parked session whose
// refusals are all approved (unblock.refusalApproval), and whose BLOCKER.md
// has Class: allow-rule or no ask, is unblocked through unblock.applyPlan:
// record "<id> refused decided (fleet, <date>): refused commands approved:
// <rules>.", unpark, and rework when a PR is open. Once per rule per package
// (state.refusalRedispatch): a session reaped this cycle refused again on a
// rule it was re-dispatched on stays parked and raises refusal-repeat. A
// failed step raises refusal-redispatch-failed. Without a PR, the session is
// closed and an unpark request returned, so this cycle's launch stage
// re-dispatches it; with one, the rework line does. A dry run lists, applies
// nothing. Under --apply the re-dispatch is journaled around its plan
// (unblock.applyJournaled, J0.8): answered by "fleet", then applied or failed;
// a journal write that throws goes to r.journalError. Returns the requests.
function refusalStage({ cfg, apply, state, tracker, pulls, reaped, alarm, r }) {
  r.refused = [];
  const requests = [];
  const reapedNow = new Set(reaped.map(x => x.issue));
  for (const s of Object.values(state.sessions)) {
    if (!Array.isArray(s.refused) || !s.refused.length) continue;
    const judged = unblockMod.refusalsOf(cfg, state, s);
    const parked = s.status === 'parked';
    if (reapedNow.has(s.issue)) {
      for (const x of judged) r.refused.push({ id: s.id, issue: s.issue, command: x.command, rule: x.approved ? x.by : x.rule, status: x.approved ? 'approved' : parked ? 'asked' : 'refused' });
    }
    if (!parked || !judged.every(x => x.approved)) continue;
    const file = unblockMod.readBlocker(s);
    if (!file) continue;
    const b = parseBlocker(file.text);
    if (unblockMod.blockerClass(b.fields.class) !== 'allow-rule' && b.asks.length) continue;
    const rules = [...new Set(judged.map(x => x.by))];
    const done = (state.refusalRedispatch || {})[s.id] || [];
    const again = rules.filter(x => done.includes(x));
    if (again.length) {
      if (reapedNow.has(s.issue)) alarm('refusal-repeat', `${s.id} was refused ${judged.map(x => `\`${x.command}\``).join(', ')} again after a re-dispatch on ${again.join(', ')}; it stays parked for a person`, s.issue);
      continue;
    }
    const pr = pulls.filter(p => p.headRefName === s.branch && String(p.state).toUpperCase() === 'OPEN')
      .reduce((best, p) => (!best || p.number > best.number ? p : best), null);
    const label = `refused commands approved: ${rules.join(', ')}`;
    const item = {
      id: `refused:${s.id}`, source: 'blocker', issue: s.issue, package: s.id, decisionId: `${s.id} refused`,
      blocker: { path: file.path }, pr: pr ? { repo: pr.repo, number: pr.number } : null,
      options: [{ key: 'redispatch', label, steps: [{ kind: 'record' }, { kind: 'unpark' }, ...(pr ? [{ kind: 'rework' }] : [])] }],
    };
    let p;
    try { p = unblockMod.plan(cfg, item, 'redispatch', '', { tracker, by: unblockMod.REFUSAL_DECIDER }); }
    catch (e) {
      if (e.code !== 'EUSAGE' && e.code !== 'EREAD') throw e;
      alarm('refusal-redispatch-failed', `${item.id}: no plan: ${e.message}; nothing ran`, s.issue);
      continue;
    }
    if (!apply) continue;
    const out = unblockMod.applyJournaled(cfg, item, p, { state, tracker, configFile: null, cycleId: r.cycleId });
    if (out.journalError && !r.journalError) r.journalError = out.journalError;
    if (!out.ok) { alarm('refusal-redispatch-failed', out.summary, s.issue); continue; }
    state.refusalRedispatch = { ...(state.refusalRedispatch || {}), [s.id]: [...done, ...rules] };
    const at = new Date().toISOString();
    if (pr) { s.status = 'closed'; s.outcome = 'pr'; s.endedAt = at; continue; }
    s.status = 'closed'; s.outcome = 'unparked'; s.endedAt = at;
    requests.push({ session: s, next: 'unpark', reason: label });
  }
  return requests;
}

// A journal line holds at most journal.MAX_LINE_BYTES bytes; a detail is clipped
// to this many characters, which is under that limit however it encodes.
const JOURNAL_DETAIL_MAX = 1000;

// exceptionsOf(report, state, packageOf) -> Map(key -> { issue, package, detail }):
// the exceptions that are open now (J0.7), read from the report and the state
// alone, with no tracker read:
//   alarm:<code>#<issue>, or alarm:<code> for an alarm with no issue: each
//     alarm whose catalog entry has queue: true, except latched; one key per
//     code and issue, with the first such alarm's detail;
//   parked:<issue>: each session with status parked;
//   latched: state.latched is set.
// package is the session's id, else packageOf(issue) when given.
function exceptionsOf(report, state, packageOf = () => null) {
  const out = new Map();
  const sessions = (state && state.sessions) || {};
  const pkg = issue => (sessions[issue] && sessions[issue].id) || packageOf(issue) || undefined;
  for (const a of (report && report.alarms) || []) {
    if (a.code === 'latched' || !entryOf(a.code).queue) continue;
    const has = a.issue !== undefined && a.issue !== null;
    const key = has ? `alarm:${a.code}#${a.issue}` : `alarm:${a.code}`;
    if (!out.has(key)) out.set(key, { issue: has ? a.issue : undefined, package: has ? pkg(a.issue) : undefined, detail: a.detail });
  }
  for (const s of Object.values(sessions)) {
    if (s.status !== 'parked') continue;
    out.set(`parked:${s.issue}`, { issue: s.issue, package: s.id || undefined, detail: `${s.id || `#${s.issue}`} is parked` });
  }
  if (state && state.latched) out.set('latched', { issue: undefined, package: undefined, detail: state.latched.reason });
  return out;
}

// journalExceptions({ cfg, state, r, full, packageOf }) -> true when
// state.openExceptions changed (the caller saves the state).
// A key that is open and not in state.openExceptions: `raised` is appended to
// the journal (src/journal.js) and the key added with the event's time. In a
// full cycle, a key in the map that is not open now: `cleared` is appended and
// the key removed. A cycle that is not full (an early return, a `fleet launch`
// cycle) did not evaluate every exception, so it only adds. The map changes
// only after the line is written. A write that throws stops here: the message
// goes to r.journalError (the first of the cycle is kept: a policy stage may
// have set it, J0.8), the cycle goes on, and the keys not written are tried
// again by the next cycle.
function journalExceptions({ cfg, state, r, full, packageOf = () => null }) {
  const open = exceptionsOf(r, state, packageOf);
  const map = { ...(state.openExceptions || {}) };
  let changed = false;
  const event = (type, key, x) => journal.append(cfg.stateDir, {
    type, key, issue: x.issue, package: x.package, cycleId: r.cycleId,
    detail: x.detail === undefined || x.detail === null ? undefined : String(x.detail).slice(0, JOURNAL_DETAIL_MAX),
  });
  // The issue of a key that is no longer open, read back from the key.
  const issueOf = key => { const m = /^(?:alarm:[^#]+#|parked:)(\d+)$/.exec(key); return m ? Number(m[1]) : undefined; };
  try {
    for (const [key, x] of open) {
      if (Object.hasOwn(map, key)) continue;
      map[key] = event('raised', key, x).at;
      state.openExceptions = { ...map }; changed = true;
    }
    if (full) {
      for (const key of Object.keys(map)) {
        if (open.has(key)) continue;
        const issue = issueOf(key);
        const session = issue === undefined ? null : (state.sessions || {})[issue];
        event('cleared', key, { issue, package: issue === undefined ? undefined : (session && session.id) || packageOf(issue) || undefined });
        delete map[key];
        state.openExceptions = { ...map }; changed = true;
      }
    }
  } catch (e) {
    if (!r.journalError) r.journalError = e.message;
  }
  return changed;
}

// The decisions a re-dispatched worker is told (J0.9): an answer to an ask, to
// an unpark and to a refusal. An `acknowledged` event (a hold) and an answer
// to an alarm: or held: item are the operator's, not the worker's.
const DECISION_KEY = /^(?:ask|unpark|refused):/;
// The clips, in characters, each with its ellipsis counted: one decision's
// note, and the decisions' text as a whole.
const DECISION_NOTE_MAX = 600;
const DECISION_TEXT_MAX = 2400;
const clipTo = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = v => String(v).replace(/\s+/g, ' ').trim();

// launchReason(cfg, q, r) -> the reason a launch request is launched with, and
// its dispatch recorded with. A request with no `from` (a first dispatch) has
// q.reason. A re-dispatch has q.reason, then what was decided since the
// previous session started: the journal's `answered` events (src/journal.js)
// for the package's issue, at or after q.from.startedAt, whose key matches
// DECISION_KEY, oldest first:
//
//   <reason>. Decided since your last attempt: <key>: <label>[ — <note>] (<by>, <date>); ...
//
// With none, q.reason as it is. The launch replaces the session record, so the
// next re-dispatch reads from the new session's start: a decision is told
// once. q.reason and session.retry.reason are not changed: the cycle compares
// the first, and a held request's is replayed each cycle (src/reap.js). A
// journal that cannot be read never stops a launch: the message goes to
// r.journalError (the first of the cycle is kept) and the reason is q.reason.
function launchReason(cfg, q, r) {
  const s = q.from;
  if (!s || !s.startedAt) return q.reason;
  let events;
  try { ({ events } = journal.read(cfg.stateDir, { issue: s.issue, since: s.startedAt })); }
  catch (e) {
    if (!r.journalError) r.journalError = e.message;
    return q.reason;
  }
  const told = events.filter(e => e.type === 'answered' && typeof e.key === 'string' && DECISION_KEY.test(e.key));
  if (!told.length) return q.reason;
  const text = told.map(e => {
    const note = typeof e.note === 'string' && e.note.trim() ? ` — ${clipTo(oneLine(e.note), DECISION_NOTE_MAX)}` : '';
    const who = [e.by, typeof e.at === 'string' ? e.at.slice(0, 10) : null].filter(Boolean).join(', ');
    return `${e.key}: ${oneLine(e.label || e.option || '')}${note}${who ? ` (${who})` : ''}`;
  }).join('; ');
  return `${q.reason ? `${q.reason}. ` : ''}${clipTo(`Decided since your last attempt: ${text}`, DECISION_TEXT_MAX)}`;
}

function runCycle(cfg, { apply = false, log = () => {} } = {}) {
  const store = new Store(cfg.stateDir);
  const tracker = new Tracker(cfg.bins, cfg.forges);
  const id = cycleId();
  const at = new Date().toISOString();
  const r = { cycleId: id, at, dryRun: !apply, outcome: null, movement: [], counts: {}, alarms: [], launched: [], reaped: [], escalations: [], parked: [], promoted: [], assigned: [], held: [], verify: [], review: [], merge: [], sync: null, streak: 0, latched: null };
  const alarm = (code, detail, issue) => r.alarms.push({ code, detail, issue });

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) { alarm('locked', lock.reason); r.outcome = 'alarm'; return { report: r, exit: EXIT.locked }; }
  if (store.staleTakeover) log(`took over a stale lock (${store.staleTakeover.reason}) from ${JSON.stringify(store.staleTakeover.holder)}`);

  let state = store.load();
  let exit = EXIT.ok;
  // Notices (src/notify.js): under --apply, at every return after the lock.
  // An early return only adds events; the full cycle also prunes them.
  const notices = full => {
    if (!apply) return;
    try { notifyMod.afterCycle(cfg, store, r, state, { full }); }
    catch (e) { alarm('notice-failed', `notices: ${e.message}`); }
  };
  // The journal (journalExceptions, J0.7): under --apply, at every return after
  // the lock, after the notices so the alarms are all in r.alarms. An early
  // return only adds, and saves the state only when the map changed.
  const journalOpen = (full, packageOf) => (apply ? journalExceptions({ cfg, state, r, full, packageOf }) : false);
  const early = out => { notices(false); if (journalOpen(false)) store.save(state); return out; };
  try {
    // A closed fleet (close.js) runs no cycle, dry or applied: a close is
    // recorded here, or its epic issue is closed. An epic that cannot be read
    // does not stop the cycle; the close record still does.
    let closed = state.closed ? `closed at ${state.closed.at} by ${state.closed.by}` : null;
    // The epic as read here is the epic stage's first read (epicStage).
    let epicRead = null;
    if (!closed) {
      const e = tracker.viewIssue(cfg.repo, cfg.epic);
      epicRead = e;
      if (e.ok && String(e.issue.state).toUpperCase() === 'CLOSED') closed = `epic #${cfg.epic} is closed`;
      else if (!e.ok) log(`epic #${cfg.epic} cannot be read to check whether the fleet is closed: ${e.error}`);
    }
    if (closed) {
      alarm('fleet-closed', `the fleet is closed (${closed}); run \`fleet reopen --reason <text>\` to cycle it again`);
      r.outcome = 'alarm';
      return early({ report: r, exit: EXIT.closed });
    }
    // 0. decide (decisionPolicy "recommended", a full cycle): before the latch
    // check, which reads the same in-memory state. Saved at once, so an early
    // return below keeps what was applied.
    if (cfg.decisionPolicy === 'recommended' && !process.env.FLEET_ONLY_ISSUE) {
      if (decideStage({ cfg, apply, state, store, tracker, alarm, r }) && apply) store.save(state);
    }
    if (state.latched && apply) {
      alarm('latched', `stop condition fired at ${state.latched.at} after ${state.latched.streak} cycles without movement; run \`fleet resume --reason <text>\``);
      r.outcome = 'alarm'; r.streak = state.streak; r.latched = state.latched;
      return early({ report: r, exit: EXIT.latched });
    }

    // 1. sync: derive cell:* labels; read the state it derived from.
    const emitPath = path.join(cfg.stateDir, 'sync-state.json');
    const sync = scripts.runSync(cfg, { apply, emitPath });
    r.sync = { status: sync.status, changes: sync.rows.filter(x => x.changed), failedWrites: sync.failedWrites };
    if (sync.status !== 0 || !sync.state) {
      alarm('sync-failed', `sync-cells.sh exited ${sync.status === null ? sync.error : sync.status}: ${sync.stderr.trim().split('\n')[0] || 'no stderr'}`);
      r.outcome = 'alarm';
      return early({ report: r, exit: sync.status === 75 ? EXIT.truncated : sync.status === 69 ? EXIT.missingBinary : EXIT.internal });
    }
    if (sync.failedWrites) { alarm('sync-label-write-failed', `${sync.failedWrites} label write(s) failed`); exit = EXIT.labelWriteFailed; }
    // A target whose review policy (read by the sync from its manifest) has no
    // reviewer to meet it is a config that fails validation: nothing runs.
    try { requireReviewers(cfg, sync.state.reviewPolicies || {}); }
    catch (e) {
      if (e.code !== 'ECONFIG') throw e;
      alarm('config-invalid', e.message);
      r.outcome = 'alarm';
      return early({ report: r, exit: EXIT.usage });
    }
    // With coordinators set, fleet's own login must be one: sync, assign and
    // promote write coordinator labels as it. Read once, before promote.
    if (cfg.coordinators.length) {
      const me = tracker.login(cfg.repo);
      if (!me.ok) { alarm('login-failed', `gh api user: ${me.error}; with coordinators set, fleet cannot tell its own label writes from another account's`); r.outcome = 'alarm'; return early({ report: r, exit: EXIT.internal }); }
      try { requireFleetCoordinator(cfg, me.login); }
      catch (e) {
        if (e.code !== 'ECONFIG') throw e;
        alarm('config-invalid', e.message);
        r.outcome = 'alarm';
        return early({ report: r, exit: EXIT.usage });
      }
    }
    for (const row of r.sync.changes) {
      if (row.to === 'cell:merged') r.movement.push({ package: scope.packageId((sync.state.issues.find(i => i.number === row.number) || {}).title) || `#${row.number}`, issue: row.number, artifact: { type: 'merged', ref: row.why } });
    }

    // Fresh issue list with bodies: promotion and launch read SCOPE.json from it.
    const list = tracker.listIssues(cfg.repo, { label: cfg.programLabel });
    if (!list.ok) { alarm('issues-failed', list.error); r.outcome = 'alarm'; return early({ report: r, exit: list.truncated ? EXIT.truncated : EXIT.internal }); }
    // The epic's packages only, matching the sync's --epic: promotion, launch,
    // reap and the counts never act on another program in the same host repo.
    const epicIssues = list.issues.filter(i => scope.partOf(i.body) === cfg.epic);
    // A package's policy-decision count (decideStage) resets once its PR has
    // merged: its issue carries cell:merged, as the sync above derives it.
    if (apply && state.policyDecisions) {
      for (const i of epicIssues) {
        const pid = scope.packageId(i.title);
        if (pid && Object.hasOwn(state.policyDecisions, pid) && (i.labels || []).includes('cell:merged')) delete state.policyDecisions[pid];
      }
    }

    // 1b. provenance: a package whose agent-ready, cell:* or worker:* came from
    // an account not in coordinators, or whose timeline cannot be read, is
    // held: no promote, assign, launch, re-dispatch, review or merge. It stays
    // in the counts, and in the assign state without cell:queued, so a held
    // cell:active package still holds a WIP slot (a held cell:queued one does not).
    const foreignHeld = new Set();
    if (cfg.coordinators.length) {
      const pv = provenance.foreign(cfg, epicIssues, tracker);
      const refusal = 'fleet will not promote, assign, launch, re-dispatch, review or merge it';
      for (const f of pv.flagged) {
        alarm('label-foreign-actor', `${f.id} #${f.number}: ${f.label} applied by ${f.actor === null ? 'an unknown account (no labeled event by a known login)' : f.actor}, not a coordinator (${cfg.coordinators.join(', ')}); ${refusal}`, f.number);
        foreignHeld.add(f.number);
      }
      for (const e of pv.errors) {
        alarm('label-actors-failed', `${e.id} #${e.number}: the timeline read failed (${String(e.error).split('\n')[0]}); an unread provenance is not trusted, so ${refusal}`, e.number);
        foreignHeld.add(e.number);
      }
    }
    const trusted = i => !foreignHeld.has(i.number);
    const issues = epicIssues.filter(trusted);
    // What verify, review and merge read: the sync's state and rows without the held packages.
    const syncTrusted = foreignHeld.size
      ? { ...sync, rows: sync.rows.filter(x => !foreignHeld.has(x.number)), state: { ...sync.state, issues: sync.state.issues.filter(trusted) } }
      : sync;

    // 2. promote
    const pr = promote(issues, sync.state);
    r.held = pr.held;
    for (const e of pr.edits) {
      if (apply) {
        const w = tracker.addLabel(cfg.repo, e.number, e.add);
        if (!w.ok) { alarm('promote-write-failed', w.error, e.number); exit = EXIT.labelWriteFailed; continue; }
      }
      r.promoted.push(e);
      const iss = issues.find(i => i.number === e.number);
      if (iss && !iss.labels.includes(e.add)) iss.labels.push(e.add);   // so assign sees it this cycle
    }

    // 3. assign worker:<id> labels (fleet-wide WIP, every worker id)
    // A held package stays in, so an in-flight one still counts toward
    // wipCap, but without cell:queued, so it is never a candidate.
    const assignIssues = epicIssues.map(i => (trusted(i) ? i : { ...i, labels: i.labels.filter(l => l !== 'cell:queued') }));
    const asg = scripts.runAssign(cfg, { apply, issues: assignIssues });
    if (asg.status !== 0 && asg.status !== 1) {
      alarm('assign-failed', `assign-cells.sh exited ${asg.status === null ? asg.error : asg.status}: ${asg.stderr.trim().split('\n')[0] || 'no stderr'}`);
      r.outcome = 'alarm';
      return early({ report: r, exit: asg.status === 75 ? EXIT.truncated : asg.status === 69 ? EXIT.missingBinary : EXIT.internal });
    }
    if (asg.status === 1) { alarm('assign-label-write-failed', 'one or more worker labels failed to write'); exit = EXIT.labelWriteFailed; }
    r.assigned = asg.rows.filter(x => x.action === 'assign');
    r.assignHeld = asg.rows.filter(x => x.action !== 'assign');
    for (const a of r.assigned) {
      const iss = issues.find(i => i.number === a.number);
      if (iss && !iss.labels.includes(`worker:${a.worker}`)) iss.labels.push(`worker:${a.worker}`);
    }

    const synced = new Map(sync.state.issues.map(i => [i.number, i]));

    // 4. reap first, so a slot freed this cycle can be refilled below.
    const pulls = [];
    const pullsFailed = new Set();
    // The PRs on the program's branches only: each package's SCOPE.json
    // branch, each session's branch and each branch the sync matched a PR on.
    const heads = [...scope.packageBranches(epicIssues), ...Object.values(state.sessions).map(s => s.branch), ...((sync.state && sync.state.issues) || []).map(i => i.branch)];
    for (const t of cfg.targets) { const p = tracker.listPulls(t.repo, heads); if (p.ok) pulls.push(...p.pulls.map(x => ({ ...x, repo: t.repo }))); else { alarm('pulls-failed', p.error); pullsFailed.add(t.repo); } }
    const reaped = reapMod.reap(cfg, state, pulls, Date.now(), s => { const x = synced.get(s.issue); return Boolean(x && x.blockerOnBranch); });
    r.reaped = reaped.reaped;
    for (const x of reaped.reaped) {
      if (x.outcome === 'pr') r.movement.push({ package: x.id, issue: x.issue, artifact: { type: 'pr', ref: x.artifact.ref, detail: x.detail } });
      if (x.outcome === 'parked') { r.parked.push(x); if (x.alarm) alarm('blocker-overdue', x.alarm, x.issue); }
      // A worker killed from outside (no exit file) is never movement: its
      // relaunch below is reported here and not as a dispatch.
      if (x.outcome === 'vanished') {
        const held = x.reason === 'worker-vanished-repeat';
        alarm(held ? 'worker-vanished-repeat' : 'worker-vanished', `${x.id} ${x.detail}${held ? '' : `; relaunching at attempt ${x.attempt}`}`, x.issue);
      }
    }

    // A worker that could not authenticate is a fault of this host (#165):
    // every launch would fail the same way, so the fleet latches, and each such
    // package is relaunched at the same attempt after `fleet resume`. A failure
    // older than the last resume is one the operator has already answered: a
    // worker that failed while the fleet was latched is reaped only now.
    const resumedAt = Math.max(0, ...(state.resumes || []).map(x => Date.parse(x.at) || 0));
    const authFailed = reaped.reaped.filter(x => x.outcome === 'auth' && Date.parse(x.failedAt) > resumedAt);
    if (authFailed.length) {
      const first = authFailed[0];
      const why = `on ${os.hostname()}, ${authFailed.map(x => `${x.id} (#${x.issue})`).join(', ')}: ${first.detail}`;
      alarm('worker-auth', `${why}; log ${first.logPath}; nothing launches until \`fleet resume --reason <text>\``);
      if (apply) state.latched = { at, streak: state.streak, reason: `worker-auth: ${why}` };
    }

    // FLEET_ONLY_ISSUE narrows `fleet launch <issue>` to one package without a
    // second launch path. It launches only, so it runs no verify stage.
    const only = process.env.FLEET_ONLY_ISSUE ? Number(process.env.FLEET_ONLY_ISSUE) : null;

    // 4a. refused commands (F0.9): an approved refusal re-dispatches its parked package.
    if (only === null) reaped.requests.push(...refusalStage({ cfg, apply, state, tracker, pulls, reaped: reaped.reaped, alarm, r }));

    // 4b. verify: one run in flight per verify target; a failure's re-dispatch
    // joins this cycle's launch requests below. It reads the sync without the
    // held packages, as review and merge do, so a held package's PR is neither
    // posted nor retitled. A run in flight for a held package is set aside:
    // the stage neither reads nor stamps it, and the record is judged once a
    // coordinator's labels are back. Its target posts nothing new while it is
    // set aside (the run still holds the lab), but the stage still retitles the
    // target's trusted PRs. One exception: a finished run that did not revert
    // the lab is not set aside, so the stage latches the fleet on it (that
    // path writes nothing to the PR). A status fetch that fails raises
    // verify-unreachable, as the stage does for an unheld run, and the record
    // is kept and set aside all the same.
    const verifyHeld = [];
    if (only === null && foreignHeld.size) {
      for (const t of cfg.targets) {
        if (!t.verify || t.verify.kind === 'manual') continue;
        const vs = state.verify && state.verify[t.repo];
        const f = vs && vs.inFlight;
        if (!f || !foreignHeld.has(f.issue)) continue;
        const base = String(t.verify.url).replace(/\/+$/, '');
        const g = verifyMod.request('GET', `${base}/runs/${encodeURIComponent(f.runId)}`);
        const rec = g.ok && g.status === 200 && g.json && typeof g.json === 'object' ? g.json : null;
        if (!rec) alarm('verify-unreachable', `${g.ok ? `GET ${base}/runs/${f.runId} answered ${g.status}` : g.error}; run ${f.runId} for PR #${f.pr} is kept`, f.issue);
        if (rec && rec.finishedAt && (rec.verify || {}).reverted !== true) continue;
        verifyHeld.push({ repo: t.repo, vs, f });
        vs.inFlight = null;
        r.verify.push({ target: t.repo, pr: f.pr, action: 'held', detail: `run ${f.runId}: label-foreign-actor on #${f.issue}; its result waits` });
      }
    }
    // The held targets' queues are left out, so nothing is posted in their slot.
    const heldRepos = new Set(verifyHeld.map(h => h.repo));
    const verifySync = heldRepos.size
      ? (() => {
        const inHeld = new Set(syncTrusted.state.issues.filter(i => heldRepos.has(i.repo)).map(i => i.number));
        return { ...syncTrusted, rows: syncTrusted.rows.filter(x => !(x.to === 'cell:awaiting-lab' && inHeld.has(x.number))) };
      })()
      : syncTrusted;
    let vr;
    try {
      vr = only === null
        ? verifyMod.stage({ cfg, state, apply, tracker, pulls, pullsFailed, sync: verifySync, issues, at, alarm, r })
        : { requests: [], verifying: verifyMod.inFlightCount(cfg, state), waiting: verifyMod.manualWaiting(cfg, syncTrusted), latched: false };
    } finally {
      for (const h of verifyHeld) h.vs.inFlight = h.f;
    }
    vr.verifying += verifyHeld.length;
    reaped.requests.push(...vr.requests);

    // 4c. review: one reviewer in flight per cell:awaiting-reviewer PR; a
    // fail's re-dispatch takes the verify-failed path below. A fleet the
    // verify stage just latched starts no reviewer either.
    // A reviewer already running on a held package is set aside: the stage
    // neither judges its verdict nor stamps its PR. The record is kept, and
    // judged once a coordinator's labels are back.
    const reviewsHeld = [];
    if (foreignHeld.size) {
      for (const [repo, rs] of Object.entries(state.review || {})) {
        const list = (rs && rs.inFlight) || [];
        const held = list.filter(f => foreignHeld.has(f.issue));
        if (!held.length) continue;
        rs.inFlight = list.filter(f => !foreignHeld.has(f.issue));
        reviewsHeld.push({ rs, held });
        for (const f of held) r.review.push({ target: repo, pr: f.pr, action: 'held', detail: `${f.reviewer}: label-foreign-actor on #${f.issue}; its verdict waits` });
      }
    }
    let rv;
    try {
      rv = only === null && !vr.latched
        ? reviewMod.stage({ cfg, state, apply, tracker, pulls, pullsFailed, sync: syncTrusted, issues, at, alarm, r })
        : { requests: [], reviewing: reviewMod.inFlightCount(cfg, state) };
    } finally {
      for (const { rs, held } of reviewsHeld) rs.inFlight.push(...held);
    }
    rv.reviewing += reviewsHeld.reduce((n, x) => n + x.held.length, 0);
    reaped.requests.push(...rv.requests);

    // 4c''. progress check (src/progress.js) for a failed review whose package
    // has no session record here: an external worker's. The review stage has
    // already raised review-redispatch-failed for it; a package whose reworks
    // stop converging is also held, so its own worker is not sent back either.
    // A local worker's is checked in the review-failed branch below; in a dry
    // run, which makes no re-dispatch request (review.js), a closed local
    // session's would-fail is checked here, so the report names the hold.
    const progressFor = n => {
      const si = synced.get(n);
      return si && si.pr && si.repo ? { repo: si.repo, pr: si.pr.number } : null;
    };
    const checkedNoSession = new Set();
    for (const note of r.review.slice()) {
      if (note.action !== 'failed' && !(note.action === 'would-fail' && !apply)) continue;
      const si = syncTrusted.state.issues.find(i => i.pr && i.pr.number === note.pr && i.repo === note.target);
      if (!si || checkedNoSession.has(si.number)) continue;
      const sess = state.sessions[si.number];
      if (sess && (apply || sess.status !== 'closed')) continue;
      checkedNoSession.add(si.number);
      const id = scope.packageId(si.title) || `#${si.number}`;
      const pg = progress.check({ cfg, tracker, apply, issue: si.number, id, repo: si.repo, pr: si.pr.number, alarm });
      if (pg.held) r.held.push({ number: si.number, id, why: pg.why });
    }

    // 4c'. rework: a person's `REWORK: <who> @ <head>` on a package PR sends
    // its worker back through the same review-failed path (src/rework.js).
    if (only === null && !vr.latched) {
      const rw = reworkMod.stage({ cfg, state, apply, pulls, pullsFailed, sync: syncTrusted, alarm, r, pending: reaped.requests });
      reaped.requests.push(...rw.requests);
    }

    // 4c'''. red CI: a [READY] PR whose required checks failed sends its worker
    // back with the failure (src/red-ci.js).
    if (only === null && !vr.latched) {
      const rc = redCiMod.stage({ cfg, state, apply, tracker, pulls, pullsFailed, sync: syncTrusted, alarm, r, pending: reaped.requests });
      reaped.requests.push(...rc.requests);
    }

    // 4d. merge: each autoMerge target's PRs that meet the merge condition go
    // into its integration branch; a protected base is refused. Not when the
    // verify stage latched the fleet.
    if (only === null && !vr.latched) mergeMod.stage({ cfg, apply, tracker, pulls, pullsFailed, sync: syncTrusted, alarm, r });

    // 4e. ready for review (opt-in): label each open PR against a target's
    // base ref `ready-for-review` when a person is its next step, and take the
    // label off the others (src/ready.js). Dry run: classified, nothing written.
    if (only === null && cfg.readyForReview) {
      exit = Math.max(exit, readyStage({ cfg, state, apply, tracker, synced, issues: epicIssues, live: reaped.live, held: [...foreignHeld, ...r.held.map(h => h.number)], alarm, r }));
    }

    // 5. launch: owned, queued, labeled packages without a session; plus relaunch/escalation requests.
    const persist = rec => { state.sessions[rec.issue] = rec; if (apply) store.save(state); };
    // A package with a branch or a PR already has a worker on it, here or on
    // another account; only a reap request may relaunch it.
    const untouched = n => { const s = synced.get(n); return !s || (!s.branchExists && !s.pr); };
    // ...unless the branch is one this machine pushed and then lost track of: a
    // local worktree on the package branch with no session record is a launch
    // that crashed between its push and its record, and it is adopted.
    const orphaned = i => {
      const s = synced.get(i.number);
      if (!s || s.pr) return false;
      const d = scope.describe(i); if (d.problems.length) return false;
      const target = launchMod.targetFor(cfg, i); if (!target) return false;
      return Boolean(launchMod.localWorktreeOnBranch(cfg, target, d.id, d.scope.branch));
    };
    // Sync has already relabeled an orphan cell:active (its branch exists), so
    // adoption accepts that label; a fresh launch still needs cell:queued.
    const launchable = issues.filter(i => String(i.state).toUpperCase() === 'OPEN'
      && (only === null || i.number === only)
      && i.labels.some(l => l.startsWith('worker:') && cfg.ownedIds.includes(l.slice(7)))
      && !state.sessions[i.number]
      && ((i.labels.includes('cell:queued') && untouched(i.number))
        || ((i.labels.includes('cell:queued') || i.labels.includes('cell:active')) && orphaned(i))));
    let dispatchable = launchable.length;

    const requests = [];
    for (const i of launchable) {
      const d = scope.describe(i);
      if (d.problems.length) { alarm('unlaunchable', d.problems.join('; '), i.number); continue; }
      const worker = i.labels.find(l => l.startsWith('worker:')).slice(7);
      const prior = state.dispatches[d.id] || [];
      requests.push({ issue: i, id: d.id, sc: d.scope, workerId: worker, attempt: prior.length + 1, tier: (d.scope.execution && d.scope.execution.model) || 'default', reason: null });
    }
    for (const q of reaped.requests) {
      const s = q.session;
      // A held package's re-dispatch waits, like one without agent-ready, and
      // goes ahead once a coordinator's labels are back.
      if (foreignHeld.has(s.issue)) {
        s.status = 'retry'; s.retry = { next: q.next, reason: q.reason, why: 'label-foreign-actor' };
        r.held.push({ number: s.issue, id: s.id, why: 'label-foreign-actor' });
        continue;
      }
      const iss = issues.find(i => i.number === s.issue);
      if (!iss) continue;
      // A package without agent-ready is the coordinator's: no re-dispatch of
      // any kind (unpark, verify or review failure, escalation, relaunch).
      // The request is kept for retry and goes ahead once the label is back.
      if (!iss.labels.includes('agent-ready')) {
        s.status = 'retry'; s.retry = { next: q.next, reason: q.reason, why: 'agent-ready removed' };
        r.held.push({ number: s.issue, id: s.id, why: `re-dispatch (${q.next}, ${q.reason}) held: no agent-ready label` });
        continue;
      }
      const d = scope.describe(iss);
      if (d.problems.length) { alarm('unlaunchable', d.problems.join('; '), s.issue); s.status = 'retry'; s.retry = { next: q.next, reason: q.reason, why: d.problems.join('; ') }; continue; }
      const prior = state.dispatches[s.id] || [];
      if (q.next === 'unpark') {
        requests.push({ issue: iss, id: s.id, sc: d.scope, workerId: s.worker, attempt: s.attempt + 1, tier: s.tier, reason: q.reason || 'unparked', from: s, next: 'unpark' });
        dispatchable += 1;
        continue;
      }
      // A verification, review or CI failure sends the worker back at the same
      // tier; it counts toward maxEscalations like any other re-dispatch.
      if (q.next === 'verify-failed' || q.next === 'review-failed' || q.next === 'ci-failed') {
        // The progress check, before the escalation cap: a reviewer's failure
        // whose reworks stop converging is held for a person. A person's own
        // REWORK (src/rework.js) is their decision and is not second-guessed.
        const at = q.next === 'review-failed' && !String(q.reason).startsWith('review-failed: REWORK by ') ? progressFor(s.issue) : null;
        if (at) {
          const pg = progress.check({ cfg, tracker, apply, issue: s.issue, id: s.id, repo: at.repo, pr: at.pr, alarm });
          if (pg.held) {
            s.status = 'retry'; s.retry = { next: q.next, reason: q.reason, why: pg.why };
            r.held.push({ number: s.issue, id: s.id, why: pg.why });
            continue;
          }
        }
        const escalations = Math.max(0, prior.length - 1);
        if (escalations >= cfg.maxEscalations) { alarm('escalation-cap', `${s.id} has been re-dispatched ${escalations} time(s); last: ${q.reason}. Holding.`, s.issue); continue; }
        requests.push({ issue: iss, id: s.id, sc: d.scope, workerId: s.worker, attempt: s.attempt + 1, tier: s.tier, reason: q.reason, from: s, next: q.next });
        dispatchable += 1;
        continue;
      }
      if (q.next === 'escalate') {
        const escalations = Math.max(0, prior.length - 1);
        if (escalations >= cfg.maxEscalations) { alarm('escalation-cap', `${s.id} has been escalated ${escalations} time(s); last: ${q.reason}. Holding.`, s.issue); continue; }
        const to = launchMod.tierUp(s.tier);
        r.escalations.push({ package: s.id, issue: s.issue, n: escalations + 1, from: s.tier, to, reason: q.reason });
        requests.push({ issue: iss, id: s.id, sc: d.scope, workerId: s.worker, attempt: s.attempt + 1, tier: to, reason: q.reason, from: s, next: 'escalate' });
      } else {
        requests.push({ issue: iss, id: s.id, sc: d.scope, workerId: s.worker, attempt: s.attempt, tier: s.tier, reason: q.reason, relaunch: true, from: s, next: 'relaunch' });
      }
      dispatchable += 1;
    }

    // A lab the verify stage found unreverted latched the fleet: nothing
    // launches. Nor does anything after a worker that could not authenticate.
    // Re-dispatches are kept for retry after `fleet resume`.
    if (vr.latched || authFailed.length) {
      const why = `latched: ${vr.latched ? 'verify-not-reverted' : 'worker-auth'}`;
      for (const q of requests) if (q.from) { q.from.status = 'retry'; q.from.retry = { next: q.next, reason: q.reason, why }; }
      requests.length = 0;
      dispatchable = 0;
    }

    const liveNow = reaped.live.length;
    let slots = Math.max(0, cfg.wipCap - liveNow);
    for (const q of requests) {
      if (slots <= 0) {
        alarm('wip-cap', `${q.id} waits: ${liveNow} live session(s) already fill the cap`, q.issue.number);
        if (q.from) { q.from.status = 'retry'; q.from.retry = { next: q.next, reason: q.reason, why: 'wip-cap' }; }
        continue;
      }
      // What the worker is told and the dispatch records: the reason, and for
      // a re-dispatch what was decided since its last attempt (launchReason).
      // Built here only, so a held request's reason does not grow each cycle.
      const reason = launchReason(cfg, q, r);
      const out = launchMod.launch(cfg, tracker, store, { ...q, reason, dryRun: !apply, packageAllow: ((state.packageAllow || {})[q.id]) || [] }, persist);
      if (!out.ok) {
        alarm(`launch-${out.stage}`, out.error, q.issue.number);
        if (q.from) { q.from.status = 'retry'; q.from.retry = { next: q.next, reason: q.reason, why: `launch-${out.stage}: ${out.error}` }; }
        continue;
      }
      const vanishedRelaunch = q.reason === 'worker-vanished';
      // A vanished relaunch held over from an earlier cycle (wip-cap, a failed
      // launch) is named here, so no launch in this report goes unexplained.
      if (vanishedRelaunch && q.from && q.from.status === 'retry') alarm('worker-vanished', `${q.id} relaunched at attempt ${q.attempt}, held since it vanished (${q.from.retry.why})`, q.issue.number);
      if (q.from && q.from.status === 'retry') { q.from.status = 'closed'; delete q.from.retry; }
      slots -= 1;
      r.launched.push({ issue: q.issue.number, id: q.id, worker: q.workerId, mode: out.session.mode, tier: q.tier, attempt: q.attempt, branch: q.sc.branch, worktree: out.session.worktree, pid: out.session.pid || null, adopted: Boolean(out.adopted), recut: Boolean(out.recut), ci: out.session.ci || null, standards: out.session.standards || null });
      // A relaunch repeats a dispatch rather than adding one, except when the
      // original's record was lost to a crash before it was written.
      if (!state.dispatches[q.id]) state.dispatches[q.id] = [];
      if (!q.relaunch || state.dispatches[q.id].length < q.attempt) {
        state.dispatches[q.id].push({ n: q.attempt, tier: q.tier, reason, runId: out.session.sessionId || null, ts: at, recovered: Boolean(q.relaunch) || undefined });
      }
      if (vanishedRelaunch) r.launched[r.launched.length - 1].vanished = true;
      if (!out.dryRun && !vanishedRelaunch) r.movement.push({ package: q.id, issue: q.issue.number, artifact: { type: 'dispatch', ref: q.sc.branch, detail: `attempt ${q.attempt}` } });
    }

    // 6. outcome, streak, latch
    const liveAfter = reaped.live.length + r.launched.filter(l => l.pid).length;
    // A worker relaunched after vanishing is not evidence of progress, so it
    // does not hold the streak down; if it survives, the next cycle sees it live.
    const liveForStreak = reaped.live.length + r.launched.filter(l => l.pid && !l.vanished).length;
    r.counts = counts(epicIssues, sync.state, { length: liveAfter }, cfg, vr.verifying, rv.reviewing);
    // Faults that make the cycle an alarm when nothing moved. A WIP-cap hold
    // is not one: a full fleet with nothing else to do is exhaustion.
    const FAULT = /(-failed$|^locked$|^latched$|^escalation-cap$|^launch-|^unlaunchable$|^worker-vanished(-repeat)?$|^refusal-repeat$|^verify-(unreachable|refused|not-reverted|bad-sha)$)/;
    // A verify or review fault is an alarm even beside movement: each one
    // needs a look (a lab not reverted, a verifier that cannot be reached, a
    // refused PR, a record that cannot be stamped, a reviewer that wrote,
    // timed out or gave no verdict). A stale result is not one: the PR waits again.
    // A refused protected merge is one too: a PR aimed at a protected branch.
    // So is a worker that could not authenticate: the fleet is latched on it.
    // So is a package held for its label provenance, or by the progress
    // check: a person has to look.
    const VERIFY_FAULT = /^((verify|review)-(?!stale$)|worker-auth$|merge-protected-refused$|label-(foreign-actor|actors-failed)$|no-progress$|progress-(check|write)-failed$)/;
    if (r.alarms.some(a => VERIFY_FAULT.test(a.code))) r.outcome = 'alarm';
    else if (r.alarms.some(a => FAULT.test(a.code)) && r.movement.length === 0) r.outcome = 'alarm';
    else if (r.movement.length) r.outcome = 'movement';
    else if (dispatchable > 0 && r.launched.length === 0) r.outcome = 'alarm';
    else r.outcome = 'exhaustion';
    if (r.outcome === 'alarm' && !r.alarms.length) alarm('no-movement', `${dispatchable} package(s) were dispatchable and none launched`);

    if (apply) {
      // A verifier run in flight is live work: waiting on it is not idleness.
      // So is a manual target's queue: its verifier is outside fleet. So is a
      // reviewer in flight.
      if (r.outcome === 'movement') state.streak = 0;
      else if (liveForStreak === 0 && vr.verifying === 0 && vr.waiting === 0 && rv.reviewing === 0) state.streak += 1;
      if (state.streak >= cfg.noMovementLimit && !state.latched) {
        const parked = Object.values(state.sessions).filter(s => s.status === 'parked').map(s => `${s.id} (#${s.issue})`);
        state.latched = { at, streak: state.streak, reason: `${state.streak} consecutive cycles without movement${parked.length ? `; parked and waiting on a decision: ${parked.join(', ')}` : ''}` };
      }
      state.lastCycleId = id;
      state.unposted = [...(state.unposted || []), id];
    }
    r.streak = state.streak; r.latched = state.latched;
    // 6b. the epic body (T-D4): the progress lines are queued in the state
    // before it is saved, so a line outlives a failed edit or a crash.
    const queue = epicQueue(state, r);
    if (apply) {
      state.epicPending = queue.pending;
      state.epicResumesQueued = queue.resumesQueued;
      store.save(state);
    }
    // The latch exit is judged on the outcome before the epic stage: its alarm
    // leaves the exit code unchanged.
    const outcomeForExit = r.outcome;
    r.epic = epicStage({
      cfg, apply, tracker, store, state, first: epicRead, pending: queue.pending, alarm,
      merged: sync.rows.filter(x => x.to === 'cell:merged').map(x => x.number),
    });
    // epic-edit-failed matches FAULT: without movement, the cycle is an alarm.
    if (r.outcome === 'exhaustion' && r.alarms.some(a => FAULT.test(a.code))) r.outcome = 'alarm';
    // After store.save and before writeCycle, so r.notices and notice-failed
    // reach the cycle file and the epic comment.
    notices(true);
    // 6c. the journal: raised and cleared, before the record so journalError
    // is in it. Only a cycle that ran every stage clears: a `fleet launch`
    // cycle skips refused, verify, review, rework and merge, and a cycle the
    // verify stage latched skips review, rework and merge, so neither
    // evaluated the alarms of those stages. A cycle latched on worker-auth
    // skips the launches.
    const packageOf = n => { const i = epicIssues.find(x => x.number === n); return (i && scope.packageId(i.title)) || null; };
    if (journalOpen(only === null && !vr.latched && !authFailed.length, packageOf)) store.save(state);

    // 7. report
    if (apply) {
      store.writeCycle(r);
      const posted = report.post(tracker, cfg, r);
      if (posted.ok) { state.unposted = state.unposted.filter(x => x !== id); store.save(state); }
      else alarm('report-post-failed', posted.error);
    }
    if (r.latched && outcomeForExit !== 'alarm') exit = Math.max(exit, EXIT.latched);
    return { report: r, exit };
  } finally {
    store.unlock();
  }
}

module.exports = { runCycle, counts, exceptionsOf, EXIT };
