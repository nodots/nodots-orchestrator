'use strict';

/*
 * The BLOCKER.md parser of `fleet unblock` (src/unblock.js). Pure: text in,
 * structure out, no file or process access.
 *
 * parseBlocker(text) -> {
 *   package, headline,            from "# BLOCKER: <package> — <headline>"
 *   fields: { bucket, kind, class, reference, owner, unblocksWhen },   null when absent
 *                                 (class: the decision class, F0.6; src/unblock.js reads it)
 *   asks: [ask],                  one per "<id>: ..." paragraph under "## The ask"
 *   notes: [string],              any other paragraph under "## The ask"
 * }
 *
 * A header field is "**Name:** value"; a value that wraps onto the following
 * lines (up to a blank line, the next field or a heading) is joined with spaces.
 *
 * An ask is one paragraph whose first line starts "<id>: ", its lines joined.
 * The contract form is
 *   <id>: <question, options inline> : <recommendation> : decide-by <event> : cost-of-waiting <what>
 * and the labeled form some workers write is
 *   <id>: <question> Options: (a) ... Recommendation: ... Decide-by: ... Cost-of-waiting: ...
 * A parsed ask is
 *   { id, parsed: true, raw, question, options, recommendation, recommended, decideBy, costOfWaiting }
 * options is [{ key, text }] from "(a) ... (b) ..." (after "Options:" or in the
 * question) or from "(options: x | y | z)" (keys a, b, c in order); null when
 * the ask has no such list. recommended is the key the recommendation names:
 * "(b)" at its start (after "recommend"), or, for an "(options: ...)" list,
 * the one option whose first word is the recommendation's first word; else null.
 * Nothing is guessed past that: an ask whose fields cannot be found is
 *   { id, parsed: false, raw, reason }
 * and an ask section with no "<id>: " paragraph is one such ask with id null.
 */

const FIELDS = { bucket: 'Bucket', kind: 'Kind', class: 'Class', reference: 'Reference', owner: 'Owner', unblocksWhen: 'Un-blocks when' };
const ASK_START = /^([A-Z][A-Za-z0-9.]*-[A-Za-z0-9]+):\s+/;
const NO_FIELDS = 'no recommendation, decide-by and cost-of-waiting fields';
const NO_ASK = 'no line of the form <id>: <question> : <recommendation> : decide-by <event> : cost-of-waiting <what>';

const clean = s => String(s).replace(/\s+/g, ' ').trim();
// A trailing period or semicolon ends a sentence or a list item; it is not part of the value.
const trimEnd = s => clean(s).replace(/[\s;.]+$/, '');

function header(lines) {
  const m = /^#\s+BLOCKER:\s*(.*?)\s+[—–-]+\s+(.*)$/.exec(lines.find(l => /^#\s+BLOCKER:/.test(l)) || '');
  return m ? { package: m[1].trim(), headline: m[2].trim() } : { package: null, headline: null };
}

function fields(lines) {
  const out = Object.fromEntries(Object.keys(FIELDS).map(k => [k, null]));
  const fieldLine = /^\s*\*\*([^*]+?):\*\*\s*(.*)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = fieldLine.exec(lines[i]);
    if (!m) continue;
    const key = Object.keys(FIELDS).find(k => FIELDS[k].toLowerCase() === m[1].trim().toLowerCase());
    if (!key || out[key] !== null) continue;
    const parts = [m[2]];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim() || fieldLine.test(l) || /^#/.test(l)) break;
      parts.push(l);
    }
    out[key] = clean(parts.join(' '));
  }
  return out;
}

// The paragraphs of the "## The ask" section, each its lines joined; null when
// the file has no such section.
function askParagraphs(lines) {
  const start = lines.findIndex(l => /^##\s+The ask\s*$/i.test(l));
  if (start < 0) return null;
  const paras = [];
  let cur = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^#{1,2}\s/.test(l)) break;
    if (!l.trim()) { if (cur.length) paras.push(cur); cur = []; continue; }
    cur.push(l);
  }
  if (cur.length) paras.push(cur);
  return paras.map(p => clean(p.join(' ')));
}

