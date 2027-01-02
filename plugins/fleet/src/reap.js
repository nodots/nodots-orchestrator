'use strict';

/*
 * Reaping: what happened to each launched session, and what the cycle does
 * about it. Liveness and timeouts are decided here; the rest is a pure
 * classification over observable facts (exit file, BLOCKER.md, the PR list),
 * so the table in the plan has one fixture per row.
 *
 * Nothing here reads HANDOFF.md for routing, runs git stash, or edits a
 * SCOPE.json. A session that filed a BLOCKER.md with a Kind is parked for the
 * coordinator, not relaunched: a tier change cannot clear a tracked-task or a
 * not-before. (This is a documented deviation from coordination.md.)
 */

const fs = require('fs');
const path = require('path');
const { isAlive, sameProcess, signal } = require('./exec');
const scope = require('./scope');

const KINDS = new Set(['tracked-task', 'human-decision', 'external', 'foreign-lease', 'not-before']);

// Any process left in the group session.pid leads (spawnDetached makes every
// worker's wrapper a group leader). The group only, never the pid alone: once
// the leader is gone its pid may belong to a process fleet does not own.
function groupAlive(pid) {
  if (!pid) return false;
  try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readExit(exitPath) {
  try { const t = fs.readFileSync(exitPath, 'utf8').trim(); return t === '' ? null : Number(t); } catch { return null; }
}

// Where a session's BLOCKER.md may be: the worktree root, or its cell directory.
function blockerCandidates(session) {
  return [
    path.join(session.worktree, 'BLOCKER.md'),
    path.join(session.worktree, '.agentic', 'cells', ...String(session.branch).split('/'), 'BLOCKER.md'),
  ];
}

function blockerFor(session) {
  for (const p of blockerCandidates(session)) {
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, 'utf8');
    // Accepts "Kind: x", "**Kind:** x" and "**Kind**: x", as a line or a bullet.
    const field = name => new RegExp(`^\\s*(?:[-*]\\s*)?\\**(?:${name})\\**\\s*:?\\s*\\**\\s*:?\\s*(.+?)\\s*$`, 'im');
    const grab = name => { const m = field(name).exec(text); return m ? m[1].replace(/^`|`$/g, '').trim() : null; };
    const kind = (grab('Kind') || '').toLowerCase().replace(/[^a-z-].*$/, '') || null;
    const ask = grab('Ask|One-line ask|Un-?blocks? when');
    // A date on any of these fields; the first one that is a date wins.
    let notBefore = null;
    for (const name of ['Not before', 'Decide by', 'Reference']) {
      const v = grab(name);
      if (v && /^\d{4}-\d{2}-\d{2}/.test(v)) { notBefore = v.split(/\s/)[0]; break; }
    }
    return { path: p, kind, known: KINDS.has(kind), ask: ask ? ask.trim() : null, notBefore };
  }
  return null;
}

// A PR belongs to a package only when its head branch equals the package
// branch. A title or closing keyword is not evidence: a throwaway PR carrying
// the package id would otherwise be recorded as the package's PR.
function prFor(session, pulls) {
  return (pulls || []).find(p => p.headRefName === session.branch) || null;
}

// ruleMatches(rule, tool, command) -> boolean. Claude Code's permission rule
// forms: a bare tool name matches every use of that tool; `Bash(<prefix> *)`
// and the older `Bash(<prefix>:*)` match the prefix alone or followed by a
// space and more (so `Bash(ps *)` does not match `psql`); `Bash(<exact>)`
// matches that command only. Used by F0.9 to decide whether a rule approves a
// refused command.
//
// A path rule (A1.0b) is `Edit(//<path>)` or `Read(//<path>)`: the `//` is
// Claude Code's absolute form, a leading slash of the path itself after the
// rule's own. One that ends `/**` covers everything under that directory. An
// `Edit(...)` rule covers Write and NotebookEdit; a bare tool name matches as
// above.
const FILE_WRITERS = ['Write', 'Edit', 'NotebookEdit'];
function ruleMatches(rule, tool, command) {
  const m = /^([A-Za-z_][\w-]*)(?:\(([\s\S]*)\))?$/.exec(String(rule).trim());
  if (!m) return false;
  const covers = m[1] === tool || (m[1] === 'Edit' && FILE_WRITERS.includes(tool));
  if (!covers) return false;
  if (m[2] === undefined) return true;
  const cmd = String(command == null ? '' : command).trim();
  const spec = m[2].trim();
  if (m[1] === 'Edit' || m[1] === 'Read') {
    if (!spec.startsWith('//')) return cmd === spec;
    const abs = spec.slice(1);
    if (abs.endsWith('/**')) { const dir = abs.slice(0, -3); return cmd.startsWith(`${dir}/`); }
    return cmd === abs;
  }
  const prefix = spec.endsWith(':*') ? spec.slice(0, -2) : spec.endsWith(' *') ? spec.slice(0, -2) : null;
  if (prefix === null) return cmd === spec;
  const p = prefix.trim();
  return cmd === p || cmd.startsWith(`${p} `);
}

