'use strict';

/*
 * `fleet unblock` (UW): the fleet's blocked items, each with its options and
 * the recommended one, and the plan that applies a chosen option.
 *
 *   list(cfg, { store, tracker, state? }) -> { items }
 *   plan(cfg, item, optionKey, note, { tracker, by? }) -> { steps } (throws EUSAGE)
 *   applyPlan(cfg, item, plan, { state, tracker, configFile }) -> { ok, ran, failed?, notRun?, summary }
 *     (no lock, no load, no save: the cycle's decide stage and apply both use it)
 *   apply(cfg, { item, option, note, apply }, { store, tracker }) -> { exit, summary, report }
 *
 * The sources of a blocked item:
 *   1. a parked session (state.json): one item per ask of its BLOCKER.md
 *      (src/blocker-parse.js), read from the worktree at the paths reap.js reads
 *      (the root, or .agentic/cells/<branch>/). An ask whose options cannot be
 *      parsed offers a free-text decision only, never an invented option. A
 *      parsed option whose text says to hold the package (HOLD_OPTION: it starts
 *      with hold, wait or defer, or with keep or leave and names it parked,
 *      blocked or held) is a hold: it records the decision and unparks nothing.
 *      A parked session with no BLOCKER.md left is not an item: the next
 *      cycle's reap unparks it.
 *   2. a queued alarm in the newest cycle record: every code whose catalog
 *      entry (src/alarm-catalog.js) has queue: true, one item per code and
 *      issue, with the catalog's kind, meaning and action. The decision alarms
 *      (escalation-cap, no-progress, label-foreign-actor, blocker-overdue) have
 *      fixed options of their own. Every other code offers: hold (with an
 *      issue only: remove agent-ready and cell:queued), ack (record only: the
 *      item is hidden until the alarm clears and comes back) and keep (a hold:
 *      it stays listed); the catalog names the recommended one.
 *   0. the latch: while state.json is latched (what `fleet cycle` refuses on),
 *      one item `latched`, listed first: Resume (note required) or Stay latched.
 *   3. a held package: an open package of the epic without agent-ready, not
 *      merged, and not already an item of another source.
 *   4. a refused command (F0.9): a parked session whose session.refused (F0.8,
 *      reap.js) holds a refusal no rule approves (refusalApproval) is one item
 *      refused:<package id>, class allow-rule, naming the derived rules: allow
 *      for this package, allow for this target, do not allow (deny), or keep
 *      parked. It is listed after the package's asks. Its question counts the
 *      commands and names the rules; the commands are in item.refused.
 *      A refusal is about the block when the BLOCKER.md has Class: allow-rule
 *      or no ask (the test of cycle.js refusalStage). Then `package` is
 *      recommended and unparks. When it is not, and an ask is open, `package`
 *      records and writes its rule and does not unpark (the last open ask
 *      does), and `deny` is recommended. `deny` records the decision and is
 *      not a hold, so the item leaves the list; the decision policy never
 *      applies it (option.person). A rule whose program writes files
 *      (writesFiles) is never recommended: `deny` is, and the question ends
 *      "<rule> lets the worker write outside its lane."
 * An item is decided, and left out, when the epic carries a record of it (the
 * record step's comment) with an option other than a hold (Keep parked, Stay
 * latched, Keep held, an alarm's Hold or Keep it listed, or an ask's own hold option), posted
 * after the item arose. Gates (execution.pattern gate-verify) come first, then the
 * oldest; an item with no known start comes last, by issue number.
 *
 * A plan is a list of steps, run in order by apply; the first that fails stops
 * the plan, and the report says which steps ran. A step is never retried and
 * never replaced by another method.
 *   record   one comment on the epic: "<id> decided (coordinator <login>, <date>): <option>. <note>",
 *            or, from the decide stage, "<id> decided (policy recommended, <date>): <option>."
 *   unpark   in the package worktree: git rm BLOCKER.md, commit that path only,
 *            plain push of the branch (no --force, no --no-verify). A
 *            BLOCKER.md git does not track is deleted, with no commit and no
 *            push; an absent one changes nothing
 *   rework   on the package's open PR: "REWORK: <login> @ <pushed head sha>":
 *            the unpark commit, or origin's head of the branch (fetched) when
 *            the unpark step pushed nothing
 *   label    add (or remove) one label on the package issue
 *   config   set one key of fleet.config.json through config.saveConfigFile
 *            (validated, the old file kept as <file>.bak-<time>)
 *   resume   clear the stop latch, the reason the note (store.resumeLatch)
 *   package-allow  add rules to state.packageAllow[<package id>]: that
 *            package's launches carry them after --allowedTools (launch.js)
 *   config-allow   append rules to targets[i].permissions.allow of the fleet
 *            config through config.saveConfigFile (the old file kept as a backup)
 *   manual   for an option whose text asks for a lane change (allowedPaths,
 *            SCOPE.json, re-cut, widen): re-cut the lane in the issue by hand;
 *            reported with the issue's URL, nothing run
 * --apply runs under the cycle lock (EXIT.locked when a cycle holds it), except
 * a hold: a plan of record steps only, on an option with hold: true, runs
 * without the lock and never saves the state.
 *
 * Each item has a decision class (F0.6) and a policy verdict:
 *   class    an ask (or unpark) item: the **Class:** field of its BLOCKER.md,
 *            backticks and a trailing period dropped, or null; the latch:
 *            resume; escalation-cap: budget; no-progress, label-foreign-actor
 *            and blocker-overdue: epic; a held package: scope; any other
 *            alarm: null, so the policy never applies it.
 *   policy   policyVerdict(cfg, item, counts): "apply" or "stay (<why>)", what
 *            the decision policy would do with the item. The cycle's decide
 *            stage (src/cycle.js decideStage) applies it, through applyPlan.
 *
 * Exit: 0 planned or applied · 1 a step failed, or no such item · 64 usage ·
 * 70 a read failed · 79 another cycle holds the lock.
 */

const fs = require('fs');
const path = require('path');
const { run } = require('./exec');
const scope = require('./scope');
const { blockerCandidates, ruleMatches } = require('./reap');
const { parseBlocker } = require('./blocker-parse');
const { saveConfigFile, DECISION_CLASSES } = require('./config');
const { resumeLatch } = require('./store');
const { entryOf } = require('./alarm-catalog');
const journal = require('./journal');