// "(a) x (b) y ..." in text -> [{ key, text }], the markers taken in order a, b,
// c ... only; fewer than two is no list (null). A marker counts at the start of
// the text or after whitespace or ; or ,.
function letterOptions(text) {
  const re = /(^|[\s;,])\(([a-z])\)\s/g;
  const marks = [];
  let expect = 'a';
  let m;
  while ((m = re.exec(text))) {
    if (m[2] !== expect) continue;
    marks.push({ key: m[2], at: m.index + m[1].length, body: m.index + m[0].length });
    expect = String.fromCharCode(expect.charCodeAt(0) + 1);
  }
  if (marks.length < 2) return null;
  return marks.map((k, i) => ({
    key: k.key,
    text: trimEnd(text.slice(k.body, i + 1 < marks.length ? marks[i + 1].at : text.length)).replace(/,?\s+(?:or|and)$/, ''),
  }));
}

// The question and options of an ask body (the text before its recommendation).
function splitBody(body) {
  // (options: x | y | z), with its closing parenthesis found by depth.
  const po = /\(options:\s*/i.exec(body);
  if (po) {
    let depth = 1, i = po.index + po[0].length;
    for (; i < body.length && depth; i++) { if (body[i] === '(') depth++; else if (body[i] === ')') depth--; }
    if (depth === 0) {
      const items = body.slice(po.index + po[0].length, i - 1).split(/\s+\|\s+/).map(trimEnd).filter(Boolean);
      if (items.length >= 2) {
        return {
          question: clean(`${body.slice(0, po.index)} ${body.slice(i)}`),
          options: items.map((text, n) => ({ key: String.fromCharCode(97 + n), text })),
          pipe: true,
        };
      }
    }
  }
  const lead = /(^|\s)Options:\s*/i.exec(body);
  if (lead) {
    const options = letterOptions(body.slice(lead.index + lead[0].length));
    if (options) return { question: clean(body.slice(0, lead.index)), options };
  }
  const first = /(^|\s)\(a\)\s/.exec(body);
  if (first) {
    const options = letterOptions(body.slice(first.index + first[1].length));
    if (options) return { question: clean(body.slice(0, first.index)), options };
  }
  return { question: clean(body), options: null };
}

// The option a recommendation names, or null.
function recommendedKey(rec, options, pipe) {
  if (!options) return null;
  const text = rec.replace(/^recommend(?:ation)?:?\s*/i, '');
  const m = /^\(([a-z])\)/.exec(text);
  if (m) return options.some(o => o.key === m[1]) ? m[1] : null;
  if (!pipe) return null;
  const word = s => (s.toLowerCase().match(/^[a-z0-9-]+/) || [null])[0];
  const w = word(text);
  const hits = w ? options.filter(o => word(o.text) === w) : [];
  return hits.length === 1 ? hits[0].key : null;
}

function parseAsk(raw) {
  const m = ASK_START.exec(raw);
  const id = m[1];
  const rest = raw.slice(m[0].length);
  let body, rec, decideBy, cost;
  const segs = rest.split(/\s+:\s+/);
  const di = segs.findIndex(s => /^decide-by\b/i.test(s));
  if (di === 2 && segs.length === 4 && /^cost-of-waiting\b/i.test(segs[3])) {
    [body, rec] = segs;
    decideBy = segs[2].replace(/^decide-by:?\s*/i, '');
    cost = segs[3].replace(/^cost-of-waiting:?\s*/i, '');
  } else {
    const l = /^(.*?)\s*\bRecommendation:\s*(.*?)\s*\bDecide-by:\s*(.*?)\s*\bCost-of-waiting:\s*(.*)$/is.exec(rest);
    if (!l) return { id, parsed: false, raw, reason: NO_FIELDS };
    [, body, rec, decideBy, cost] = l;
  }
  const { question, options, pipe } = splitBody(body);
  const recommendation = trimEnd(rec);
  return {
    id,
    parsed: true,
    raw,
    question,
    options,
    recommendation,
    recommended: recommendedKey(recommendation, options, pipe),
    decideBy: trimEnd(decideBy),
    costOfWaiting: trimEnd(cost),
  };
}

function parseBlocker(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const paras = askParagraphs(lines);
  const asks = [];
  const notes = [];
  for (const p of paras || []) (ASK_START.test(p) ? asks : notes).push(p);
  const parsed = asks.map(parseAsk);
  if (paras && paras.length && !parsed.length) {
    return { ...header(lines), fields: fields(lines), asks: [{ id: null, parsed: false, raw: paras.join('\n\n'), reason: NO_ASK }], notes: [] };
  }
  return { ...header(lines), fields: fields(lines), asks: parsed, notes };
}

module.exports = { parseBlocker, parseAsk };
