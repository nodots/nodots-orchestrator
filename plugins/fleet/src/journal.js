'use strict';

/*
 * Journal: the record of what happened to each exception (J0.1, epic #545).
 *
 * <stateDir>/events.jsonl holds one JSON object per line, oldest first. The
 * rule: the file is append-only. Fleet adds a line and does nothing else to
 * it: no line is ever rewritten, and fleet never prunes, rotates or truncates
 * the file. A line that was cut short (a torn last line) stays where it is;
 * read skips it and counts it.
 *
 * An event:
 *
 *   { at, type, key, issue, package, by, option, label, note, cycleId, detail }
 *
 *   at       when it happened, ISO 8601 UTC. append sets it when absent.
 *   type     one of TYPES: raised, cleared, answered, applied, failed,
 *            acknowledged. Required.
 *   key      the exception's id. Required. It is the item id src/unblock.js
 *            gives (ask:<id>, alarm:<code>#<issue>, latched, held:<n>,
 *            refused:<id>, unpark:<n>), or parked:<issue>.
 *   issue    the package issue number
 *   package  the package id
 *   by       who answered or acknowledged
 *   option   the option chosen
 *   label    that option's label
 *   note     free text from whoever answered
 *   cycleId  the cycle that saw or did it
 *   detail   free text about the event
 *
 * type and key are required. Every other field is optional and is written
 * only when set: a field that is undefined or null is left out of the line.
 * A field outside the shape is refused, so nothing is dropped unseen.
 *
 * A line is at most MAX_LINE_BYTES bytes of JSON. append refuses a longer one;
 * the caller clips its text. Each append is one write call on a descriptor
 * opened with O_APPEND, so lines from processes writing at once do not mix.
 *
 * No dependency beyond fs and path.
 */

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'events.jsonl';
const TYPES = ['raised', 'cleared', 'answered', 'applied', 'failed', 'acknowledged'];
// The shape, in the order the fields are written.
const FIELDS = ['at', 'type', 'key', 'issue', 'package', 'by', 'option', 'label', 'note', 'cycleId', 'detail'];
const MAX_LINE_BYTES = 8192;
const NEWLINE = 0x0a;

function usageError(msg) { const e = new Error(msg); e.code = 'EUSAGE'; return e; }

const isSet = v => v !== undefined && v !== null;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// The event as it is written: the set fields of the shape, in FIELDS order,
// with at filled in. Throws EUSAGE on an event that may not be written.
function normalize(event) {
  if (!isObject(event)) throw usageError('journal: an event is an object');
  const extra = Object.keys(event).filter(k => !FIELDS.includes(k));
  if (extra.length) throw usageError(`journal: no such event field: ${extra.join(', ')} (the fields are ${FIELDS.join(', ')})`);
  if (!TYPES.includes(event.type)) throw usageError(`journal: no such event type: ${JSON.stringify(event.type)} (the types are ${TYPES.join(', ')})`);
  if (typeof event.key !== 'string' || !event.key) throw usageError('journal: an event needs a key, a non-empty string');
  if (isSet(event.at) && (typeof event.at !== 'string' || Number.isNaN(Date.parse(event.at)))) {
    throw usageError(`journal: at is not a date: ${JSON.stringify(event.at)}`);
  }
  const out = {};
  for (const f of FIELDS) {
    if (f === 'at') out.at = isSet(event.at) ? event.at : new Date().toISOString();
    else if (isSet(event[f])) out[f] = event[f];
  }
  return out;
}

// append(stateDir, event) -> the event written.
// One line appended to <stateDir>/events.jsonl (0600, the directory made when
// absent). Throws EUSAGE, before anything is made or written, on a type
// outside TYPES, a missing key, a field outside the shape, an at that is not a
// date, and a line over MAX_LINE_BYTES.
function append(stateDir, event) {
  const written = normalize(event);
  const json = JSON.stringify(written);
  const bytes = Buffer.byteLength(json);
  if (bytes > MAX_LINE_BYTES) {
    throw usageError(`journal: the event's line is ${bytes} bytes, over the limit of ${MAX_LINE_BYTES}; clip its text`);
  }
  fs.mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, FILE_NAME);
  // a+: O_APPEND | O_CREAT | O_RDWR. The read is of the last byte only.
  const fd = fs.openSync(file, 'a+', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    // A file that does not end in a newline ends in a torn line. The new line
    // starts with a newline then, so it lands on its own line. Two writers
    // that both see the torn end leave a blank line, which read ignores.
    const size = fs.fstatSync(fd).size;
    let torn = false;
    if (size > 0) {
      const last = Buffer.alloc(1);
      torn = fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== NEWLINE;
    }
    const buf = Buffer.from(`${torn ? '\n' : ''}${json}\n`);
    const n = fs.writeSync(fd, buf, 0, buf.length);
    if (n !== buf.length) throw new Error(`journal: short write to ${file}: ${n} of ${buf.length} bytes`);
  } finally { fs.closeSync(fd); }
  return written;
}

// read(stateDir, { since, key, issue, limit }) -> { events, skipped }
// The events oldest first (file order). since (an ISO 8601 string or a Date)
// keeps the events at or after it; key and issue keep the events of that key
// and that issue; limit keeps the newest n of what the other filters keep.
// A line that is not a JSON object is skipped and counted in skipped, never
// thrown; an empty line is neither. No file: { events: [], skipped: 0 }.
function read(stateDir, { since, key, issue, limit } = {}) {
  let sinceMs = null;
  if (isSet(since)) {
    sinceMs = since instanceof Date ? since.getTime() : (typeof since === 'string' ? Date.parse(since) : NaN);
    if (Number.isNaN(sinceMs)) throw usageError(`journal: since is not a date: ${JSON.stringify(since)}`);
  }
  if (isSet(limit) && !(Number.isInteger(limit) && limit >= 0)) {
    throw usageError(`journal: limit is not a count: ${JSON.stringify(limit)}`);
  }
  let text;
  try { text = fs.readFileSync(path.join(stateDir, FILE_NAME), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { events: [], skipped: 0 }; throw e; }

  let events = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { skipped += 1; continue; }
    if (!isObject(ev)) { skipped += 1; continue; }
    if (sinceMs !== null && !(Date.parse(ev.at) >= sinceMs)) continue;
    if (isSet(key) && ev.key !== key) continue;
    if (isSet(issue) && String(ev.issue) !== String(issue)) continue;
    events.push(ev);
  }
  if (isSet(limit)) events = limit === 0 ? [] : events.slice(-limit);
  return { events, skipped };
}

module.exports = { append, read, TYPES, FIELDS, MAX_LINE_BYTES, FILE_NAME };
