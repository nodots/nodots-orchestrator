#!/usr/bin/env node
'use strict';

/*
 * The FV0 gate's worker (tests/gate-fv0.test.sh): a claude stub, run as
 * CLAUDE_BIN, that does per package and per attempt what GATE_FV0_PLAN says.
 * The shared stubs (tests/stubs/) are not changed for the gate.
 *
 *   GATE_FV0_PLAN = '{ "<package id>": [<attempt 1>, <attempt 2>, ...] }'
 *
 * The last entry of a list stands for every later attempt; a package the plan
 * does not name answers and exits. An attempt is an object:
 *
 *   pr       commit src/<id>.txt, push, and open a [READY] PR in the gh stub
 *            (GH_STUB_DIR/prs.json), "Closes #<FLEET_ISSUE>"
 *   blocker  the name of a BLOCKER.md template in this directory (lane-test,
 *            scope, allow-rule); @ID@ becomes the package id, @ISSUE@ its
 *            issue and @ASK@ the ask id <id>-q<attempt>, so each attempt's
 *            ask is a new decision. Written to the
 *            branch's cell directory, committed and pushed
 *   deny     Bash commands the run's permission rules refused: each goes into
 *            the result's permission_denials, { tool_name, tool_use_id,
 *            tool_input }, and under stream-json is first streamed as its
 *            tool_use and error tool_result, as the CLI does
 *   linger   after the result, stay up past stdin closing, as a claude with a
 *            scheduled wakeup or a background task pending does; on SIGTERM
 *            exit 143
 *
 * Both terminals: with --input-format stream-json (workerTerminal tmux, under
 * the relay) the prompt is the first user message on stdin, and events go out
 * one per line; otherwise (detached) the prompt is the argument after -p, and
 * one result object is printed.
 *
 * Recording: GATE_FV0_REC/<id>.<n>.json, n the attempt as counted by this
 * stub (1, 2, ...), { argv, env, cwd, pid, prompt, attempt }, written to a
 * temporary name and renamed.
 *
 * Reaping (T0.2): with FLEET_TEST_PIDDIR set, it registers itself as the
 * shared stubs do (<dir>/<pid> holds `ps -o lstart=`), and it exits 129 once
 * its parent is gone.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const pkg = process.env.FLEET_PACKAGE || 'unknown';
const issue = process.env.FLEET_ISSUE || '';
const recDir = process.env.GATE_FV0_REC;
if (!recDir) { process.stderr.write('gate-fv0 worker: GATE_FV0_REC is not set\n'); process.exit(2); }

const pidDir = process.env.FLEET_TEST_PIDDIR || '';
if (pidDir) {
  const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' });
  fs.writeFileSync(path.join(pidDir, String(process.pid)), started);
}
const parentAtStart = process.ppid;
setInterval(() => {
  let gone = process.ppid !== parentAtStart;
  if (!gone) { try { process.kill(parentAtStart, 0); } catch (e) { gone = e.code === 'ESRCH'; } }
  if (gone) process.exit(129);
}, 250).unref();

let plan;
try { plan = JSON.parse(process.env.GATE_FV0_PLAN || '{}'); } catch (e) {
  process.stderr.write(`gate-fv0 worker: GATE_FV0_PLAN is not JSON: ${e.message}\n`);
  process.exit(2);
}

fs.mkdirSync(recDir, { recursive: true });
let attempt = 1;
while (fs.existsSync(path.join(recDir, `${pkg}.${attempt}.json`))) attempt += 1;
const steps = plan[pkg] || [];
const step = steps.length ? steps[Math.min(attempt, steps.length) - 1] : {};

const argv = process.argv.slice(2);
const stream = argv.includes('--input-format') && argv[argv.indexOf('--input-format') + 1] === 'stream-json';
const record = { argv, env: { ...process.env }, cwd: process.cwd(), pid: process.pid, prompt: null, attempt };
const recPath = path.join(recDir, `${pkg}.${attempt}.json`);
function saveRecord() {
  fs.writeFileSync(`${recPath}.tmp`, JSON.stringify(record, null, 2));
  fs.renameSync(`${recPath}.tmp`, recPath);
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = msg => git('-c', 'user.name=stub', '-c', 'user.email=stub@example.invalid', 'commit', '-qm', msg);

// The work of the attempt, in the worktree; the PR in the gh stub's files.
function work() {
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (step.pr) {
    fs.mkdirSync('src', { recursive: true });
    fs.writeFileSync(path.join('src', `${pkg}.txt`), `work for ${pkg}\n`);
    git('add', 'src');
    commit(`${pkg}: implement`);
    git('push', '-q', 'origin', 'HEAD');
    const f = path.join(process.env.GH_STUB_DIR, 'prs.json');
    const prs = JSON.parse(fs.readFileSync(f, 'utf8'));
    const n = 300 + prs.length;
    prs.push({ number: n, title: `[READY]: ${pkg} done`, body: `Closes #${issue}`, state: 'OPEN', headRefName: branch, headRefOid: git('rev-parse', 'HEAD'), isDraft: false, url: `https://example.invalid/pr/${n}`, repo: process.env.GATE_FV0_TARGET || 'acme/api' });
    fs.writeFileSync(f, JSON.stringify(prs, null, 2));
  }
  if (step.blocker) {
    const dir = path.join('.agentic', 'cells', ...branch.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    const text = fs.readFileSync(path.join(HERE, `${step.blocker}.md`), 'utf8').replace(/@ASK@/g, `${pkg}-q${attempt}`).replace(/@ID@/g, pkg).replace(/@ISSUE@/g, issue);
    fs.writeFileSync(path.join(dir, 'BLOCKER.md'), text);
    git('add', path.join(dir, 'BLOCKER.md'));
    commit(`${pkg}: blocker`);
    git('push', '-q', 'origin', 'HEAD');
  }
}

const denials = (step.deny || []).map((command, i) => ({ tool_name: 'Bash', tool_use_id: `toolu_gate${i}`, tool_input: { command } }));
const result = text => ({ type: 'result', subtype: 'success', is_error: false, result: text, stop_reason: 'end_turn', session_id: 'gate-fv0', total_cost_usd: 0.01, permission_denials: denials });
const emit = ev => fs.writeSync(1, JSON.stringify(ev) + '\n');

if (!stream) {
  const i = argv.indexOf('-p');
  record.prompt = i >= 0 ? argv[i + 1] : null;
  saveRecord();
  work();
  emit(result(`${pkg} attempt ${attempt}`));
  process.exit(0);
}

if (step.linger) {
  process.on('SIGTERM', () => { fs.writeFileSync(path.join(recDir, `${pkg}.${attempt}.signal`), 'SIGTERM'); process.exit(143); });
}
saveRecord();
emit({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: 'gate-fv0', model: 'stub', permissionMode: 'default' });
let answered = false;
let eof = false;
const rl = require('readline').createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || msg.type !== 'user' || answered) return;
  answered = true;
  const c = msg.message && msg.message.content;
  record.prompt = typeof c === 'string' ? c : (Array.isArray(c) ? c.filter(b => b && b.type === 'text').map(b => b.text).join('\n') : '');
  saveRecord();
  work();
  for (const d of denials) {
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: d.tool_use_id, name: d.tool_name, input: d.tool_input }] }, session_id: 'gate-fv0' });
    emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: d.tool_use_id, content: 'Claude requested permissions to use Bash, but you have not granted it yet.', is_error: true }] }, session_id: 'gate-fv0' });
  }
  emit(result(`${pkg} attempt ${attempt}`));
  if (step.linger) { setInterval(() => {}, 1 << 30); return; }
  if (eof) process.exit(0);
});
rl.on('close', () => {
  eof = true;
  if (step.linger && answered) return;
  process.exit(0);
});