// The narrowest prefix rule that would have allowed a refused use:
// `Bash(<first two words> *)`, `Bash(<word>)` for a one-word command, and the
// bare tool name for any other tool.
//
// A refused Write, Edit or NotebookEdit gives `Edit(/<path>)`, a refused Read
// `Read(/<path>)`, where the path is absolute (its own leading slash makes the
// `//` form). A path that is not absolute keeps the bare tool name.
function refusalRule(tool, command) {
  const file = String(command == null ? '' : command).trim();
  if ((FILE_WRITERS.includes(tool) || tool === 'Read') && file.startsWith('/') && !/[()\0*?[\]{}!\\\x00-\x1f\x7f]/.test(file)
    && !file.split('/').some(seg => seg === '.' || seg === '..')) {
    return `${FILE_WRITERS.includes(tool) ? 'Edit' : 'Read'}(/${file})`;
  }
  if (tool !== 'Bash') return tool;
  const words = String(command == null ? '' : command).trim().split(/\s+/).filter(Boolean);
  return words.length <= 1 ? `Bash(${words[0] || ''})` : `Bash(${words.slice(0, 2).join(' ')} *)`;
}

// What a refused use did, in one string: the Bash command, else the path,
// URL or pattern its input names.
function refusalCommand(input) {
  const i = input && typeof input === 'object' ? input : {};
  for (const k of ['command', 'file_path', 'notebook_path', 'url', 'pattern', 'query']) {
    if (typeof i[k] === 'string') return i[k];
  }
  return null;
}

// lastResult(logPath, fromByte) -> the run's `result` event | null
// The session log holds claude's JSON (one object, or stream-json events one
// per line) mixed with its stderr and fleet's own lines, and a same-attempt
// relaunch appends to it; so only the bytes from fromByte are read, and the
// last line there that parses as a `result` event is the one used. null when
// this run wrote no such line (a crash, a kill).
function lastResult(logPath, fromByte = 0) {
  let buf;
  try { buf = fs.readFileSync(logPath); } catch { return null; }
  const lines = buf.subarray(Math.min(fromByte, buf.length)).toString('utf8').split('\n');
  let result = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('{') || !t.includes('"result"')) continue;
    let ev;
    try { ev = JSON.parse(t); } catch { continue; }
    if (ev && ev.type === 'result') result = ev;
  }
  return result;
}

// authFailure(result) -> the CLI's message | null
// A run that could not authenticate is the host's fault, not the package's
// (#165): an API error on the first turn that cost nothing, and that the
// status (401, 403) or the message says is about authentication. The message
// alone is not enough, since a worker may write about a login; the first three
// alone are not either, since a prompt the API refuses looks the same.
const AUTH_TEXT = /authenticat|oauth|api key|\/login|not logged in/i;
function authFailure(result) {
  if (!result || result.is_error !== true || result.terminal_reason !== 'api_error') return null;
  if (result.total_cost_usd !== 0 || !(result.num_turns <= 1)) return null;
  const text = typeof result.result === 'string' ? result.result.replace(/\s+/g, ' ').trim() : '';
  if (![401, 403].includes(Number(result.api_error_status)) && !AUTH_TEXT.test(text)) return null;
  return (text || `API error ${result.api_error_status}`).slice(0, 300);
}