const EXIT = { ok: 0, failed: 1, usage: 64, internal: 70, locked: 79 };
const READY = 'agent-ready';
const QUEUED = 'cell:queued';
const DECISION_CODES = ['escalation-cap', 'no-progress', 'label-foreign-actor', 'blocker-overdue', 'latched'];
// The class of each decision alarm (F0.6).
const ALARM_CLASS = { 'escalation-cap': 'budget', 'no-progress': 'epic', 'label-foreign-actor': 'epic', 'blocker-overdue': 'epic' };
// The step kinds the decision policy may run. Any other kind (manual, config,
// package-allow, config-allow, and any kind added later) leaves the item for a
// person.
const POLICY_STEPS = ['record', 'unpark', 'rework', 'label', 'resume'];
// Who decided, as the record step writes it: a coordinator by hand, or the
// cycle's decide stage under decisionPolicy "recommended" (POLICY_DECIDER).
const POLICY_DECIDER = 'policy recommended';
// Who decided a re-dispatch on approved refused commands (cycle.js, F0.9).
const REFUSAL_DECIDER = 'fleet';
// The journal's clips (J0.8), in characters: an answer's note, its option's
// label, and the detail of a failed step. A journal line holds at most
// journal.MAX_LINE_BYTES bytes.
const JOURNAL_NOTE_MAX = 2000;
const JOURNAL_LABEL_MAX = 500;
const JOURNAL_DETAIL_MAX = 1000;
const RECORD_LINE = /^(.+?) decided \((?:coordinator [^,]+|policy recommended|fleet), [0-9-]+\): (.*)$/;

function usageError(msg) { const e = new Error(msg); e.code = 'EUSAGE'; return e; }
function readError(msg) { const e = new Error(msg); e.code = 'EREAD'; return e; }

function issueUrl(cfg, number) {
  const f = (cfg.forges || {})[cfg.repo];
  return f && f.type === 'gitea' && f.url ? `${f.url}/${cfg.repo}/issues/${number}` : `https://github.com/${cfg.repo}/issues/${number}`;
}

const record = () => ({ kind: 'record' });
const option = (key, label, steps, extra = {}) => ({ key, label, steps, ...extra });

// The fixed options of an alarm, or null for a code the wizard does not take
// (latched, and a code whose catalog entry has queue: false).
// ctx: { cfg (null for a peer), issue, detail, url, askItem }.
function alarmOptions(code, ctx) {
  const max = ctx.cfg ? ctx.cfg.maxEscalations : null;
  if (code === 'escalation-cap') {
    return {
      recommended: 'recut',
      options: [
        option('raise', `Raise maxEscalations${max === null ? ' by one' : ` from ${max} to ${max + 1}`}`, [record(), { kind: 'config', key: 'maxEscalations', from: max, to: max === null ? null : max + 1 }]),
        option('recut', 'Re-cut it as a new package (by hand, in the issue)', [record()], { manual: ctx.url }),
        option('hold', 'Hold', [record()], { hold: true }),
      ],
    };
  }
  if (code === 'no-progress') {
    return {
      recommended: 'ready',
      options: [
        option('ready', 'Re-add agent-ready, the cause recorded in the note', [record(), { kind: 'label', add: READY }], { noteRequired: true }),
        option('hold', 'Hold', [record()], { hold: true }),
      ],
    };
  }
  if (code === 'label-foreign-actor') {
    const m = /#\d+: (\S+) applied by/.exec(ctx.detail || '');
    if (!m) return { recommended: 'hold', options: [option('hold', 'Hold', [record()], { hold: true })], note: 'the label could not be read from the alarm detail; only Hold is offered' };
    return {
      recommended: 'remove',
      options: [
        option('reapply', `Re-apply ${m[1]} from this coordinator account`, [record(), { kind: 'label', remove: m[1] }, { kind: 'label', add: m[1] }]),
        option('remove', `Remove ${m[1]}`, [record(), { kind: 'label', remove: m[1] }]),
      ],
    };
  }
  if (code === 'blocker-overdue') return { recommended: null, options: [], goto: ctx.askItem || null };
  // The latch is the latch item's (latchItem).
  if (code === 'latched') return null;
  // Every other queued code (J0.6): hold the package, acknowledge, or keep it
  // listed. Hold removes both labels, because a fresh launch reads cell:queued
  // and a re-dispatch reads agent-ready (cycle.js); with both gone, promotion
  // does not queue the package again until agent-ready is back, which its
  // held:<n> item offers. Without an issue there is no package to hold.
  const entry = entryOf(code);
  if (!entry.queue) return null;
  const hasIssue = ctx.issue !== null && ctx.issue !== undefined;
  return {
    // The catalog's; ack where it says hold and there is no package to hold.
    // The catalog recommends null for the decision codes above only
    // (tests/alarm-catalog.test.sh).
    recommended: entry.recommended === 'hold' && hasIssue ? 'hold' : 'ack',
    options: [
      ...(hasIssue ? [option('hold', `Hold the package: remove ${READY} and ${QUEUED}`, [record(), { kind: 'label', remove: READY }, { kind: 'label', remove: QUEUED }])] : []),
      option('ack', 'Acknowledge: the cause is being fixed; hide this until it clears or recurs', [record()]),
      option('keep', 'Keep it listed', [record()], { hold: true }),
    ],
  };
}

// The latch item: the fleet's state is latched (state.latched, which `fleet
// cycle` reads and refuses on), whatever the newest cycle record holds.
// complete, when given, is { merged: <n> }: every package of the epic is
// merged (UW.3), so the latch is the end of the program, not a stall. Its
// question says so and Stay latched is the recommended answer; Resume stays
// for a person about to add packages.
function latchItem(latched, complete = null) {
  const since = `since ${latched.at || 'an unknown time'}`;
  const reason = latched.reason || 'no reason recorded';
  return {
    id: 'latched', source: 'latch', decisionId: 'latched', issue: null, package: null, title: null, url: null,
    gate: false, since: latched.at || null, latch: latched, class: 'resume',
    ...(complete ? { complete } : {}),
    question: complete
      ? `All ${complete.merged} package${complete.merged === 1 ? ' is' : 's are'} merged: the fleet is finished. It is latched (${since}): ${reason}. Close it, or resume it if you are about to add packages.`
      : `The fleet is latched (${since}): ${reason}. No cycle runs until it is resumed.`,
    decideBy: null,
    costOfWaiting: complete ? 'none: nothing is left to run' : 'every cycle exits 78 (latched) and does nothing',
    optionsParsed: true, recommended: complete ? 'stay' : 'resume',
    options: [
      option('resume', 'Resume', [record(), { kind: 'resume' }], { noteRequired: true }),
      option('stay', 'Stay latched', [record()], { hold: true }),
    ],
  };
}

// completeOf(packages) -> { merged: <n> } | null: at least one package is
// cell:merged and none is left. A package is left when it is open and not
// cell:merged, or carries another cell:* label. A closed issue with no cell:*
// label is not left (`fleet close` does not count it: sync-cells.sh reads
// labeled packages only). n counts the cell:merged packages.
function completeOf(packages) {
  let merged = 0;
  for (const p of packages.values()) {
    const labels = p.issue.labels;
    const isMerged = labels.includes('cell:merged');
    if (isMerged) merged += 1;
    const other = labels.some(l => l.startsWith('cell:') && l !== 'cell:merged');
    if (other || (!isMerged && String(p.issue.state).toUpperCase() === 'OPEN')) return null;
  }
  return merged > 0 ? { merged } : null;
}

