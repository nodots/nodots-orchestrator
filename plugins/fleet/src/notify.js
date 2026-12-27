'use strict';

/*
 * Notices: one desktop notice and one ntfy message per new event, per channel
 * (decisions N-D1, N-D2 and N-D4 on epic #445).
 *
 * The cycle is the only source. Under --apply it calls afterCycle at every
 * return after the lock: the events that hold now (eventsOf) are sent on each
 * channel whose flag in <stateDir>/notified.json is not yet set. Only a full
 * cycle prunes the events that no longer hold, so an event that recurs is
 * noticed again; an early return only adds. Every send lands in
 * report.notices; a failed one raises notice-failed, which is never a notice.
 *
 * The ntfy token is read from the variable notify.ntfy.tokenEnv names, refused
 * unless it matches TOKEN, and handed to curl on stdin as a --config line.
 * It is never on an argv, in the report, or in a file.
 */

const fs = require('fs');
const path = require('path');
const { run } = require('./exec');
const { atomicWrite } = require('./store');
const { defaultColor } = require('./palette');

// Alarm codes that are never a notice: notice-failed (its own failure), locked
// (no cycle ran), latched (the latch is its own event), wip-cap (not a fault)
// and no-movement (the streak and the latch cover it).
const NOT_NOTICED = new Set(['notice-failed', 'locked', 'latched', 'wip-cap', 'no-movement']);
const TOKEN = /^[A-Za-z0-9_.-]+$/;
const BODY_MAX = 2000;
const CHANNELS = ['ntfy', 'desktop'];