// refusedIn(result) -> [{ tool, command, rule }] | null: what the run's
// permission rules refused; null without a result.
function refusedIn(result) {
  if (!result) return null;
  const out = [];
  const seen = new Set();
  for (const d of Array.isArray(result.permission_denials) ? result.permission_denials : []) {
    if (!d || typeof d.tool_name !== 'string') continue;
    const command = refusalCommand(d.tool_input);
    const key = `${d.tool_name}\0${command}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tool: d.tool_name, command, rule: refusalRule(d.tool_name, command) });
  }
  return out;
}

function readRefused(logPath, fromByte = 0) { return refusedIn(lastResult(logPath, fromByte)); }

// classify(session, facts) -> { outcome, detail, next }
//   outcome: pr | parked | stopped | escalate | relaunch | vanished | auth
//   next:    'escalate' | 'relaunch' | null
// Pure: facts = { exitCode, blocker, pr, logEmpty, livedMs, lastWriteMs, logBytes, auth }
//   auth:        authFailure's message, or null
//   livedMs:     launch to now, the most the process can have lived
//   lastWriteMs: launch to its last log write, the least it lived (0 if none)
//   logBytes:    what this run wrote to the log
//
// vanished: the record reached `running`, so a process was spawned, and the
// launcher's wrapper writes the exit file on every exit it lives through
// (src/exec.js spawnDetached). No exit file means the wrapper was killed too:
// a supervisor killing its control group, a reboot. A timeout kill also takes
// the wrapper (signal() targets the process group), so a session reap killed
// on timeout is classified by the timeout row, not here.
//
// stopped: a coordinator ran `fleet stop` (src/stop.js), which records
// stopRequested before it signals. The kill is not the worker's failure, so it
// is a relaunch, not an escalation; and it comes before the vanished, timeout
// and exit rows, because the group kill takes the wrapper and leaves no exit
// file. The stop removed agent-ready, so the cycle holds the relaunch until a
// coordinator puts the label back. A PR or a BLOCKER.md the worker left first
// still wins.
//
// auth: the worker's CLI could not authenticate. A relaunch at the same attempt
// and tier, not an escalation; the cycle latches the fleet on it, so the
// relaunch waits for `fleet resume`.
//
// parked with a PR: a worker that opened its PR and then committed a
// BLOCKER.md with a known Kind is parked, so `fleet unblock list` (which reads
// parked sessions only) offers its ask, and the decision's unpark and rework
// steps send it back onto the open PR. Only an open PR: a merged or closed one
// is the outcome whatever the blocker, and a blocker without a known Kind
// leaves the PR the outcome.
function classify(session, facts) {
  const parked = (blocker, pr) => {
    const past = blocker.notBefore && Date.parse(blocker.notBefore) < Date.now();
    const prNote = pr ? `PR #${pr.number}${pr.isDraft ? ' (draft)' : ''} ${pr.state}; ` : '';
    return {
      outcome: 'parked', detail: `${prNote}BLOCKER.md kind=${blocker.kind}${blocker.ask ? `: ${blocker.ask}` : ''}`, next: null,
      alarm: past ? `BLOCKER kind=${blocker.kind} date ${blocker.notBefore} has passed` : null, kind: blocker.kind,
      ...(pr ? { artifact: { type: 'pr', ref: pr.number, state: pr.state } } : {}),
    };
  };
  if (facts.pr) {
    if (facts.blocker && facts.blocker.known && String(facts.pr.state).toUpperCase() === 'OPEN') return parked(facts.blocker, facts.pr);
    const draft = facts.pr.isDraft ? ' (draft)' : '';
    return { outcome: 'pr', detail: `PR #${facts.pr.number}${draft} ${facts.pr.state}`, next: null, artifact: { type: 'pr', ref: facts.pr.number, state: facts.pr.state } };
  }
  if (facts.blocker) {
    if (facts.blocker.known) return parked(facts.blocker, null);
    return { outcome: 'escalate', detail: `BLOCKER.md without a recognized Kind (${facts.blocker.kind || 'none'})`, next: 'escalate', reason: 'blocker:none' };
  }
  if (session.stopRequested) {
    const s = session.stopRequested;
    return { outcome: 'stopped', detail: `stopped by the coordinator at ${s.at}: ${s.reason}`, next: 'relaunch', reason: 'stopped' };
  }
  if (session.status === 'running' && session.pid && !session.killedAt && facts.exitCode === null) {
    const livedSeconds = Math.max(0, Math.round((facts.livedMs || 0) / 1000));
    const livedMinSeconds = Math.min(livedSeconds, Math.max(0, Math.round((facts.lastWriteMs || 0) / 1000)));
    const logBytes = facts.logBytes || 0;
    return {
      outcome: 'vanished', next: 'relaunch', reason: 'worker-vanished',
      detail: `pid ${session.pid} gone with no exit file; lived ${livedMinSeconds}s to ${livedSeconds}s (last log write to reap); log ${logBytes} bytes`,
      vanished: { pid: session.pid, livedSeconds, livedMinSeconds, logBytes },
    };
  }
  if (session.status === 'launching' || (facts.logEmpty && facts.exitCode === null)) {
    return { outcome: 'relaunch', detail: 'process never ran (crash before or at spawn)', next: 'relaunch', reason: 'crash-before-run' };
  }
  if (facts.auth && !session.killedAt) return { outcome: 'auth', detail: `the worker could not authenticate: ${facts.auth}`, next: 'relaunch', reason: 'worker-auth' };
  if (facts.exitCode === 0) return { outcome: 'escalate', detail: 'exit 0 with no PR and no BLOCKER.md', next: 'escalate', reason: 'silent' };
  if (facts.exitCode === 143 || session.killedAt) return { outcome: 'escalate', detail: `killed on timeout (exit ${facts.exitCode})`, next: 'escalate', reason: 'timeout' };
  return { outcome: 'escalate', detail: `exit ${facts.exitCode === null ? 'unknown' : facts.exitCode} with no PR and no BLOCKER.md`, next: 'escalate', reason: `exit:${facts.exitCode === null ? 'unknown' : facts.exitCode}` };
}