// An option whose text asks for a lane change: its plan carries a manual step.
// A hold changes nothing now, so it carries none.
const LANE_CHANGE = /allowedPaths|SCOPE\.json|\bre-?cut\b|\bwiden/i;
function withManualSteps(item) {
  if (!item.issue) return item;
  for (const o of item.options) {
    if (o.hold || !LANE_CHANGE.test(o.label) || o.steps.some(st => st.kind === 'manual')) continue;
    const at = o.steps.findIndex(st => st.kind === 'record') + 1;
    o.steps = [...o.steps.slice(0, at), { kind: 'manual' }, ...o.steps.slice(at)];
  }
  return item;
}

// A parsed ask option that holds the package parked: its text starts with
// hold, wait or defer ("hold VN3 until the five merges land", "wait for #878
// and #871 to merge, then ..."), or with keep or leave and names the package
// parked, blocked or held ("keep N3.4 parked"). Only the start of the text
// counts: an option that acts now and waits later is not a hold.
const HOLD_OPTION = /^(?:(?:hold|wait|defer)\b|(?:keep|leave)\b.*\b(?:parked|blocked|held|on hold)\b)/i;

// The queued alarms among the open alarms ({ code, issue, detail, firstSeen, at }),
// as items: every code whose catalog entry has queue: true (a code with no
// entry is queued), but latched. Pure, so a peer's alarms (a drop snapshot's)
// use it too. A code outside DECISION_CODES is one item per code and issue: an
// alarm raised more than once with both the same (pulls-failed, once per
// target) is one item, its question the details joined, one per line. Its
// decision id names the package when it is known, "#<issue> <code>" when only
// the issue is, so two packages never share one. A decision code keeps the id,
// decision id, options and class it had.
function alarmItems(open, { cfg, packages = new Map(), askItemFor = () => null }) {
  const items = [];
  const byId = new Map();
  for (const a of open) {
    // The latch is the latch item's (latchItem), read from the state, not the record.
    if (a.code === 'latched') continue;
    const entry = entryOf(a.code);
    if (!entry.queue) continue;
    const decision = DECISION_CODES.includes(a.code);
    const issue = a.issue === null || a.issue === undefined ? null : a.issue;
    const pkg = issue === null ? null : packages.get(issue) || null;
    const id = issue === null ? `alarm:${a.code}` : `alarm:${a.code}#${issue}`;
    const seen = decision ? null : byId.get(id);
    if (seen) {
      if (!seen.details.includes(a.detail)) seen.details.push(a.detail);
      seen.item.question = seen.details.join('\n');
      seen.item.alarm.detail = seen.item.question;
      continue;
    }
    const url = cfg && a.issue ? issueUrl(cfg, a.issue) : null;
    const o = alarmOptions(a.code, { cfg, issue, detail: a.detail, url, askItem: a.issue ? askItemFor(a.issue) : null });
    const item = {
      id,
      source: 'alarm',
      decisionId: pkg ? `${pkg.id} ${a.code}` : (decision || issue === null ? a.code : `#${issue} ${a.code}`),
      issue,
      package: pkg ? pkg.id : null,
      title: pkg ? pkg.title : null,
      url,
      gate: Boolean(pkg && pkg.gate),
      since: a.at || null,
      alarm: { code: a.code, detail: a.detail, firstSeen: a.firstSeen || null },
      kind: entry.kind,
      meaning: entry.meaning,
      action: entry.action,
      class: decision ? ALARM_CLASS[a.code] : null,
      question: a.detail,
      decideBy: null,
      costOfWaiting: null,
      optionsParsed: true,
      recommended: o.recommended,
      options: o.options,
      ...(o.goto !== undefined ? { goto: o.goto } : {}),
      ...(o.note ? { note: o.note } : {}),
    };
    if (!decision) byId.set(id, { item, details: [a.detail] });
    items.push(item);
  }
  return items;
}

// The open alarms of the newest cycle record, each with the time of the first
// record it appears in (the run of records it is in, newest back).
function openAlarms(stateDir) {
  const dir = path.join(stateDir, 'cycles');
  let names;
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const recs = names.map(n => {
    const file = path.join(dir, n);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw readError(`cycle record ${file} is not JSON: ${e.message}`); }
  }).sort((a, b) => String(b.cycleId).localeCompare(String(a.cycleId)));
  if (!recs.length) return [];
  const key = a => `${a.code}#${a.issue === undefined || a.issue === null ? '' : a.issue}`;
  return (recs[0].alarms || []).map(a => {
    let first = recs[0];
    for (const r of recs.slice(1)) { if ((r.alarms || []).some(x => key(x) === key(a))) first = r; else break; }
    return { code: a.code, issue: a.issue === undefined ? null : a.issue, detail: a.detail, firstSeen: first.cycleId, at: first.at || null };
  });
}

// refusalApproval(target, packageRules, refusal) -> { approved, by, denied }
// A refused command (session.refused, F0.8) is approved when it matches a rule
// of the target's effective allow list (config.js: shipped, user and target
// layers) or of packageRules (state.packageAllow[<id>]), under reap.js
// ruleMatches, and matches no rule of the target's effective deny list. by is
// the first allow rule that matches, denied the first deny rule; null for none.
function refusalApproval(target, packageRules, refusal) {
  const perms = (target && target.permissions) || {};
  const allow = [...(perms.allow || []), ...(packageRules || [])];
  const match = rule => ruleMatches(rule, refusal.tool, refusal.command);
  const by = allow.find(match) || null;
  const denied = (perms.deny || []).find(match) || null;
  return { approved: Boolean(by) && !denied, by, denied };
}

// refusalsOf(cfg, state, session) -> [{ tool, command, rule, approved, by, denied }]
// Each refusal the session recorded, judged against its own target (the
// launch record's target) and its package's rules. A session whose target is
// not in cfg.targets has no allow list: nothing of it is approved.
function refusalsOf(cfg, state, session) {
  const target = (cfg.targets || []).find(t => t.repo === session.target) || null;
  const pkg = ((state.packageAllow || {})[session.id]) || [];
  return (Array.isArray(session.refused) ? session.refused : []).map(x => ({ ...x, ...refusalApproval(target, pkg, x) }));
}

// The programs whose allow rule lets a worker write a file the lane hook does
// not see (the hook judges Edit and Write only): a rule for one of them is
// never recommended (A0.5b). sed is one with -i or --in-place.
const WRITERS = ['tee', 'cp', 'mv', 'rm', 'dd', 'truncate', 'install', 'ln', 'patch'];

