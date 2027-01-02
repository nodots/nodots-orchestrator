'use strict';

/*
 * The worker status record (epic #364, D0.1): the one format every worker's
 * status travels in, and the rule for whose records are believed.
 *
 *   D-D2  one comment per run on the package issue, edited in place. The
 *         marker is <!-- fleet-worker-status: {json} -->, `<` and `>` escaped
 *         as the cycle summary's (report.js summaryComment), so no value can
 *         end the marker. A run is keyed by issue, worker, attempt and
 *         startedAt (runKey).
 *   D-D3  the record's fields are FIELDS below and no others: no log text, no
 *         path, no hostname. host is the configured label (hostLabel) and is
 *         omitted when none is set. A record with any other field is refused
 *         by render and skipped by parse.
 *   D-D4  a record is believed only from the fleet's coordinators and its
 *         workers' logins (workers.<id>.login), compared ignoring case as
 *         config.js loginKey compares logins.
 *   D-D5  stale: lastSeenAt older than 3 x the record's beatMs.
 *
 * Callers post through upsert, which never throws: a failed status post must
 * never fail a launch, a claim or a cycle.
 */

const MARKER = 'fleet-worker-status';
const MARKER_RE = /<!-- fleet-worker-status: (.*?) -->/g;
const VERSION = 1;
const STATES = new Set(['running', 'exited']);
const FIELDS = ['v', 'id', 'issue', 'worker', 'attempt', 'host', 'state', 'startedAt', 'lastSeenAt', 'beatMs', 'branch', 'exit'];
const EXIT_FIELDS = ['code', 'outcome'];
// A string value is a short single-line label. This bounds a value; what
// keeps paths and log text out (D-D3) is that no field holds one.
const MAX_STRING = 200;