// reap(cfg, state, pulls, now) -> { live, reaped[], requests[] }
// Mutates session records in state (status, outcome, termSentAt) and
// state.vanished (package id -> [{ at, attempt, logPath, logSize }], one per
// vanishing inside sessionTimeoutMinutes). Does not save; the
// cycle saves once at the end.
function reap(cfg, state, pulls, now = Date.now(), blockerOnBranch = null) {
  const live = [];
  const reaped = [];
  const requests = [];     // { session, next, reason }
  const timeoutMs = cfg.sessionTimeoutMinutes * 60000;
  const graceMs = cfg.killGraceSeconds * 1000;

  for (const session of Object.values(state.sessions)) {
    // A relaunch the last cycle could not make (lane refused, workspace
    // untrusted, push rejected) is asked for again, so a package is never
    // stranded behind a one-time failure.
    if (session.status === 'retry' && session.retry) {
      // A package whose PR merged while it was held is closed. An open PR
      // does not end the retry: a review or verify failure re-dispatches
      // onto its own open PR.
      const pr = prFor(session, pulls);
      if (pr && String(pr.state).toUpperCase() === 'MERGED') {
        const c = classify(session, { pr });
        session.status = 'closed'; session.outcome = c.outcome; session.endedAt = new Date(now).toISOString();
        delete session.retry;
        reaped.push({ issue: session.issue, id: session.id, attempt: session.attempt, tier: session.tier, ...c });
        continue;
      }
      requests.push({ session, next: session.retry.next, reason: session.retry.reason, retry: true });
      continue;
    }
    // A parked package resumes when the coordinator has recorded the decision
    // and removed BLOCKER.md: no blocker in the worktree and none on the branch
    // head (sync's blockerOnBranch). The relaunch keeps the tier; it is a new
    // dispatch with reason "unparked", not an escalation.
    if (session.status === 'parked') {
      // A package whose PR merged while its worker was parked is settled,
      // whether or not BLOCKER.md is still there: closed with outcome pr, no
      // relaunch, no escalation. The branch and the worktree are not touched.
      const merged = prFor(session, pulls);
      if (merged && String(merged.state).toUpperCase() === 'MERGED') {
        const c = classify(session, { pr: merged });
        session.status = 'closed'; session.outcome = c.outcome; session.endedAt = new Date(now).toISOString();
        reaped.push({ issue: session.issue, id: session.id, attempt: session.attempt, tier: session.tier, ...c });
        continue;
      }
      const onBranch = blockerOnBranch ? blockerOnBranch(session) : false;
      if (!blockerFor(session) && !onBranch) {
        // A package that already has a PR, in any state, is not relaunched.
        const pr = prFor(session, pulls);
        if (pr) {
          const c = classify(session, { pr });
          session.status = 'closed'; session.outcome = c.outcome; session.endedAt = new Date(now).toISOString();
          reaped.push({ issue: session.issue, id: session.id, attempt: session.attempt, tier: session.tier, ...c });
          continue;
        }
        session.status = 'closed'; session.outcome = 'unparked'; session.endedAt = new Date(now).toISOString();
        reaped.push({ issue: session.issue, id: session.id, attempt: session.attempt, tier: session.tier, outcome: 'unparked', detail: 'BLOCKER.md removed; resuming', next: 'unpark' });
        requests.push({ session, next: 'unpark', reason: 'unparked' });
      }
      continue;
    }
    if (!['launching', 'running'].includes(session.status)) continue;

    const leaderAlive = session.pid && isAlive(session.pid) && sameProcess(session.pid, session.procStart);
    // A stop's SIGTERM takes the wrapper first; a worker left in its group
    // until the SIGKILL is still live, and still holds its WIP slot.
    const alive = leaderAlive || (session.stopRequested && groupAlive(session.pid));
    if (alive) {
      const age = now - Date.parse(session.startedAt);
      if (age > timeoutMs) {
        if (!session.termSentAt) { signal(session.pid, 'SIGTERM'); session.termSentAt = new Date(now).toISOString(); session.killedAt = session.termSentAt; }
        else if (now - Date.parse(session.termSentAt) > graceMs) { signal(session.pid, 'SIGKILL'); }
      }
      live.push({ issue: session.issue, id: session.id, pid: session.pid, ageMinutes: Math.round(age / 60000), timingOut: Boolean(session.termSentAt) });
      continue;
    }

    const log = fs.existsSync(session.logPath) ? fs.statSync(session.logPath) : null;
    const logSize = log ? log.size : 0;
    const started = Date.parse(session.startedAt);
    // A same-attempt relaunch appends to the same log, so this run's bytes are
    // the size now less the size when this attempt last vanished.
    const prior = ((state.vanished || {})[session.id] || []).filter(v => v.attempt === session.attempt && v.logPath === session.logPath).pop();
    // The launch records the size it started at; a record without one is from
    // an earlier release.
    const from = Math.max(prior ? prior.logSize : 0, session.logStart || 0);
    const runBytes = Math.max(0, logSize - from);
    // What the run's permission rules refused (F0.8), from this run's bytes only.
    const result = log ? lastResult(session.logPath, from) : null;
    const refused = refusedIn(result);
    if (refused) session.refused = refused;
    const facts = {
      exitCode: readExit(session.exitPath),
      blocker: blockerFor(session),
      pr: prFor(session, pulls),
      logEmpty: logSize === 0,
      livedMs: now - started,
      lastWriteMs: runBytes > 0 ? log.mtimeMs - started : 0,
      logBytes: runBytes,
      auth: authFailure(result),
    };
    const c = classify(session, facts);
    // Two vanishings of one package inside sessionTimeoutMinutes hold it: a
    // worker that keeps being killed from outside will not be saved by a third
    // launch. The history is keyed by package id because a relaunch replaces
    // the session record.
    if (c.outcome === 'vanished') {
      state.vanished = state.vanished || {};
      const recent = (state.vanished[session.id] || []).filter(v => now - Date.parse(v.at) <= timeoutMs);
      recent.push({ at: new Date(now).toISOString(), attempt: session.attempt, logPath: session.logPath, logSize });
      state.vanished[session.id] = recent;
      if (recent.length >= 2) {
        c.next = null;
        c.reason = 'worker-vanished-repeat';
        c.detail += `; vanished ${recent.length} times within ${cfg.sessionTimeoutMinutes} min, holding`;
      }
    }
    session.status = c.outcome === 'parked' ? 'parked' : 'closed';
    session.outcome = c.outcome;
    session.exitCode = facts.exitCode;
    session.endedAt = new Date(now).toISOString();
    reaped.push({ issue: session.issue, id: session.id, attempt: session.attempt, tier: session.tier, ...c, ...(c.outcome === 'auth' ? { logPath: session.logPath, failedAt: new Date(log.mtimeMs).toISOString() } : {}) });
    if (c.next) requests.push({ session, next: c.next, reason: c.reason });
  }
  return { live, reaped, requests };
}

module.exports = { reap, classify, blockerFor, blockerCandidates, prFor, readExit, groupAlive, ruleMatches, refusalRule, readRefused, authFailure, KINDS };
