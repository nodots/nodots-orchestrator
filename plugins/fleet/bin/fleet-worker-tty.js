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
 *   - writes the time of each result event (ISO, one line) to <exit>.result,
 *     through <exit>.result.tmp and a rename; `fleet status` shows it;
 *   - ends a claude that stays up after its last turn (a background task or a
 *     scheduled wakeup pending; F0.3, F-D5). Once claude's stdin is closed, a
 *     claude that writes nothing to stdout for FLEET_RELAY_IDLE_EXIT_MS
 *     (default 60000) is sent SIGTERM, and SIGKILL after the kill grace below;
 *     each stdout event restarts that wait, since a wakeup that fires after the
 *     result does real work. The exit file then holds 0 when the last event
 *     was a result with subtype success and is_error false, and 1 otherwise
 *     (an error result, or an assistant or tool event after the last result:
 *     the kill landed mid-turn); never 128 + signal;
 *   - otherwise writes claude's exit code, or 128 + signal number, to
 *     <exit>.tmp, renames it to --exit, and exits with it. SIGTERM and SIGHUP
 *     go on to claude; a claude still alive FLEET_RELAY_KILL_GRACE_MS (default
 *     5000) later is SIGKILLed, and the relay ends with 128 + the signal it
 *     received (T-D8);
 *   - treats its TTY hanging up (EOF or EIO on it) as SIGHUP. Ctrl-D under a
 *     TTY is a key: the worker and its input go on.
 *
 * Bad argv, or a FLEET_RELAY_KILL_GRACE_MS or FLEET_RELAY_IDLE_EXIT_MS that is
 * not a number, exits 64 with a usage line, and starts, reads and writes
 * nothing.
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
const graceMs = Number(process.env.FLEET_RELAY_KILL_GRACE_MS || 5000);
if (!Number.isFinite(graceMs) || graceMs < 0) usage(`FLEET_RELAY_KILL_GRACE_MS is not a number of ms: ${process.env.FLEET_RELAY_KILL_GRACE_MS}`);
const idleMs = Number(process.env.FLEET_RELAY_IDLE_EXIT_MS || 60000);
if (!Number.isFinite(idleMs) || idleMs < 0) usage(`FLEET_RELAY_IDLE_EXIT_MS is not a number of ms: ${process.env.FLEET_RELAY_IDLE_EXIT_MS}`);
const logFd = fs.openSync(opts.log, 'a', 0o600);
const tty = Boolean(process.stdin.isTTY);

// Build all three stdio streams now, while the terminal is up. Node creates
// process.stderr on first access, and for a TTY that reopens the terminal's
// device path (uv_tty_init). After a hangup (the tmux pane killed), that
// open() of a pty with no master blocks forever on macOS, and the event loop
// with it: the relay never reaps its child or writes the exit file (T0.1).
// Node's own net.Socket._destroy reads process.stderr when the hung-up stdin
// is destroyed, so not touching stderr in this file is not enough.
for (const s of [process.stdout, process.stderr]) {
  // A failed write to a hung-up or closed stdout/stderr is an event, never a
  // throw. Under a TTY, EIO is the terminal hanging up.
  s.on('error', (e) => {
    try { fs.writeSync(logFd, `fleet-worker-tty: ${s === process.stdout ? 'stdout' : 'stderr'}: ${e.message}\n`); } catch (_) { /* nothing left to tell */ }
    if (tty && e.code === 'EIO') hangup();
  });
}