const DEFAULT_HEARTBEAT_MS = 5 * 60 * 1000;
function heartbeatMs(env = process.env) {
  const n = Number(env.FLEET_STATUS_HEARTBEAT_MS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_HEARTBEAT_MS;
}
const HEARTBEAT_MS = heartbeatMs();

const label = v => typeof v === 'string' && v.length > 0 && v.length <= MAX_STRING && !/[\u0000-\u001f\u007f]/.test(v);
const time = v => label(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const count = (v, min) => Number.isInteger(v) && v >= min;

// The record's field check: null when rec is a valid record, else what is wrong.
function problem(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'a record must be an object';
  for (const k of Object.keys(rec)) if (!FIELDS.includes(k)) return `${k} is not a field of the status record`;
  if (rec.v !== VERSION) return `v must be ${VERSION}`;
  if (!label(rec.id)) return 'id must be a short string';
  if (!count(rec.issue, 1)) return 'issue must be a positive integer';
  if (!label(rec.worker)) return 'worker must be a short string';
  if (!count(rec.attempt, 0)) return 'attempt must be a non-negative integer';
  if (rec.host !== undefined && !label(rec.host)) return 'host must be a short string, or absent';
  if (!STATES.has(rec.state)) return `state must be one of ${[...STATES].join(', ')}`;
  if (!time(rec.startedAt)) return 'startedAt must be a time';
  if (!time(rec.lastSeenAt)) return 'lastSeenAt must be a time';
  if (!count(rec.beatMs, 1)) return 'beatMs must be a positive integer';
  if (rec.branch !== null && !label(rec.branch)) return 'branch must be a short string or null';
  if (rec.exit !== null) {
    const e = rec.exit;
    if (!e || typeof e !== 'object' || Array.isArray(e)) return 'exit must be { code, outcome } or null';
    for (const k of Object.keys(e)) if (!EXIT_FIELDS.includes(k)) return `exit.${k} is not a field of the status record`;
    if (e.code !== null && !Number.isInteger(e.code)) return 'exit.code must be an integer or null';
    if (!label(e.outcome)) return 'exit.outcome must be a short string';
  }
  return null;
}

// A checked record in field order, host dropped when absent.
function normal(rec) {
  const out = {};
  for (const k of FIELDS) {
    if (k === 'host' && rec.host === undefined) continue;
    out[k] = k === 'exit' && rec.exit ? { code: rec.exit.code, outcome: rec.exit.outcome } : rec[k];
  }
  return out;
}

// rec -> the marker. Throws on a record that fails the field check.
// The check runs on the record as JSON carries it, so what is checked is what
// is written. A host of null is the same as none.
function render(rec) {
  let r;
  try { r = JSON.parse(JSON.stringify(rec === undefined ? null : rec)); } catch (e) { throw new Error(`worker status: ${e.message}`); }
  if (r && typeof r === 'object' && r.host === null) delete r.host;
  const p = problem(r);
  if (p) throw new Error(`worker status: ${p}`);
  const json = JSON.stringify(normal(r)).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<!-- ${MARKER}: ${json} -->`;
}

// body -> { records, skipped }: every record in the body, in order. A marker
// whose JSON does not parse, or whose record fails the field check, is
// skipped and counted.
function parse(body) {
  const records = [];
  let skipped = 0;
  if (typeof body !== 'string') return { records, skipped };
  for (const m of body.matchAll(MARKER_RE)) {
    let rec;
    try { rec = JSON.parse(m[1]); } catch { skipped += 1; continue; }
    if (problem(rec)) { skipped += 1; continue; }
    records.push(normal(rec));
  }
  return { records, skipped };
}

const runKey = rec => `${rec.issue}/${rec.worker}/${rec.attempt}/${rec.startedAt}`;

// The host label: cfg.hostLabel, else FLEET_HOST_LABEL, else null. Never the
// machine's hostname (D-D3).
function hostLabel(cfg, env = process.env) {
  if (cfg && typeof cfg.hostLabel === 'string' && cfg.hostLabel.trim()) return cfg.hostLabel.trim();
  if (env && typeof env.FLEET_HOST_LABEL === 'string' && env.FLEET_HOST_LABEL.trim()) return env.FLEET_HOST_LABEL.trim();
  return null;
}

// The logins of cfg.workers.<id>.login, in config order; a worker with none is skipped.
function workerLogins(cfg) {
  const ws = cfg && cfg.workers && typeof cfg.workers === 'object' ? cfg.workers : {};
  return Object.values(ws).map(w => w && w.login).filter(l => typeof l === 'string' && l.trim()).map(l => l.trim());
}

// Logins compare ignoring case (config.js loginKey) and ignoring a GitHub
// App's `[bot]` suffix: REST (.user.login, listComments) gives an app's login
// with it and GraphQL (author{login}, listIssueCommentsMany) without it, so
// the same author reads the same through either.
const loginKey = l => String(l).toLowerCase().replace(/\[bot\]$/, '');
const list = v => (Array.isArray(v) ? v : []);

// D-D4: is a record by <login> believed? Only a coordinator's or a worker's.
function trusted(login, { coordinators = [], workerLogins: workers = [] } = {}) {
  if (typeof login !== 'string' || !login) return false;
  const k = loginKey(login);
  return [...list(coordinators), ...list(workers)].some(l => typeof l === 'string' && l && loginKey(l) === k);
}

// D-D5: stale when lastSeenAt is older than 3 x beatMs at <now> (ms or Date).
function isStale(rec, now = Date.now()) {
  const t = now instanceof Date ? now.getTime() : Number(now);
  return t - Date.parse(rec.lastSeenAt) > 3 * rec.beatMs;
}

const failed = error => ({ ok: false, id: null, error: String(error) });

// Post rec on its package issue: with commentId, edit that comment; else find
// this run's record written by this login among the issue's comments and edit
// it, else create one. { login } skips the login read. Returns
// { ok, id, created | edited } or { ok: false, id: null, error }; never throws.
function upsert(tracker, repo, rec, { commentId = null, login = null } = {}) {
  try {
    const body = render(rec);
    if (commentId !== null && commentId !== undefined) {
      const e = tracker.editComment(repo, commentId, body);
      return e.ok ? { ok: true, id: e.id === undefined ? commentId : e.id, edited: true } : failed(`edit of comment ${commentId}: ${e.error}`);
    }
    let me = login;
    if (!me) {
      const l = tracker.login(repo);
      if (!l.ok) return failed(`login: ${l.error}`);
      me = l.login;
    }
    const rows = tracker.listComments(repo, rec.issue);
    if (!rows.ok) return failed(`comments on ${repo}#${rec.issue}: ${rows.error}`);
    // Rows that carry no login (Gitea's, before D0.2) cannot show which
    // record is this login's: creating anyway would post a new comment every
    // heartbeat. Refuse instead.
    if (rows.comments.some(c => !c || !Object.hasOwn(c, 'login'))) return failed(`comments on ${repo}#${rec.issue} carry no author login; cannot find this run's record`);
    const key = runKey(rec);
    const mine = rows.comments.find(c => c && typeof c.login === 'string' && loginKey(c.login) === loginKey(me)
      && parse(c.body).records.some(r => runKey(r) === key));
    if (mine) {
      const e = tracker.editComment(repo, mine.id, body);
      return e.ok ? { ok: true, id: mine.id, edited: true } : failed(`edit of comment ${mine.id}: ${e.error}`);
    }
    const c = tracker.comment(repo, rec.issue, body);
    return c.ok ? { ok: true, id: c.id === undefined ? null : c.id, created: true } : failed(`comment on ${repo}#${rec.issue}: ${c.error}`);
  } catch (e) {
    return failed(e && e.message ? e.message : e);
  }
}

module.exports = { render, parse, runKey, hostLabel, workerLogins, trusted, upsert, isStale, heartbeatMs,
  HEARTBEAT_MS, FIELDS, MARKER };
