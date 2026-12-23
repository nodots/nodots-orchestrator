#!/usr/bin/env node
'use strict';

/*
 * claude stub that speaks stream-json, for the fleet-worker-tty tests (N0.2)
 * and the packages after it. Run as
 *
 *   claude-stream.js [any claude argv]
 *
 * It reads `{"type":"user","message":{"role":"user","content":[...]}}` lines on
 * stdin and writes events with the shapes the real CLI wrote in
 * tests/fixtures/worker-tty/real-2.1.353.ndjson (N-D7):
 *
 *   - a `system`/`init` event at start;
 *   - for each user message: an assistant text `echo: <text>`, an assistant
 *     `tool_use` (Bash), and its `tool_result` as a `type:"user"` event (f);
 *   - one `result`/`success` per turn. A message that arrives while a turn runs
 *     joins that turn and gets no result of its own (c);
 *   - at stdin EOF it still answers a message already queued, then exits 0 (b).
 *
 * Every byte it writes to stdout goes with fs.writeSync, so an exit never
 * drops output. Nothing goes to stderr except in exit:<n>.
 *
 * Recording, like tests/stubs/claude.sh:22-25: with CLAUDE_STUB_RECORD_DIR
 * set, it writes <dir>/<FLEET_PACKAGE or pid>.json, { argv, env, cwd, pid,
 * mode, messages }, rewritten (tmp, then rename) as each user message arrives,
 * and copies its stdout to <dir>/<key>.stdout.
 *
 * Modes, per package: CLAUDE_STUB_MODES = '{ "<FLEET_PACKAGE>": "<mode>" }'.
 *   (none)          answer each turn, exit 0 at EOF.
 *   hold:<ms>       wait <ms> before each result.
 *   blocker:<kind>  write BLOCKER.md with that Kind in the cwd, end the turn,
 *                   exit 0.
 *   exit:<n>        end the first turn, print `claude-stream stub: exit <n>`
 *                   to stderr, exit <n>.
 *   sigterm-record  never end the turn; on SIGTERM write SIGTERM to
 *                   <dir>/<key>.signal and exit 143.
 *   linger-blocker:<kind>
 *                   write BLOCKER.md with that Kind in the cwd, commit and
 *                   push it, end the turn, and stay up after stdin closes, as
 *                   a claude with a background task or a scheduled wakeup
 *                   pending does (F0.3). On SIGTERM write SIGTERM to
 *                   <dir>/<key>.signal and exit 143.
 *
 * Exits added so no test leaves a stub behind (T0.2); each mode otherwise
 * behaves as before:
 *   - stdin closing in every mode except sigterm-record and linger-blocker: a hold:<ms> in
 *     progress ends at once, the turn's result is written, and the stub exits
 *     0. A message already queued is still answered first (b);
 *   - SIGHUP in sigterm-record: write SIGHUP to <dir>/<key>.signal, exit 129;
 *   - its parent pid changing from the one it saw at start, in every mode:
 *     exit 129 without a word.
 * With FLEET_TEST_PIDDIR set it registers itself at start: it writes
 * <dir>/<pid> holding `ps -o lstart= -p <pid>`, for scripts/test.sh's leak check.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const pkg = process.env.FLEET_PACKAGE || '';
const key = pkg || String(process.pid);
const recDir = process.env.CLAUDE_STUB_RECORD_DIR || '';

// Registration for the leak check: <dir>/<pid> holds this process's start time.
const pidDir = process.env.FLEET_TEST_PIDDIR || '';
if (pidDir) {
  const started = require('child_process').execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' });
  fs.writeFileSync(path.join(pidDir, String(process.pid)), started);
}

// A stub whose parent is gone has no one to answer: exit.
const parentAtStart = process.ppid;
setInterval(() => {
  let gone = process.ppid !== parentAtStart;
  if (!gone) {
    try { process.kill(parentAtStart, 0); } catch (e) { gone = e.code === 'ESRCH'; }
  }
  if (gone) process.exit(129);
}, 250).unref();

let modes = {};
try {
  modes = JSON.parse(process.env.CLAUDE_STUB_MODES || '{}');
} catch (e) {
  process.stderr.write(`claude-stream stub: CLAUDE_STUB_MODES is not JSON: ${e.message}\n`);
  process.exit(2);
}
const mode = String((pkg && modes[pkg]) || '');
const [modeName, ...rest] = mode.split(':');
const modeArg = rest.join(':');
if (!['', 'hold', 'blocker', 'exit', 'sigterm-record', 'linger-blocker'].includes(modeName)) {
  process.stderr.write(`claude-stream stub: unknown mode ${mode}\n`);
  process.exit(2);
}
const holdMs = modeName === 'hold' ? Number(modeArg) || 0 : 0;

const record = { argv: process.argv.slice(2), env: { ...process.env }, cwd: process.cwd(), pid: process.pid, mode, messages: [] };
const recPath = recDir && path.join(recDir, `${key}.json`);
const outCopy = recDir && path.join(recDir, `${key}.stdout`);

function saveRecord() {
  if (!recPath) return;
  fs.writeFileSync(`${recPath}.tmp`, JSON.stringify(record, null, 2));
  fs.renameSync(`${recPath}.tmp`, recPath);
}
if (outCopy) fs.writeFileSync(outCopy, '');
saveRecord();

const sessionId = crypto.randomUUID();
const model = 'claude-stub';

function emit(event) {
  const line = JSON.stringify(event) + '\n';
  fs.writeSync(1, line);
  if (outCopy) fs.appendFileSync(outCopy, line);
}

let toolSeq = 0;
function assistant(content) {
  emit({
    type: 'assistant',
    message: { model, id: `msg_stub_${crypto.randomUUID()}`, type: 'message', role: 'assistant', content, stop_reason: null },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: crypto.randomUUID(),
  });
}

function answer(text) {
  assistant([{ type: 'text', text: `echo: ${text}` }]);
  const id = `toolu_stub_${++toolSeq}`;
  assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: 'true', description: 'stub tool' } }]);
  emit({
    type: 'user',
    message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: 'ok', is_error: false }] },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: crypto.randomUUID(),
  });
  return `echo: ${text}`;
}

function textOf(message) {
  const c = message && message.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n');
}

// A hold in progress; wake() ends it early (stdin closing).
let wake = null;
const sleep = (ms) => new Promise((r) => {
  const t = setTimeout(() => { wake = null; r(); }, ms);
  wake = () => { clearTimeout(t); wake = null; r(); };
});

if (modeName === 'sigterm-record' || modeName === 'linger-blocker') {
  for (const [sig, code] of [['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(sig, () => {
      if (recDir) fs.writeFileSync(path.join(recDir, `${key}.signal`), sig);
      process.exit(code);
    });
  }
}

emit({
  type: 'system',
  subtype: 'init',
  cwd: process.cwd(),
  session_id: sessionId,
  model,
  permissionMode: 'default',
  claude_code_version: 'stub',
  uuid: crypto.randomUUID(),
});

const queue = [];
let inTurn = false;
let eof = false;
let turns = 0;

async function turn() {
  inTurn = true;
  const started = Date.now();
  let last = '';
  for (;;) {
    while (queue.length) last = answer(queue.shift());
    if (modeName === 'sigterm-record') {
      setInterval(() => {}, 1 << 30);
      return;
    }
    if (holdMs && !eof) await sleep(holdMs);
    if (!queue.length) break;
  }
  if (modeName === 'blocker' || modeName === 'linger-blocker') {
    fs.writeFileSync('BLOCKER.md', `# BLOCKER: ${pkg} — stub\n\n**Bucket:** on a decision\n**Kind:** ${modeArg}\n**Reference:** #${process.env.FLEET_ISSUE || ''}\n**Owner:** the coordinator\n**Un-blocks when:** a decision is recorded\n`);
  }
  if (modeName === 'linger-blocker') {
    const git = (...a) => require('child_process').execFileSync('git', a, { stdio: ['ignore', 'ignore', 'pipe'] });
    git('add', 'BLOCKER.md');
    git('commit', '-qm', `${pkg}: blocker`);
    git('push', '-q', 'origin', 'HEAD');
  }
  turns += 1;
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: Date.now() - started,
    num_turns: turns,
    result: last,
    stop_reason: 'end_turn',
    session_id: sessionId,
    total_cost_usd: 0.01 * turns,
    uuid: crypto.randomUUID(),
  });
  inTurn = false;
  if (modeName === 'exit') {
    process.stderr.write(`claude-stream stub: exit ${modeArg}\n`);
    process.exit(Number(modeArg));
  }
  if (modeName === 'blocker') process.exit(0);
  if (modeName === 'linger-blocker') {
    setInterval(() => {}, 1 << 30);
    return;
  }
  if (queue.length) return turn();
  if (eof) process.exit(0);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    process.stderr.write(`claude-stream stub: input is not JSON: ${line}\n`);
    process.exit(2);
  }
  if (!msg || msg.type !== 'user') return;
  record.messages.push(msg);
  saveRecord();
  queue.push(textOf(msg.message));
  if (!inTurn) turn();
});
rl.on('close', () => {
  eof = true;
  if (modeName === 'linger-blocker') return;
  if (wake) wake();
  if (!inTurn && !queue.length) process.exit(0);
});
