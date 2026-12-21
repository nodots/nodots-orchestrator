#!/usr/bin/env node
'use strict';

/*
 * fleet-worker-tty — the relay a tmux window runs for one worker (N-D3).
 *
 *   fleet-worker-tty --log <file> --exit <file> --prompt-file <file>
 *                    --env-file <file> --cwd <dir> -- <bin> <args...>
 *
 * <bin> <args...> is `claude -p --input-format stream-json --output-format
 * stream-json --verbose ...`. The relay:
 *
 *   - reads --env-file (a JSON object of strings), deletes it, and spawns <bin>
 *     in --cwd with exactly that environment, stdio all piped. No shell runs,
 *     so no path, prompt or env value is ever parsed as shell or tmux text;
 *   - appends claude's stdout and stderr bytes unchanged to --log (0600), with
 *     its own errors;
 *   - sends the --prompt-file text as the first user message;
 *   - prints one readable line per assistant text, tool use, tool result and
 *     result event, from the shapes in the real CLI's recorded output
 *     (tests/fixtures/worker-tty/real-2.1.353.ndjson). A stdout line that is
 *     not JSON is printed raw; other events (hooks, tasks, rate limits) are
 *     left to the log;
 *   - sends each non-empty line read on its own stdin as a user message. Under
 *     a TTY it reads with readline in terminal mode, so Ctrl-C and Ctrl-Z are
 *     keys and claude gets no signal; it prints `use fleet stop to end a worker`;
 *   - closes claude's stdin on the first `result` received after the last
 *     message it wrote. A message sent mid-turn joins the running turn
 *     (N-D7 c), so that result ends the worker's last turn;
 *   - writes claude's exit code, or 128 + signal number, to <exit>.tmp, renames
 *     it to --exit, and exits with it. SIGTERM and SIGHUP go on to claude.
 *
 * Bad argv exits 64 with a usage line, and starts, reads and writes nothing.
 * A missing or unreadable env file, prompt file or --cwd exits 66 after
 * writing the error to the log and the exit file.
 */

const fs = require('fs');
const os = require('os');
const readline = require('readline');
const { spawn } = require('child_process');

const USAGE = 'usage: fleet-worker-tty --log <file> --exit <file> --prompt-file <file> --env-file <file> --cwd <dir> -- <bin> <args...>';
const FLAGS = ['--log', '--exit', '--prompt-file', '--env-file', '--cwd'];

function usage(why) {
  process.stderr.write(`fleet-worker-tty: ${why}\n${USAGE}\n`);
  process.exit(64);
}

function parseArgs(argv) {
  const opts = {};
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') break;
    if (!FLAGS.includes(a)) usage(`unknown argument ${a}`);
    if (opts[a] !== undefined) usage(`${a} given twice`);
    const v = argv[i + 1];
    if (v === undefined || v === '' || FLAGS.includes(v) || v === '--') usage(`${a} needs a value`);
    opts[a] = v;
    i++;
  }
  if (i >= argv.length) usage('no -- before the command');
  for (const f of FLAGS) if (opts[f] === undefined) usage(`missing ${f}`);
  const cmd = argv.slice(i + 1);
  if (!cmd.length || !cmd[0]) usage('no command after --');
  return { log: opts['--log'], exit: opts['--exit'], promptFile: opts['--prompt-file'], envFile: opts['--env-file'], cwd: opts['--cwd'], cmd };
}

const opts = parseArgs(process.argv.slice(2));
const logFd = fs.openSync(opts.log, 'a', 0o600);
const tty = Boolean(process.stdin.isTTY);

function logError(msg) {
  const line = `fleet-worker-tty: ${msg}\n`;
  try { fs.writeSync(logFd, line); } catch (_) { /* the log itself failed; stderr still has it */ }
  process.stderr.write(line);
}

function writeExit(code) {
  fs.writeFileSync(`${opts.exit}.tmp`, `${code}\n`);
  fs.renameSync(`${opts.exit}.tmp`, opts.exit);
}

function finish(code) {
  try {
    writeExit(code);
  } catch (e) {
    logError(`cannot write the exit file ${opts.exit}: ${e.message}`);
  }
  try { fs.closeSync(logFd); } catch (_) { /* already closed */ }
  process.exit(code);
}

function fail(msg) {
  logError(msg);
  finish(66);
}

// --- inputs ----------------------------------------------------------------

let env;
try {
  env = JSON.parse(fs.readFileSync(opts.envFile, 'utf8'));
} catch (e) {
  fail(`cannot read the env file ${opts.envFile}: ${e.message}`);
}
if (!env || typeof env !== 'object' || Array.isArray(env) || Object.values(env).some((v) => typeof v !== 'string')) {
  fail(`the env file ${opts.envFile} is not a JSON object of strings`);
}
try {
  fs.unlinkSync(opts.envFile);
} catch (e) {
  fail(`cannot delete the env file ${opts.envFile}: ${e.message}`);
}