const clip = (s, n) => { const t = String(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const headerValue = v => String(v).replace(/[\r\n]/g, '');

// eventsOf(report, state) -> [{ key, title, body, view, issue? }], one per key:
// each alarm, each parked session, each policy decision (report.decided), the latch.
function eventsOf(report, state) {
  const out = [];
  const seen = new Set();
  const add = e => { if (!seen.has(e.key)) { seen.add(e.key); out.push(e); } };
  for (const a of (report && report.alarms) || []) {
    if (NOT_NOTICED.has(a.code)) continue;
    const has = a.issue !== undefined && a.issue !== null;
    add({
      key: `alarm:${a.code}:${has ? a.issue : '-'}`,
      title: `alarm ${a.code}${has ? ` on #${a.issue}` : ''}`,
      body: clip(`${a.code}: ${a.detail === undefined || a.detail === null ? '' : a.detail}`, BODY_MAX),
      view: 'alarms',
      ...(has ? { issue: a.issue } : {}),
    });
  }
  for (const s of Object.values((state && state.sessions) || {})) {
    if (!s || s.status !== 'parked') continue;
    const p = ((report && report.parked) || []).find(x => x.issue === s.issue);
    add({
      key: `parked:${s.issue}`,
      title: `parked ${s.id} #${s.issue}`,
      body: clip(`${s.id} (#${s.issue}) is parked and waits on a decision${p && p.detail ? `: ${p.detail}` : ''}`, BODY_MAX),
      view: 'board',
      issue: s.issue,
    });
  }
  // Each decision the decide stage applied (cycle.js decideStage, F0.7).
  for (const d of (report && !report.dryRun && report.decided) || []) {
    const has = d.issue !== undefined && d.issue !== null;
    add({
      key: `decided:${d.id}`,
      title: `decided ${d.id}${has ? ` on #${d.issue}` : ''}`,
      body: clip(`${d.id}${d.package ? ` (${d.package})` : ''} decided by policy recommended: ${d.option} (${d.label}), class ${d.class}`, BODY_MAX),
      view: 'board',
      ...(has ? { issue: d.issue } : {}),
    });
  }
  if (state && state.latched) {
    add({ key: 'latched', title: 'fleet latched', body: clip(`latched at ${state.latched.at}: ${state.latched.reason}`, BODY_MAX), view: 'alarms' });
  }
  return out;
}

// link(cfg, view) -> <uiUrl>#view=<view>[&fleet=<fleetId>], or null without uiUrl.
function link(cfg, view) {
  const n = cfg.notify;
  if (!n || !n.uiUrl) return null;
  const frag = new URLSearchParams({ view });
  if (n.fleetId) frag.set('fleet', n.fleetId);
  return `${n.uiUrl.replace(/#.*$/, '')}#${frag}`;
}

const failure = (r, what) => r.error || r.stderr.trim().split('\n')[0] || `${what} exited ${r.status}`;

// The ntfy emoji tag of a fleet color (G0.5), for the names that have one.
// ntfy shows a tag it knows as an emoji before the title, and any other tag
// as text under the message.
const NTFY_EMOJI = Object.freeze({
  red: 'red_circle', orange: 'orange_circle', gold: 'yellow_circle', green: 'green_circle',
  blue: 'large_blue_circle', purple: 'purple_circle', brown: 'brown_circle',
});

// ntfyTags(cfg) -> the Tags header value: the fleet color's name (cfg.color,
// or the default of its repo and epic), then its emoji tag when it has one.
function ntfyTags(cfg) {
  const name = cfg.color || defaultColor(cfg.repo, cfg.epic);
  const emoji = Object.prototype.hasOwnProperty.call(NTFY_EMOJI, name) ? NTFY_EMOJI[name] : null;
  return emoji ? `${name},${emoji}` : name;
}

// sendNtfy(cfg, { title, body, click }) -> { ok, error? }
function sendNtfy(cfg, { title, body, click }) {
  const n = cfg.notify && cfg.notify.ntfy;
  if (!n) return { ok: false, error: 'notify.ntfy is not configured' };
  let input = '';
  if (n.tokenEnv) {
    const t = process.env[n.tokenEnv];
    if (!t) return { ok: false, error: `${n.tokenEnv} is not set; the ntfy send is refused` };
    if (!TOKEN.test(t)) return { ok: false, error: `the token in ${n.tokenEnv} has a character outside [A-Za-z0-9_.-]; the ntfy send is refused` };
    input = `header = "Authorization: Bearer ${t}"\n`;
  }
  const args = ['-sS', '--fail', '--max-time', '10', '--config', '-', '-H', `Title: ${headerValue(title)}`, '-H', `Tags: ${headerValue(ntfyTags(cfg))}`];
  if (click) args.push('-H', `Click: ${headerValue(click)}`);
  args.push('--data-raw', String(body), '--', `${n.server.replace(/\/+$/, '')}/${n.topic}`);
  const r = run(cfg.bins.curl, args, { input, timeoutMs: 20000 });
  return r.status === 0 && !r.error ? { ok: true } : { ok: false, error: failure(r, 'curl') };
}

// sendDesktop(cfg, { title, body, click }) -> { ok, error? }. Title and body on argv only.
function sendDesktop(cfg, { title, body, click }, platform = process.platform) {
  const text = click ? `${body}\n${click}` : body;
  const mac = platform === 'darwin';
  const bin = cfg.bins.notifier || (mac ? 'osascript' : 'notify-send');
  const args = mac
    ? ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, text]
    : ['--', title, text];
  const r = run(bin, args, { timeoutMs: 15000 });
  return r.status === 0 && !r.error ? { ok: true } : { ok: false, error: failure(r, bin) };
}

// afterCycle(cfg, store, report, state, { full }): nothing without cfg.notify.
function afterCycle(cfg, store, report, state, { full = false } = {}) {
  if (!cfg.notify) return;
  report.notices = report.notices || [];
  const alarm = (code, detail, issue) => report.alarms.push({ code, detail, issue });
  const file = path.join(store.dir, 'notified.json');
  let record = {};
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('not a JSON object');
  } catch (e) {
    if (e.code !== 'ENOENT') {
      alarm('notice-failed', `${file} cannot be read (${e.message}); no notice was sent. Remove it to notice every current event again`);
      return;
    }
    record = {};
  }
  const channels = CHANNELS.filter(c => (c === 'ntfy' ? Boolean(cfg.notify.ntfy) : cfg.notify.desktop === true));
  const prefix = cfg.notify.fleetId ? `fleet ${cfg.notify.fleetId}` : 'fleet';
  const events = eventsOf(report, state);
  for (const e of events) {
    const was = record[e.key] || {};
    const now = {};
    const msg = { title: `${prefix}: ${e.title}`, body: e.body, click: link(cfg, e.view) };
    for (const ch of channels) {
      if (was[ch] === true) { now[ch] = true; continue; }
      const sent = ch === 'ntfy' ? sendNtfy(cfg, msg) : sendDesktop(cfg, msg);
      now[ch] = sent.ok;
      report.notices.push(sent.ok ? { key: e.key, channel: ch, ok: true } : { key: e.key, channel: ch, ok: false, error: sent.error });
      if (!sent.ok) alarm('notice-failed', `the ${ch} notice for ${e.key} failed: ${sent.error}; the next cycle sends it again`, e.issue);
    }
    record[e.key] = now;
  }
  if (full) {
    const current = new Set(events.map(e => e.key));
    for (const k of Object.keys(record)) if (!current.has(k)) delete record[k];
  }
  atomicWrite(file, JSON.stringify(record, null, 2) + '\n', 0o600);
}

module.exports = { eventsOf, afterCycle, sendNtfy, sendDesktop, link, ntfyTags, NOT_NOTICED };
