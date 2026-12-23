#!/usr/bin/env node
'use strict';

/*
 * A claude stand-in for tests/relay-idle-exit.test.sh (F0.3). Run as
 *
 *   child.js <case dir> <scenario>
 *
 * It answers the first user message on stdin with an init event, an assistant
 * text and one result, in the shapes of tests/fixtures/worker-tty/
 * real-2.1.353.ndjson, then does what the scenario says. It writes its pid to
 * <dir>/child.pid. Like a claude holding a background task or a scheduled
 * wakeup, it does not exit when its stdin closes, except in exit-after:<n>.
 *
 * Scenarios:
 *   success          result success, then stay up.
 *   error            result error_during_execution (is_error true), then stay up.
 *   ignore-term      result success, then stay up and ignore SIGTERM.
 *   exit-after:<n>   result success, exit <n> 300 ms later.
 *   tick             result success; then an assistant event every 300 ms, six
 *                    times; then a second result success; then stay up.
 *   assistant-after  result success; 100 ms later an assistant tool_use event,
 *                    with no result after it; then stay up.
 *
 * It exits 129 without a word when its parent is gone, so no case leaves it.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const [dir, scenario = ''] = process.argv.slice(2);
const [name, arg] = scenario.split(':');
if (!['success', 'error', 'ignore-term', 'exit-after', 'tick', 'assistant-after'].includes(name)) {
  process.stderr.write(`child.js: unknown scenario ${scenario}\n`);
  process.exit(2);
}
fs.writeFileSync(path.join(dir, 'child.pid'), String(process.pid));

const parentAtStart = process.ppid;
setInterval(() => {
  let gone = process.ppid !== parentAtStart;
  if (!gone) {
    try { process.kill(parentAtStart, 0); } catch (e) { gone = e.code === 'ESRCH'; }
  }
  if (gone) process.exit(129);
}, 250);

if (name === 'ignore-term') process.on('SIGTERM', () => fs.appendFileSync(path.join(dir, 'child.signals'), 'SIGTERM\n'));

const emit = (ev) => fs.writeSync(1, `${JSON.stringify(ev)}\n`);
const text = (t) => emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
const result = (ok) => emit(ok
  ? { type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.01 }
  : { type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0.01 });

emit({ type: 'system', subtype: 'init', model: 'child', cwd: process.cwd() });

let answered = false;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (answered || !line.trim()) return;
  answered = true;
  text('working');
  result(name !== 'error');
  if (name === 'exit-after') setTimeout(() => process.exit(Number(arg)), 300);
  if (name === 'assistant-after') {
    setTimeout(() => emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'true' } }] } }), 100);
  }
  if (name === 'tick') {
    let n = 0;
    const t = setInterval(() => {
      n += 1;
      text(`tick ${n}`);
      if (n === 6) {
        clearInterval(t);
        result(true);
        fs.writeFileSync(path.join(dir, 'ticks.done'), String(Date.now()));
      }
    }, 300);
  }
});
// stdin closing is not an exit: a background task is still pending.
rl.on('close', () => fs.writeFileSync(path.join(dir, 'stdin.closed'), String(Date.now())));
