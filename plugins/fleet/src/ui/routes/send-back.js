'use strict';

// The Now view's send-back (A1.2): a red PR whose worker has stopped goes back
// to its worker with a note. The route posts the comment the cycle already acts
// on (src/rework.js); it starts no cycle, and the worker goes back at the next
// one. It is not `fleet relaunch`: the cycle's own rework stage decides, once
// per comment.
//
//   POST /api/fleets/:id/actions/send-back   body { issue, head, note }
//        The package's PR gets one comment: the note, a blank line, and
//        `REWORK: <login> @ <head>`, <login> being the account gh runs as.
//        Through the action runner (one action at a time, 409 naming the
//        running one; one line in ui-actions.jsonl). Each send-back is a
//        comment, so a second one at the same head sends the worker back again.
//
// 400 for a body that is not { issue, head, note }: issue a positive integer,
// head 40 lowercase hexadecimal characters, note a non-blank string of at most
// 2000 characters with no NUL and no line that starts `REWORK:`, `VERIFIED:`,
// `REVIEWED:` or `Review by` (fleet acts on such a line). A line starts after
// \n, \r, U+2028 or U+2029: the marker patterns (stamp.js, rework.js) use the m
// flag, and JavaScript's line terminators are those four.
//
// 409 with the reason, and nothing written, when: the package has no open PR;
// the head is not the one in the body (the list's, then the PR read fresh); the
// PR is on a forge this machine cannot name the author for; there is no session
// record on this machine, or its status is not `closed` (rework.js acts on no
// other); the fleet is latched; the package has no agent-ready label (read
// fresh); or it is at maxEscalations, where the cycle uses up the marker and
// launches nothing (cycle.js). A peer is a 403 (actions.js).
const { model, httpError } = require('../model');
const { runExclusive, running } = require('../actions');
const { Tracker } = require('../../tracker');

const MAX_NOTE = 2000;
const SHA = /^[0-9a-f]{40}$/;
// A line of the note that fleet would read: the marker patterns, anchored to a
// line start after any of the four terminators the m flag knows.
const MARKER_LINE = /(?:^|[\n\r\u2028\u2029])(REWORK:|VERIFIED:|REVIEWED:|Review by)/;

const short = sha => String(sha).slice(0, 7);

function bodyOf(json) {
  const b = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  const usage = 'send-back needs a body { "issue": <issue number>, "head": "<40-character head sha>", "note": "<what to change>" }';
  if (!Number.isSafeInteger(b.issue) || b.issue <= 0) throw httpError(400, `${usage}; issue must be a positive integer`);
  if (typeof b.head !== 'string' || !SHA.test(b.head)) throw httpError(400, `${usage}; head must be 40 lowercase hexadecimal characters`);
  if (typeof b.note !== 'string' || !b.note.trim()) throw httpError(400, `${usage}; note must be a non-blank string`);
  if (b.note.length > MAX_NOTE) throw httpError(400, `note is ${b.note.length} characters; the limit is ${MAX_NOTE}`);
  if (b.note.includes('\0')) throw httpError(400, 'note must not contain a NUL character');
  const m = MARKER_LINE.exec(b.note);
  if (m) throw httpError(400, `note has a line that starts ${m[1]}; fleet acts on such a line, so it is not sent. Start the line otherwise`);
  return { issue: b.issue, head: b.head, note: b.note };
}

module.exports = [
  {
    method: 'POST',
    path: '/api/fleets/:id/actions/send-back',
    handler: async ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      running(fleet);   // a peer is a 403 before the body is read
      const { issue, head, note } = bodyOf(json);
      const cur = running(fleet);
      if (cur) throw httpError(409, `fleet ${fleet.id}: ${cur.action} is running (started ${cur.at}); one action at a time`);
      const p = (await model.packages(fleet, { refresh: true })).packages.find(r => r.issue === issue);
      if (!p) throw httpError(404, `#${issue} is not a package of epic #${fleet.config.epic}`);
      const pr = p.pr && p.pr.state === 'OPEN' ? p.pr : null;
      if (!pr) throw httpError(409, `${p.id} (#${p.issue}) has no open PR to send back`);
      if (pr.head !== head) throw httpError(409, `${pr.repo}#${pr.number} is at ${short(pr.head)}, not ${short(head)}; it moved since you looked, so nothing was done`);

      const cfg = fleet.config;
      const tracker = new Tracker(cfg.bins, cfg.forges);
      const v = tracker.viewPull(pr.repo, pr.number);
      if (!v.ok) throw httpError(502, `${pr.repo}#${pr.number} could not be read: ${v.error}; nothing was sent`);
      if (String(v.pull.state).toUpperCase() !== 'OPEN') throw httpError(409, `${pr.repo}#${pr.number} is ${v.pull.state}, not open`);
      if (v.pull.headRefOid !== head) throw httpError(409, `${pr.repo}#${pr.number} is at ${short(v.pull.headRefOid)}, not ${short(head)}; it moved since you looked, so nothing was done`);

      const snap = model.sessions(fleet);
      const s = snap.sessions.find(x => x.issue === issue);
      const why = [];
      if (snap.latched) why.push(`the fleet is latched (${snap.latched.reason || 'no reason recorded'}); nothing launches until it is resumed`);
      if (!s) why.push('there is no session record for it on this machine, so nobody can be sent back');
      else if (s.status !== 'closed') why.push(`its session is ${s.status}, and the cycle sends back only a closed one`);
      const iv = tracker.viewIssue(cfg.repo, issue);
      if (!iv.ok) throw httpError(502, `#${issue} could not be read: ${iv.error}; nothing was sent`);
      if (!(iv.issue.labels || []).map(l => (typeof l === 'string' ? l : l.name)).includes('agent-ready')) why.push('it has no agent-ready label, and the cycle re-dispatches none without it');
      const prior = (snap.dispatches && snap.dispatches[p.id]) || [];
      const escalations = Math.max(0, prior.length - 1);
      if (escalations >= cfg.maxEscalations) why.push(`it has been re-dispatched ${escalations} time(s), the limit (maxEscalations); the cycle would use up the comment and launch nothing`);
      if (why.length) throw httpError(409, `${p.id} (#${issue}) is not sent back: ${why.join('; ')}`);

      const who = tracker.login(pr.repo);
      if (!who.ok) throw httpError(502, `the login gh runs as on ${pr.repo} could not be read: ${who.error}; nothing was sent`);
      const text = `${note.replace(/\s+$/, '')}\n\nREWORK: ${who.login} @ ${head}\n`;
      return runExclusive(fleet, 'send-back', async () => {
        const c = tracker.prComment(pr.repo, pr.number, text);
        const args = ['gh', 'pr', 'comment', String(pr.number), '--repo', pr.repo];
        if (!c.ok) return { args, exit: 1, stdoutTail: '', stderrTail: String(c.error || '').slice(-4096) };
        return { args, exit: 0, stdoutTail: `commented on ${pr.repo}#${pr.number}; ${p.id} goes back to its worker at the next cycle, which this does not start`, url: c.url, goesBack: 'at the next cycle' };
      });
    },
  },
];
