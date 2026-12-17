'use strict';

/*
 * A BLOCKER.md read for a person deciding: the header fields and each ask of
 * "## The ask", per references/coordination.md:
 *
 *   <id>: <question, options inline> : <recommendation> : decide-by <event> :
 *   cost-of-waiting <what stalls>
 *
 * Options are read from "(options: a | b)" in the question. An ask that does
 * not follow the format is kept whole as its question, so nothing the worker
 * wrote is lost. Pure.
 */

function field(text, name) {
  const m = new RegExp(`^\\*\\*${name}:\\*\\*\\s*(.+(?:\\n(?!\\*\\*|#|\\s*$).+)*)`, 'm').exec(text);
  return m ? m[1].replace(/\s*\n\s*/g, ' ').trim() : null;
}

// The span of "(options: ...)" with its parentheses balanced, or null.
function optionsSpan(text) {
  const at = text.search(/\(options:/i);
  if (at < 0) return null;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return { start: at, end: i + 1, inner: text.slice(at + '(options:'.length, i) };
  }
  return null;
}

// The options of a question: "(options: a | b)", or "Options: (a) x; (b) y".
// -> { question (without the options), options: [{ key, text }] }
function optionsOf(question) {
  const span = optionsSpan(question);
  if (span) {
    const options = span.inner.split(/\s*\|\s*/).map(x => x.trim()).filter(Boolean).map((t, i) => ({ key: String.fromCharCode(97 + i), text: t }));
    return { question: (question.slice(0, span.start) + question.slice(span.end)).replace(/\s+/g, ' ').trim(), options };
  }
  const m = /\boptions?:\s*(?=\(a\))/i.exec(question);
  if (!m) return { question, options: [] };
  const list = question.slice(m.index + m[0].length);
  const options = list.split(/\s*(?=\([a-z]\)\s)/).map(x => /^\(([a-z])\)\s+([\s\S]*?)[;,.]?\s*$/.exec(x.trim())).filter(Boolean).map(x => ({ key: x[1], text: x[2].replace(/;\s*$/, '').trim() }));
  return { question: question.slice(0, m.index).trim(), options };
}

// The option a recommendation names: "(b)", else the one sharing the most of
// its words of four letters or more with it: at least two, and a quarter of
// the option's, with no tie. -1 when none.
const words = t => (String(t).toLowerCase().match(/[a-z0-9_.\-]{4,}/g) || []);
function recommendedOf(recommendation, options) {
  if (!recommendation || !options.length) return -1;
  const letter = /\(([a-z])\)/i.exec(recommendation);
  if (letter) return options.findIndex(x => x.key === letter[1].toLowerCase());
  const rec = new Set(words(recommendation));
  const scores = options.map(o => { const w = words(o.text); const n = w.filter(x => rec.has(x)).length; return n >= 2 && n / w.length >= 0.25 ? n : 0; });
  const best = Math.max(...scores);
  return best > 0 && scores.filter(x => x === best).length === 1 ? scores.indexOf(best) : -1;
}

function parseAsk(raw) {
  const text = raw.replace(/\s*\n\s*/g, ' ').trim();
  // "<id>: " or "<id> (a note): ", such as "N3.0-d (still open): ".
  const head = /^([A-Za-z0-9][\w.\-]*)(?:\s+\([^)]*\))?:\s+([\s\S]*)$/.exec(text);
  const id = head ? head[1] : null;
  const rest = head ? head[2] : text;
  const parts = rest.split(/\s+:\s+/);
  const decideAt = parts.findIndex(x => /^decide-by\b/i.test(x));
  const costAt = parts.findIndex(x => /^cost-of-waiting\b/i.test(x));
  const firstMeta = [decideAt, costAt].filter(i => i > 0).reduce((a, b) => Math.min(a, b), parts.length);
  let question = rest;
  let recommendation = null;
  if (firstMeta >= 2) {
    question = parts.slice(0, firstMeta - 1).join(' : ');
    recommendation = parts[firstMeta - 1];
  } else if (firstMeta === 1) {
    question = parts[0];
  }
  const o = optionsOf(question);
  return {
    id, question: o.question, options: o.options, recommendation,
    recommended: recommendedOf(recommendation, o.options),
    decideBy: decideAt > 0 ? parts[decideAt].replace(/^decide-by\s*/i, '') : null,
    costOfWaiting: costAt > 0 ? parts[costAt].replace(/^cost-of-waiting\s*/i, '') : null,
  };
}

// parseBlocker(text) -> { title, bucket, kind, reference, owner, unblocksWhen, asks: [...] }
function parseBlocker(text) {
  const t = String(text || '');
  const title = (/^#\s*BLOCKER:\s*(.+)$/m.exec(t) || [null, null])[1];
  const section = /^##\s*The ask\s*$/im.exec(t);
  let asks = [];
  if (section) {
    const body = t.slice(section.index + section[0].length);
    const end = body.search(/^##\s/m);
    const block = (end >= 0 ? body.slice(0, end) : body).trim();
    // An ask begins at a line "<id>: " or after a blank line.
    const chunks = [];
    for (const line of block.split('\n')) {
      if (!line.trim()) { chunks.push(''); continue; }
      if (/^[A-Za-z0-9][\w.\-]*(?:\s+\([^)]*\))?:\s/.test(line) || !chunks.length || chunks[chunks.length - 1] === '') chunks.push(line);
      else chunks[chunks.length - 1] += `\n${line}`;
    }
    asks = chunks.filter(c => c.trim()).map(parseAsk);
  }
  return {
    title: title ? title.trim() : null,
    bucket: field(t, 'Bucket'), kind: field(t, 'Kind'), reference: field(t, 'Reference'),
    owner: field(t, 'Owner'), unblocksWhen: field(t, 'Un-blocks when'), asks,
  };
}

module.exports = { parseBlocker, parseAsk, optionsOf, recommendedOf };