function logError(msg) {
  const line = `fleet-worker-tty: ${msg}\n`;
  try { fs.writeSync(logFd, line); } catch (_) { /* the log itself failed; stderr still has it */ }
  try { process.stderr.write(line); } catch (_) { /* stderr is gone; the log has it */ }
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
let ending = false; // claude has closed; the relay is finishing

// Never throws: a failed write reaches the 'error' handlers above.
function print(line) {
  try {
    if (rl && tty) {
      readline.clearLine(process.stdout, 0);
      readline.cursorTo(process.stdout, 0);
      process.stdout.write(`${line}\n`);
      rl.prompt(true);
    } else {
      process.stdout.write(`${line}\n`);
    }
  } catch (e) {
    try { fs.writeSync(logFd, `fleet-worker-tty: stdout: ${e.message}\n`); } catch (_) { /* nothing left to tell */ }
    if (tty && e.code === 'EIO') hangup();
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
  armIdle(); // any stdout from claude restarts the idle wait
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
  if (ev.type === 'result') {
    seenResult = true;
    lastResultOk = ev.subtype === 'success' && ev.is_error === false;
    eventAfterResult = false;
    writeResultTime();
  } else if (ev.type === 'assistant' || (ev.type === 'user' && ev.message && Array.isArray(ev.message.content) && ev.message.content.some((b) => b && b.type === 'tool_result'))) {
    if (seenResult) eventAfterResult = true;
  }
  if (ev.type === 'result' && wroteSinceResult) {
    wroteSinceResult = false;
    closeStdin();
  }
}

// --- last result and idle exit (F0.3) --------------------------------------

let seenResult = false;
let lastResultOk = false;     // the last result was subtype success, is_error false
let eventAfterResult = false; // an assistant or tool event came after it
let idleTimer = null;
let idleGraceTimer = null;
let idleEnding = false;       // the relay is ending an idle claude

function writeResultTime() {
  const file = `${opts.exit}.result`;
  try {
    fs.writeFileSync(`${file}.tmp`, `${new Date().toISOString()}\n`);
    fs.renameSync(`${file}.tmp`, file);
  } catch (e) {
    logError(`cannot write the result file ${file}: ${e.message}`);
  }
}

function idleExitCode() {
  return seenResult && lastResultOk && !eventAfterResult ? 0 : 1;
}

// (Re)starts the wait once claude's stdin is closed; a no-op before that.
function armIdle() {
  if (!stdinClosed || idleEnding || ending || graceTimer) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(endIdle, idleMs);
}

function endIdle() {
  idleTimer = null;
  if (ending || graceTimer) return;
  idleEnding = true;
  logError(`claude idle ${idleMs} ms after its last event; ending it`);
  try { child.kill('SIGTERM'); } catch (e) { logError(`cannot send SIGTERM to claude: ${e.message}`); }
  idleGraceTimer = setTimeout(() => {
    logError(`claude outlived SIGTERM by ${graceMs} ms; sending SIGKILL`);
    try { child.kill('SIGKILL'); } catch (e) { logError(`cannot SIGKILL claude: ${e.message}`); }
    finish(idleExitCode());
  }, graceMs);
}

child.on('close', (code, signal) => {
  if (spawnFailed) return;
  if (idleTimer) clearTimeout(idleTimer);
  const rc = idleEnding ? idleExitCode() : code !== null ? code : 128 + (os.constants.signals[signal] || 0);
  ending = true;
  if (rl) rl.close();
  finish(rc);
});

// SIGTERM and SIGHUP go on to claude. A claude still alive after the grace
// period is SIGKILLed, and the relay ends with 128 + the signal it received.
let graceTimer = null;
function onSignal(sig) {
  // A signal to the relay wins over an idle end in progress: the relay ends
  // as any signaled relay does.
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (idleGraceTimer) { clearTimeout(idleGraceTimer); idleGraceTimer = null; }
  idleEnding = false;
  try { child.kill(sig); } catch (e) { logError(`cannot pass ${sig} on: ${e.message}`); }
  if (graceTimer) return;
  graceTimer = setTimeout(() => {
    logError(`claude outlived ${sig} by ${graceMs} ms; sending SIGKILL`);
    try { child.kill('SIGKILL'); } catch (e) { logError(`cannot SIGKILL claude: ${e.message}`); }
    finish(128 + os.constants.signals[sig]);
  }, graceMs);
}
for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => onSignal(sig));

// The controlling TTY hanging up (EOF or EIO on it) is a SIGHUP.
let hungUp = false;
function hangup() {
  if (hungUp) return;
  hungUp = true;
  logError('the terminal hung up');
  onSignal('SIGHUP');
}

send(prompt);

// --- typed lines -----------------------------------------------------------

if (tty) {
  // Readline runs the TTY raw, so Ctrl-D is a key, not an EOF: a read that
  // ends or fails is the terminal hanging up. These listeners run before
  // readline's own, so the 'close' below sees hungUp.
  process.stdin.on('end', hangup);
  process.stdin.on('error', (e) => {
    try { fs.writeSync(logFd, `fleet-worker-tty: stdin: ${e.message}\n`); } catch (_) { /* nothing left to tell */ }
    hangup();
  });
}

function openReadline() {
  rl = readline.createInterface({ input: process.stdin, output: tty ? process.stdout : undefined, terminal: tty, crlfDelay: Infinity });
  // readline re-emits its input's errors here; with no listener, the EIO
  // Linux gives on a hung-up TTY read would be an uncaught exception, and the
  // relay would die with no exit file and claude left running.
  rl.on('error', (e) => {
    try { fs.writeSync(logFd, `fleet-worker-tty: stdin: ${e.message}\n`); } catch (_) { /* nothing left to tell */ }
    if (tty) hangup();
  });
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
  // The relay's own stdin ending (a pipe at EOF) does not end claude's. Under
  // a TTY, readline closes on Ctrl-D; the worker goes on, and so does input.
  rl.on('close', () => {
    rl = null;
    if (tty && !hungUp && !ending) {
      print('use fleet stop to end a worker');
      openReadline();
    }
  });
}
openReadline();