let prompt;
try {
  prompt = fs.readFileSync(opts.promptFile, 'utf8');
} catch (e) {
  fail(`cannot read the prompt file ${opts.promptFile}: ${e.message}`);
}

try {
  if (!fs.statSync(opts.cwd).isDirectory()) fail(`--cwd ${opts.cwd} is not a directory`);
} catch (e) {
  fail(`--cwd ${opts.cwd}: ${e.message}`);
}

// --- output ----------------------------------------------------------------

let rl = null;

function print(line) {
  if (rl && tty) {
    readline.clearLine(process.stdout, 0);
    readline.cursorTo(process.stdout, 0);
    process.stdout.write(`${line}\n`);
    rl.prompt(true);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

function clip(s, n = 200) {
  const one = String(s).replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && b.type === 'text' ? b.text : `[${b && b.type}]`)).join(' ');
  return JSON.stringify(content);
}

// Readable lines for one stream-json event; [] for events left to the log.
function render(ev) {
  const out = [];
  if (ev.type === 'system' && ev.subtype === 'init') {
    out.push(`[session] ${ev.model || '?'} in ${ev.cwd || '?'}`);
  } else if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
    for (const b of ev.message.content) {
      if (b.type === 'text' && b.text) out.push(...b.text.split('\n'));
      else if (b.type === 'tool_use') out.push(`[tool] ${b.name} ${clip(JSON.stringify(b.input ?? {}))}`);
    }
  } else if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content)) {
    for (const b of ev.message.content) {
      if (b.type === 'tool_result') out.push(`${b.is_error ? '[tool error]' : '[tool result]'} ${clip(toolResultText(b.content))}`);
    }
  } else if (ev.type === 'result') {
    const cost = typeof ev.total_cost_usd === 'number' ? `, $${ev.total_cost_usd.toFixed(4)}` : '';
    out.push(`[turn ended] ${ev.subtype || (ev.is_error ? 'error' : 'success')}${cost}`);
  }
  return out;
}

// --- claude ----------------------------------------------------------------

const child = spawn(opts.cmd[0], opts.cmd.slice(1), { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });

let spawnFailed = false;
child.on('error', (e) => {
  spawnFailed = true;
  logError(`cannot start ${opts.cmd[0]}: ${e.message}`);
  finish(127);
});

let stdinClosed = false;
let wroteSinceResult = false;
child.stdin.on('error', (e) => logError(`claude stdin: ${e.message}`));

function send(text) {
  if (stdinClosed) {
    print('[closed] the worker has ended its last turn; this line was not sent');
    return;
  }
  const msg = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
  child.stdin.write(`${JSON.stringify(msg)}\n`);
  wroteSinceResult = true;
}

function closeStdin() {
  if (stdinClosed) return;
  stdinClosed = true;
  child.stdin.end();
}

let pending = '';
child.stdout.on('data', (chunk) => {
  fs.writeSync(logFd, chunk);
  pending += chunk.toString('utf8');
  let nl;
  while ((nl = pending.indexOf('\n')) !== -1) {
    const line = pending.slice(0, nl);
    pending = pending.slice(nl + 1);
    handleLine(line);
  }
});
child.stdout.on('end', () => {
  if (pending) handleLine(pending);
  pending = '';
});
child.stderr.on('data', (chunk) => fs.writeSync(logFd, chunk));

function handleLine(line) {
  if (!line.trim()) return;
  let ev;
  try {
    ev = JSON.parse(line);
  } catch (_) {
    print(line);
    return;
  }
  if (!ev || typeof ev !== 'object') {
    print(line);
    return;
  }
  for (const l of render(ev)) print(l);
  if (ev.type === 'result' && wroteSinceResult) {
    wroteSinceResult = false;
    closeStdin();
  }
}

child.on('close', (code, signal) => {
  if (spawnFailed) return;
  const rc = code !== null ? code : 128 + (os.constants.signals[signal] || 0);
  if (rl) rl.close();
  finish(rc);
});

for (const sig of ['SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    try { child.kill(sig); } catch (e) { logError(`cannot pass ${sig} on: ${e.message}`); }
  });
}

send(prompt);

// --- typed lines -----------------------------------------------------------

rl = readline.createInterface({ input: process.stdin, output: tty ? process.stdout : undefined, terminal: tty, crlfDelay: Infinity });
if (tty) {
  const notice = () => print('use fleet stop to end a worker');
  rl.on('SIGINT', notice);
  rl.on('SIGTSTP', notice);
  rl.setPrompt('> ');
  rl.prompt();
}
rl.on('line', (line) => {
  if (line.trim()) send(line);
  else if (tty) rl.prompt();
});
// The relay's own stdin ending (a pipe at EOF, Ctrl-D) does not end claude's.
rl.on('close', () => { rl = null; });