// writesFiles(rule) -> boolean: whether a derived rule (reap.js refusalRule:
// `Bash(<first two words> *)` or `Bash(<word>)`) names one of WRITERS, by the
// program's base name, or `sed` with an in-place flag as its second word.
function writesFiles(rule) {
  // A bare file tool allows every file (A1.0b); one naming a path does not.
  if (/^\s*(?:Write|Edit|NotebookEdit)\s*$/.test(String(rule))) return true;
  // An Edit rule whose path holds a pattern character covers many files.
  const e = /^\s*Edit\((.*)\)\s*$/s.exec(String(rule));
  if (e) return /[*?[\]{}!\\\x00-\x1f\x7f]/.test(e[1]) || e[1].split('/').some(seg => seg === '.' || seg === '..');
  const m = /^Bash\(\s*(\S+)(?:\s+(\S+))?/.exec(String(rule).trim());
  if (!m) return false;
  const program = m[1].replace(/[:)].*$/, '').replace(/^.*\//, '');
  if (WRITERS.includes(program)) return true;
  return program === 'sed' && /^(?:-[A-Za-z]*i|--in-place)/.test(m[2] || '');
}

function readBlocker(session) {
  for (const p of blockerCandidates(session)) {
    if (fs.existsSync(p)) return { path: p, text: fs.readFileSync(p, 'utf8') };
  }
  return null;
}

// The epic's record comments: decision id -> [{ option, at }].
function decisions(comments) {
  const out = new Map();
  for (const c of comments) {
    for (const line of String(c.body || '').split('\n')) {
      const m = RECORD_LINE.exec(line.trim());
      if (!m) continue;
      if (!out.has(m[1])) out.set(m[1], []);
      out.get(m[1]).push({ option: m[2], at: c.created_at || null });
    }
  }
  return out;
}

// Decided: a record of the item, with an option other than one of its holds,
// posted after since. A hold's label is compared as the record step writes it
// (plan(): trailing periods and spaces dropped).
function decidedAfter(byId, item) {
  const holds = item.options.filter(o => o.hold).map(o => o.label.replace(/[.\s]+$/, ''));
  return (byId.get(item.decisionId) || []).some(d => !holds.some(h => d.option === `${h}.` || d.option.startsWith(`${h}. `))
    && (!item.since || !d.at || Date.parse(d.at) >= Date.parse(item.since)));
}

// The line of an issue body that names its dependencies, outside code fences, or null.
function dependencyLine(body) {
  let fenced = false;
  for (const line of String(body || '').split('\n')) {
    if (/^```/.test(line)) { fenced = !fenced; continue; }
    if (!fenced && /\bdepend/i.test(line)) return line.replace(/\*\*/g, '').trim();
  }
  return null;
}

// list(cfg, { store, tracker, state }): state, when given, is read in place of
// store.load() (the cycle's in-memory state).
function list(cfg, { store, tracker, state: given = null }) {
  const state = given || store.load();
  const issuesR = tracker.listIssues(cfg.repo, { label: cfg.programLabel });
  if (!issuesR.ok) throw readError(`issue list for ${cfg.repo} failed: ${issuesR.error}`);
  const issues = issuesR.issues.filter(i => scope.partOf(i.body) === cfg.epic);
  const packages = new Map();
  for (const i of issues) {
    const d = scope.describe(i);
    packages.set(i.number, {
      id: d.id, title: i.title, issue: i, scope: d.scope,
      gate: Boolean(d.scope && d.scope.execution && d.scope.execution.pattern === 'gate-verify'),
    });
  }
  const comments = tracker.listComments(cfg.repo, cfg.epic);
  if (!comments.ok) throw readError(`comments on ${cfg.repo}#${cfg.epic} failed: ${comments.error}`);
  const decided = decisions(comments.comments);

  // A package merged while its worker was parked is no one's question (UW.3).
  const mergedIssue = n => { const p = packages.get(n); return Boolean(p && p.issue.labels.includes('cell:merged')); };
  const parked = Object.values(state.sessions).filter(s => s.status === 'parked' && !mergedIssue(s.issue));
  const held = [...packages.values()].filter(p => String(p.issue.state).toUpperCase() === 'OPEN'
    && p.scope && !p.issue.labels.includes(READY) && !p.issue.labels.includes('cell:merged'));
  const heads = [...new Set([...parked.map(s => s.branch), ...held.flatMap(p => (p.scope.dependsOn || []))])];
  const pulls = [];
  for (const t of cfg.targets) {
    const r = tracker.listPulls(t.repo, heads);
    if (!r.ok) throw readError(`PR list for ${t.repo} failed: ${r.error}`);
    pulls.push(...r.pulls.map(p => ({ ...p, repo: t.repo })));
  }
  const openPr = branch => pulls.filter(p => p.headRefName === branch && String(p.state).toUpperCase() === 'OPEN')
    .reduce((best, p) => (!best || p.number > best.number ? p : best), null);

  const items = [];
  const covered = new Set();
  const askFor = new Map();
  for (const s of parked) {
    const pkg = packages.get(s.issue) || { id: s.id, title: null, gate: false };
    const pr = openPr(s.branch);
    const file = readBlocker(s);
    const base = {
      source: 'blocker', issue: s.issue, package: pkg.id || s.id, title: pkg.title, url: issueUrl(cfg, s.issue),
      gate: pkg.gate, since: s.endedAt || null, pr: pr ? { repo: pr.repo, number: pr.number, url: pr.url || null } : null,
    };
    const unparkSteps = [record(), { kind: 'unpark' }, ...(pr ? [{ kind: 'rework' }] : [])];
    // No BLOCKER.md in the worktree: the next cycle's reap unparks it. Not blocked.
    if (!file) continue;
    covered.add(s.issue);
    const b = parseBlocker(file.text);
    const blocker = { path: file.path, package: b.package, headline: b.headline, fields: b.fields, notes: b.notes };
    base.class = blockerClass(b.fields.class);
    const asks = b.asks.map((a, n) => ({ a, decisionId: a.id || `${base.package} ask ${n + 1}` }));
    const keep = option('keep', 'Keep parked', [record()], { hold: true });
    // An ask's holds: Keep parked, and each parsed option that holds it.
    const askHolds = a => [keep, ...(a.parsed && a.options ? a.options.filter(o => HOLD_OPTION.test(o.text)).map(o => option(o.key, o.text, [record()], { hold: true })) : [])];
    const open = asks.filter(x => !decidedAfter(decided, { decisionId: x.decisionId, since: base.since, options: askHolds(x.a) }));
    // A refusal no rule approves: one item asking for the exact rules (F0.9),
    // listed after the package's asks (A0.5b).
    const asked = refusalsOf(cfg, state, s).filter(x => !x.approved);
    // The rules an ask's answer may carry (--allow): those of the unapproved refusals.
    const allowable = [...new Set(asked.map(x => x.rule))];
    let refusedItem = null;
    if (asked.length) {
      const rules = [...new Set(asked.map(x => x.rule))];
      const writers = rules.filter(writesFiles);
      // About the block, by the test the cycle's refusalStage uses (cycle.js):
      // Class: allow-rule, or no ask. When it is not, and an ask is open, the
      // package waits for that ask: allowing the rule does not unpark it.
      const aboutBlock = base.class === 'allow-rule' || b.asks.length === 0;
      const waits = !aboutBlock && open.length > 0;
      const it = {
        ...base, id: `refused:${base.package}`, decisionId: `${base.package} refused`, blocker, class: 'allow-rule',
        refused: asked.map(x => ({ tool: x.tool, command: x.command, rule: x.rule, ...(x.denied ? { denied: x.denied } : {}) })), rules,
        question: `${base.package} was refused ${asked.length} command${asked.length === 1 ? '' : 's'} that no rule allows. Allow ${rules.join(', ')}?`
          + (writers.length ? ` ${writers.join(', ')} ${writers.length === 1 ? 'lets' : 'let'} the worker write outside its lane.` : ''),
        decideBy: null, costOfWaiting: 'the package stays parked', optionsParsed: true, recommended: waits || writers.length ? 'deny' : 'package',
        options: [
          option('package', `Allow for this package: ${rules.join(', ')}`, [record(), { kind: 'package-allow', rules }, ...(waits ? [] : unparkSteps.slice(1))]),
          option('target', `Allow for this target: ${rules.join(', ')}`, [record(), { kind: 'config-allow', repo: s.target || null, rules }]),
          option('deny', 'Do not allow: the worker does without', [record()], { person: true }),
          option('keep', 'Keep parked', [record()], { hold: true }),
        ],
      };
      if (!decidedAfter(decided, it)) refusedItem = it;
    }
    if (!open.length) {
      items.push({
        ...base, id: `unpark:${s.issue}`, decisionId: `${base.package} unpark`, blocker,
        question: asks.length ? `Every ask of this BLOCKER.md is decided (${asks.map(x => x.decisionId).join(', ')}); BLOCKER.md is still on the branch.` : 'This BLOCKER.md has no ask section.',
        decideBy: null, costOfWaiting: null, optionsParsed: asks.length > 0, raw: asks.length ? null : file.text, recommended: asks.length ? 'unpark' : null,
        options: [
          option(asks.length ? 'unpark' : 'decide', asks.length ? 'Unpark: remove BLOCKER.md' : 'Free-text decision (no ask parsed)', unparkSteps, asks.length ? {} : { freeText: true, noteRequired: true }),
          option('keep', 'Keep parked', [record()], { hold: true }),
        ],
      });
    }
    for (const { a, decisionId } of open) {
      const last = open.length === 1;
      const steps = last ? unparkSteps : [record()];
      const listed = a.parsed && a.options;
      const id = `ask:${decisionId.replace(/\s+/g, '-')}`;
      if (!askFor.has(s.issue)) askFor.set(s.issue, id);
      items.push({
        ...base, id, decisionId, blocker,
        ask: { id: a.id, parsed: a.parsed, ...(a.parsed ? {} : { reason: a.reason }) },
        allowable,
        allowableWriters: allowable.filter(writesFiles),
        question: a.parsed ? a.question : null,
        recommendation: a.parsed ? a.recommendation : null,
        decideBy: a.parsed ? a.decideBy : null,
        costOfWaiting: a.parsed ? a.costOfWaiting : null,
        optionsParsed: Boolean(listed),
        raw: listed ? null : a.raw,
        recommended: listed ? a.recommended : null,
        otherAsks: open.filter(x => x.decisionId !== decisionId).map(x => x.decisionId),
        options: [
          ...(listed
            ? a.options.map(o => (HOLD_OPTION.test(o.text) ? option(o.key, o.text, [record()], { hold: true }) : option(o.key, o.text, steps)))
            : [option('decide', 'Free-text decision (options not parsed)', steps, { freeText: true, noteRequired: true })]),
          option('keep', 'Keep parked', [record()], { hold: true }),
        ],
      });
    }
    if (refusedItem) items.push(refusedItem);
  }

  const alarms = openAlarms(cfg.stateDir);
  for (const it of alarmItems(alarms, { cfg, packages, askItemFor: n => askFor.get(n) || null })) {
    if (decidedAfter(decided, it)) continue;
    if (it.issue) covered.add(it.issue);
    items.push(it);
  }

  const mergedBranch = b => pulls.some(p => p.headRefName === b && String(p.state).toUpperCase() === 'MERGED')
    || [...packages.values()].some(p => p.scope && p.scope.branch === b && p.issue.labels.includes('cell:merged'));
  for (const p of held) {
    if (covered.has(p.issue.number)) continue;
    const deps = (p.scope.dependsOn || []).map(b => ({ branch: b, merged: mergedBranch(b) }));
    const depsMerged = deps.every(d => d.merged);
    items.push({
      id: `held:${p.issue.number}`, source: 'held', decisionId: `${p.id} hold`, issue: p.issue.number, package: p.id, title: p.title,
      url: issueUrl(cfg, p.issue.number), gate: p.gate, since: null, class: 'scope',
      held: { dependsOn: deps, dependencyLine: dependencyLine(p.issue.body), depsMerged },
      question: `${p.id} is open without ${READY}.`,
      decideBy: null, costOfWaiting: null, optionsParsed: true,
      recommended: depsMerged ? 'ready' : 'hold',
      options: [
        option('ready', `Add ${READY} now`, [record(), { kind: 'label', add: READY }]),
        option('hold', 'Keep held', [record()], { hold: true }),
      ],
    });
  }

  items.sort((x, y) => (Number(y.gate) - Number(x.gate))
    || ((x.since === null) - (y.since === null))
    || (x.since && y.since ? Date.parse(x.since) - Date.parse(y.since) : 0)
    || ((x.issue || 0) - (y.issue || 0)));
  // The latch first: no decision moves while the fleet is latched.
  if (state.latched) {
    const it = latchItem(state.latched, completeOf(packages));
    if (!decidedAfter(decided, it)) items.unshift(it);
  }
  items.forEach(withManualSteps);
  // The policy verdict, on the final plans (after withManualSteps). counts: the
  // policy decisions per package so far (state.policyDecisions, kept by the
  // cycle stage that applies them; none before it).
  const counts = state.policyDecisions || {};
  for (const it of items) it.policy = policyVerdict(cfg, it, counts);
  return { items };
}

// The class a BLOCKER.md's **Class:** value names: the value, backticks and a
// trailing period dropped, lower-cased; null when the field is absent or empty.
// A value outside DECISION_CLASSES is kept as written, and policyVerdict reads
// it as unknown.
function blockerClass(value) {
  if (value === null || value === undefined) return null;
  const v = String(value).replace(/`/g, '').replace(/[\s.]+$/, '').trim().toLowerCase();
  return v || null;
}

// policyVerdict(cfg, item, counts) -> "apply" | "stay (<why>)": whether the
// decision policy would apply the item's recommended option. counts maps a
// package id (the item's id when it has none) to the policy decisions taken on
// it. apply needs every one of: decisionPolicy recommended, a known class in
// decisionPolicyAllow, a parsed recommended option that is not a hold and not
// a person's (option.person: a refusal's deny), the package under
// decisionPolicyMaxPerPackage, and only POLICY_STEPS in its plan.
function policyVerdict(cfg, item, counts = {}) {
  const stay = why => `stay (${why})`;
  if (cfg.decisionPolicy !== 'recommended') return stay(`policy ${cfg.decisionPolicy || 'manual'}`);
  if (!item.class) return stay('no class');
  if (!DECISION_CLASSES.includes(item.class)) return stay(`unknown class ${item.class}`);
  if (!(cfg.decisionPolicyAllow || []).includes(item.class)) return stay(`class ${item.class} not allowed`);
  if (item.optionsParsed === false) return stay('options not parsed');
  const o = item.recommended ? (item.options || []).find(x => x.key === item.recommended) : null;
  if (!o) return stay('no recommended option');
  if (o.hold) return stay('recommended option is a hold');
  if (o.person) return stay(`option ${o.key} is for a person`);
  const key = item.package || item.id;
  const max = cfg.decisionPolicyMaxPerPackage;
  if ((counts[key] || 0) >= max) return stay(`cap ${max} reached for ${key}`);
  const other = o.steps.find(st => !POLICY_STEPS.includes(st.kind));
  if (other) return stay(`step ${other.kind}`);
  return 'apply';
}

// blockerState(gitBin, file) -> 'tracked' | 'untracked' | 'absent': whether git
// tracks the BLOCKER.md at file, asked in the file's own directory (inside the
// session's worktree). Throws EREAD when git cannot say.
function blockerState(gitBin, file) {
  if (!fs.existsSync(file)) return 'absent';
  const r = run(gitBin, ['-C', path.dirname(file), 'ls-files', '--error-unmatch', '--', path.basename(file)], { timeoutMs: 120000 });
  if (r.status === 0) return 'tracked';
  if (r.status === 1) return 'untracked';
  throw readError(`git ls-files ${file}: ${why(r)}`);
}

// What the unpark step will do with the BLOCKER.md at file, by its state.
function unparkDetail(gitBin, file) {
  const st = blockerState(gitBin, file);
  if (st === 'untracked') return `delete ${file} (untracked): no commit, no push`;
  if (st === 'absent') return `nothing to remove: ${file} is absent`;
  return `git rm ${file}, commit it alone, plain push`;
}

// The plan of one option: its steps, each with what it will do. by, when set,
// is who decided in place of "coordinator <login>" (POLICY_DECIDER), and the
// record line ends at the option label: the note is then the resume reason only.
// The plan's by is who decided, as the record line and the journal name them.
function plan(cfg, item, key, note, { tracker, now = () => Date.now(), by = null, allow = [] }) {
  const o0 = item.options.find(x => x.key === key);
  // allow: rules the answer grants the package (--allow), an ask's only, each
  // one derived from the package's unapproved refusals. A package-allow step
  // follows the record.
  const rules = [...new Set(allow)];
  if (rules.length) {
    if (!item.ask) throw usageError(`--allow is for an ask item; ${item.id} is not one`);
    const bad = rules.filter(r => !(item.allowable || []).includes(r));
    if (bad.length) throw usageError(`--allow ${bad.join(', ')}: not derived from ${item.package}'s unapproved refusals; its rules are ${(item.allowable || []).join(', ') || 'none'}`);
  }
  const at = o0 ? o0.steps.findIndex(st => st.kind === 'record') + 1 : 0;
  const o = o0 && rules.length ? { ...o0, steps: [...o0.steps.slice(0, at), { kind: 'package-allow', rules }, ...o0.steps.slice(at)] } : o0;
  if (!o) throw usageError(`${item.id} has no option ${JSON.stringify(key)}; its options are ${item.options.map(x => x.key).join(', ') || 'none'}${item.goto ? `; decide ${item.goto} instead` : ''}`);
  const text = typeof note === 'string' ? note.trim() : '';
  if (o.noteRequired && !text) throw usageError(`option ${key} of ${item.id} needs a --note: ${o.freeText ? 'the decision itself' : 'the reason is recorded'}`);
  const me = tracker.login(cfg.repo);
  if (!me.ok) throw readError(`the login gh runs as cannot be read: ${me.error}`);
  const date = new Date(now()).toISOString().slice(0, 10);
  const label = o.freeText ? 'free-text decision' : o.label;
  const decider = by || `coordinator ${me.login}`;
  const body = `${item.decisionId} decided (${decider}, ${date}): ${label.replace(/[.\s]+$/, '')}.${rules.length ? ` Allowed for this package: ${rules.join(', ')}.` : ''}${text && !by ? ` ${text}` : ''}`;
  const steps = o.steps.map(s => {
    if (s.kind === 'record') return { kind: 'record', repo: cfg.repo, issue: cfg.epic, body, detail: `comment on ${cfg.repo}#${cfg.epic}: ${body}` };
    if (s.kind === 'unpark') return { kind: 'unpark', path: item.blocker.path, detail: unparkDetail(cfg.bins.git, item.blocker.path) };
    if (s.kind === 'rework') return { kind: 'rework', repo: item.pr.repo, pr: item.pr.number, login: me.login, detail: `comment on ${item.pr.repo}#${item.pr.number}: REWORK: ${me.login} @ <the pushed head sha>` };
    if (s.kind === 'label') {
      return s.add
        ? { kind: 'label', repo: cfg.repo, issue: item.issue, add: s.add, detail: `add ${s.add} to ${cfg.repo}#${item.issue}` }
        : { kind: 'label', repo: cfg.repo, issue: item.issue, remove: s.remove, detail: `remove ${s.remove} from ${cfg.repo}#${item.issue}` };
    }
    if (s.kind === 'config') return { kind: 'config', key: s.key, from: s.from, to: s.to, detail: `set ${s.key} from ${s.from} to ${s.to} in the fleet config (backup kept)` };
    if (s.kind === 'manual') return { kind: 'manual', url: issueUrl(cfg, item.issue), detail: `re-cut the lane in #${item.issue}'s \`### SCOPE.json\` before the next cycle; this wizard does not edit issue bodies` };
    if (s.kind === 'resume') return { kind: 'resume', reason: text, detail: `fleet resume --reason ${JSON.stringify(text)}` };
    if (s.kind === 'package-allow') return { kind: 'package-allow', package: item.package, rules: s.rules, detail: `add ${s.rules.join(', ')} to ${item.package}'s allow rules (its launches only)` };
    if (s.kind === 'config-allow') return { kind: 'config-allow', repo: s.repo, rules: s.rules, detail: `append ${s.rules.join(', ')} to targets[${s.repo}].permissions.allow in the fleet config (backup kept)` };
    throw new Error(`unknown step kind ${s.kind}`);
  });
  return { option: o, steps, manual: o.manual || null, by: decider };
}

const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;

// runStep -> { ok, ...result } | { ok:false, error }
function runStep(cfg, step, ctx) {
  const { tracker, state, session, configFile } = ctx;
  if (step.kind === 'record') {
    const r = tracker.comment(step.repo, step.issue, step.body);
    return r.ok ? { ok: true, url: r.url || null } : { ok: false, error: r.error };
  }
  if (step.kind === 'unpark') {
    const git = args => run(cfg.bins.git, ['-C', session.worktree, ...args], { timeoutMs: 120000 });
    const rel = path.relative(session.worktree, step.path);
    const head = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (head.status !== 0) return { ok: false, error: `git rev-parse in ${session.worktree}: ${why(head)}` };
    if (head.stdout.trim() !== session.branch) return { ok: false, error: `${session.worktree} is on ${head.stdout.trim()}, not ${session.branch}; nothing changed` };
    let st;
    try { st = blockerState(cfg.bins.git, step.path); } catch (e) { return { ok: false, error: `${e.message}; nothing changed` }; }
    if (st === 'absent') return { ok: true, absent: true };
    if (st === 'untracked') {
      try { fs.unlinkSync(step.path); } catch (e) { return { ok: false, error: `delete ${step.path}: ${e.message}` }; }
      return { ok: true, untracked: true };
    }
    const rm = git(['rm', '-q', '--', rel]);
    if (rm.status !== 0) return { ok: false, error: `git rm ${rel}: ${why(rm)}` };
    const commit = git(['commit', '-q', '-m', `${ctx.item.package}: ${ctx.item.decisionId} decided; BLOCKER.md removed`, '--', rel]);
    if (commit.status !== 0) return { ok: false, error: `git commit: ${why(commit)} (${rel} is removed from the index, not committed)` };
    const sha = git(['rev-parse', 'HEAD']).stdout.trim();
    const push = git(['push', 'origin', `${session.branch}`]);
    if (push.status !== 0) return { ok: false, error: `git push origin ${session.branch}: ${why(push)} (commit ${sha} is local, not pushed)`, sha };
    ctx.pushed = sha;
    return { ok: true, sha };
  }
  if (step.kind === 'rework') {
    let sha = ctx.pushed;
    if (!sha) {
      // The unpark step pushed nothing (BLOCKER.md untracked or absent): the
      // pushed head is origin's, read after a fetch of the branch.
      if (!session) return { ok: false, error: 'no pushed head to name: the unpark step did not push, and the item has no session' };
      const git = args => run(cfg.bins.git, ['-C', session.worktree, ...args], { timeoutMs: 120000 });
      const fetch = git(['fetch', 'origin', `${session.branch}`]);
      if (fetch.status !== 0) return { ok: false, error: `no pushed head to name: git fetch origin ${session.branch}: ${why(fetch)}` };
      const head = git(['rev-parse', '--verify', '-q', `origin/${session.branch}^{commit}`]);
      if (head.status !== 0 || !head.stdout.trim()) return { ok: false, error: `no pushed head to name: git rev-parse origin/${session.branch}: ${why(head)}` };
      sha = head.stdout.trim();
    }
    const body = `REWORK: ${step.login} @ ${sha}`;
    const r = tracker.prComment(step.repo, step.pr, body);
    return r.ok ? { ok: true, url: r.url || null, body } : { ok: false, error: r.error };
  }
  if (step.kind === 'label') {
    const r = step.add ? tracker.addLabel(step.repo, step.issue, step.add) : tracker.removeLabel(step.repo, step.issue, step.remove);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }
  if (step.kind === 'config') {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { return { ok: false, error: `${configFile} cannot be read: ${e.message}` }; }
    const cur = raw[step.key] === undefined ? cfg[step.key] : raw[step.key];
    if (cur !== step.from) return { ok: false, error: `${step.key} is ${cur} in ${configFile}, not ${step.from}; nothing written` };
    try { return { ok: true, ...saveConfigFile(configFile, { ...raw, [step.key]: step.to }) }; }
    catch (e) { return { ok: false, error: e.message }; }
  }
  if (step.kind === 'package-allow') {
    // On the state object the caller holds; the caller saves it.
    state.packageAllow = state.packageAllow || {};
    const have = state.packageAllow[step.package] || [];
    const added = step.rules.filter(x => !have.includes(x));
    state.packageAllow[step.package] = [...have, ...added];
    return { ok: true, added };
  }
  if (step.kind === 'config-allow') {
    if (!configFile) return { ok: false, error: 'no fleet config file to write; nothing written' };
    let raw;
    try { raw = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { return { ok: false, error: `${configFile} cannot be read: ${e.message}` }; }
    const targets = Array.isArray(raw.targets) ? raw.targets : [];
    const at = targets.findIndex(t => t && t.repo === step.repo);
    if (at < 0) return { ok: false, error: `no target ${step.repo} in ${configFile}; nothing written` };
    const perms = targets[at].permissions || {};
    const have = Array.isArray(perms.allow) ? perms.allow : [];
    const added = step.rules.filter(x => !have.includes(x));
    if (!added.length) return { ok: true, added, unchanged: true };
    const next = targets.map((t, i) => (i === at ? { ...t, permissions: { ...perms, allow: [...have, ...added] } } : t));
    try { return { ok: true, added, ...saveConfigFile(configFile, { ...raw, targets: next }) }; }
    catch (e) { return { ok: false, error: e.message }; }
  }
  if (step.kind === 'manual') return { ok: true, manual: true, url: step.url };
  if (step.kind === 'resume') {
    // On the state object the caller holds; the caller saves it.
    const was = resumeLatch(state, step.reason);
    return { ok: true, was };
  }
  return { ok: false, error: `unknown step kind ${step.kind}` };
}

// applyPlan(cfg, item, plan, { state, tracker, configFile }) -> { ok, ran, failed?, notRun?, summary }
// Runs the plan's steps in order on the state object passed in: it takes no
// lock, and loads and saves nothing. The first step that fails stops the plan.
// The caller holds the cycle lock and saves the state.
function applyPlan(cfg, item, p, { state, tracker, configFile }) {
  const session = item.source === 'blocker' ? state.sessions[item.issue] : null;
  const ctx = { tracker, state, session, configFile, item, pushed: null };
  const ran = [];
  for (let n = 0; n < p.steps.length; n++) {
    const s = p.steps[n];
    const r = runStep(cfg, s, ctx);
    ran.push({ step: s.kind, detail: s.detail, ...r });
    if (!r.ok) {
      const notRun = p.steps.slice(n + 1).map(x => x.kind);
      return {
        ok: false, ran, failed: { step: s.kind, n: n + 1, error: r.error }, notRun,
        summary: `${item.id}: step ${n + 1} (${s.kind}) failed: ${r.error}; ran ${ran.filter(x => x.ok).map(x => x.step).join(', ') || 'nothing'}; not run: ${notRun.join(', ') || 'nothing'}`,
      };
    }
  }
  return { ok: true, ran, summary: `${item.id}: applied ${p.option.key} (${ran.map(x => x.step).join(', ')})` };
}

// applyJournaled(cfg, item, plan, { state, tracker, configFile, note, cycleId })
//   -> applyPlan's result, with journalError when a journal write threw.
// applyPlan with the answer journaled around it (J0.8), in
// <cfg.stateDir>/events.jsonl (src/journal.js). Before the plan runs:
// `answered`, or `acknowledged` when the option is a hold, with key (the item
// id), issue, package, by (the plan's: "coordinator <login>", or the stage
// that decided), option, label, and note clipped to JOURNAL_NOTE_MAX. After:
// `applied`, or `failed` with detail naming the step and its error. cycleId is
// the cycle's, when a cycle decided. A journal write that throws never stops
// the plan: its message is returned as journalError, and nothing more is
// written for this answer. Only a caller that applies calls this: a dry run
// and a preview write nothing. The caller holds the cycle lock.
function applyJournaled(cfg, item, p, { state, tracker, configFile, note, cycleId }) {
  const text = typeof note === 'string' ? note.trim() : '';
  const base = {
    key: item.id, issue: item.issue, package: item.package, by: p.by, option: p.option.key,
    label: String(p.option.label).slice(0, JOURNAL_LABEL_MAX), cycleId,
  };
  let journalError = null;
  const write = event => {
    if (journalError !== null) return;
    try { journal.append(cfg.stateDir, event); } catch (e) { journalError = e.message; }
  };
  write({ ...base, type: p.option.hold ? 'acknowledged' : 'answered', note: text ? text.slice(0, JOURNAL_NOTE_MAX) : undefined });
  const out = applyPlan(cfg, item, p, { state, tracker, configFile });
  write(out.ok
    ? { ...base, type: 'applied' }
    : { ...base, type: 'failed', detail: `step ${out.failed.n} (${out.failed.step}): ${out.failed.error}`.slice(0, JOURNAL_DETAIL_MAX) });
  return journalError === null ? out : { ...out, journalError };
}

// isHold(plan): the option is a hold and every step of the plan is a record.
const isHold = p => Boolean(p.option.hold) && p.steps.length > 0 && p.steps.every(s => s.kind === 'record');

// apply(cfg, { item, option, note, apply, configFile }, { store, tracker }) -> { exit, summary, report }
// Under --apply the answer is journaled (applyJournaled); report.journalError
// is set when a journal write threw, and the exit is what it would have been.
function apply(cfg, { item: id, option: key, note, allow = [], apply: doApply = false, configFile }, { store, tracker, now }) {
  const report = { item: id, option: key, dryRun: !doApply };
  const done = (exit, summary) => ({ exit, summary, report });
  let items;
  try { ({ items } = list(cfg, { store, tracker })); }
  catch (e) { if (e.code !== 'EREAD') throw e; report.error = e.message; return done(EXIT.internal, e.message); }
  const item = items.find(i => i.id === id);
  if (!item) { report.error = `no blocked item ${id}; the items are ${items.map(i => i.id).join(', ') || 'none'}`; return done(EXIT.failed, report.error); }
  let p;
  try { p = plan(cfg, item, key, note, { tracker, now, allow }); }
  catch (e) {
    if (e.code === 'EUSAGE') { report.error = e.message; return done(EXIT.usage, e.message); }
    if (e.code === 'EREAD') { report.error = e.message; return done(EXIT.internal, e.message); }
    throw e;
  }
  report.decisionId = item.decisionId;
  report.label = p.option.label;
  report.plan = p.steps.map(s => ({ step: s.kind, detail: s.detail, ...(s.url ? { url: s.url } : {}) }));
  if (p.manual) report.manual = p.manual;
  if (!doApply) return done(EXIT.ok, `dry run: ${p.steps.length} step(s) for ${id} option ${key}; run with --apply to take them`);

  // A hold (#628): a plan of record steps only, on an option with hold: true,
  // reads no state it then writes. It runs without the cycle lock, so one
  // comment is not delayed by a cycle. The state is read and never saved. Its
  // journal lines are safe beside another process's: journal.append writes each
  // line in one write on an O_APPEND descriptor. Every other plan takes the lock.
  if (isHold(p)) {
    const out = applyJournaled(cfg, item, p, { state: store.load(), tracker, configFile, note });
    report.ran = out.ran;
    if (out.journalError) report.journalError = out.journalError;
    if (!out.ok) {
      report.failed = { step: out.failed.step, error: out.failed.error };
      report.notRun = out.notRun;
      return done(EXIT.failed, out.summary);
    }
    return done(EXIT.ok, out.summary);
  }

  const lock = store.lock(cfg.maxCycleMinutes * 60000);
  if (!lock.ok) { report.locked = lock.reason; return done(EXIT.locked, `${lock.reason}; nothing written`); }
  try {
    const state = store.load();
    const before = JSON.stringify(state);
    const out = applyJournaled(cfg, item, p, { state, tracker, configFile, note });
    // Saved only when a step changed it (resume), so a plan with no state step
    // leaves state.json as it was.
    if (JSON.stringify(state) !== before) store.save(state);
    report.ran = out.ran;
    if (out.journalError) report.journalError = out.journalError;
    if (!out.ok) {
      report.failed = { step: out.failed.step, error: out.failed.error };
      report.notRun = out.notRun;
      return done(EXIT.failed, out.summary);
    }
    return done(EXIT.ok, out.summary);
  } finally {
    store.unlock();
  }
}

module.exports = { list, plan, apply, applyPlan, applyJournaled, POLICY_DECIDER, REFUSAL_DECIDER, refusalApproval, refusalsOf, writesFiles, WRITERS, readBlocker, RECORD_LINE, policyVerdict, blockerClass, POLICY_STEPS, ALARM_CLASS, alarmItems, latchItem, withManualSteps, LANE_CHANGE, HOLD_OPTION, alarmOptions, openAlarms, decisions, dependencyLine, EXIT, DECISION_CODES };
