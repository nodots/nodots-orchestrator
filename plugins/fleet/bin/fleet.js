#!/usr/bin/env node
'use strict';

/*
 * fleet — coordinator runtime for agentic-work-packages.
 *
 *   fleet cycle  [--apply] [--json] [--config <file>]   one pass; dry run unless --apply
 *   fleet launch <issue> [--apply] [--config <file>]    launch one package through the cycle's own path
 *   fleet reap  [--apply] [--json]                     classify finished sessions only
 *   fleet status [--json]                               local state and live sessions, read-only
 *   fleet resume --reason <text>                        clear the stop latch
 *   fleet doctor [--json]                               effective config and the layer of each setting, binaries, plugin, labels, contract, worker files, worktreesDir, identity, base ref, broad allow rules, label provenance
 *   fleet stop <issue> [--apply] [--reason <text>]      stop one worker and hold its package; dry run unless --apply
 *   fleet release <issue> --reason <text> [--apply]     take a closed session record away, so the next cycle may launch
 *                                                       the package again; dry run unless --apply
 *   fleet close [--apply] [--force --reason <text>]    sync, then close the epic and end the fleet; dry run unless --apply
 *   fleet reopen --reason <text>                        reopen a closed fleet's epic; the cycle runs again
 *   fleet daemon --config <a.json> [--config <b.json> ...] [--interval <minutes>]
 *                                                       cycle --apply per config on an interval and on worker exit
 *   fleet standards init --target <owner/repo> [--write] draft the target's .claude/standards.json and validate it
 *   fleet install --target <owner/repo> [--apply] [--copy]  enable the plugin in the target's settings on a branch (--copy: commit copies of the worker files); dry run unless --apply
 *   fleet claim  [--resume] [--dry-run] [--interactive] <issue> <worker>
 *                                                       an external worker starts on the package assigned to it;
 *                                                       --resume restarts its rework on a PR that failed review
 *   fleet ui [--config <file> ...] [--peer <spec> ...] [--drop <dir>[#<label>] ...] [--port <n>]
 *                                                       serve the fleet UI on 127.0.0.1; the arguments go to
 *                                                       bin/fleet-ui.js as given (fleet ui --help)
 *   fleet unblock list [--json]                         the blocked items (parked asks, decision alarms, held
 *                                                       packages), each with its options and the recommended one
 *   fleet unblock apply --item <id> --option <key> [--note <text>] [--allow <rule>]... [--apply]
 *                                                       the plan of one decision; dry run unless --apply
 *   fleet journal [--json] [--limit <n>] [--issue <n>] [--since <iso>]
 *                                                       the journal (<stateDir>/events.jsonl), oldest first, one
 *                                                       line per event; --json prints { events, skipped }; read-only
 *   fleet export [--config <file>] [--out <file> | --dry-run] [--host <label>]
 *                                                       one fleet-snapshot/1 of this fleet, local paths, pids and
 *                                                       tokens removed: --out writes it (0600), --dry-run prints it
 *   fleet attach <package-id | #issue | issue> [--config <file>] [--print]
 *                                                       attach to a live tmux worker's window (--print: print the
 *                                                       tmux command); 65 detached worker, 66 not alive
 *
 * Config: --config, else FLEET_CONFIG, else ./fleet.config.json.
 * Exit codes: 0 ok · 1 a label write failed, a claim or a release refused, or a stop's tracker write failed ·
 * 64 usage · 69 missing binary · 70 internal · 75 collection truncated · 78 latched ·
 * 79 another cycle holds the lock · 80 the fleet is closed
 */

const fs = require('fs');
const path = require('path');
const { loadConfig, effectiveConfig } = require('../src/config');
const { Store } = require('../src/store');
const { Tracker } = require('../src/tracker');
const { runCycle, EXIT } = require('../src/cycle');
const reapMod = require('../src/reap');
const report = require('../src/report');
const { run, isAlive, sameProcess } = require('../src/exec');
const trust = require('../src/trust');
const scope = require('../src/scope');
const provenance = require('../src/provenance');

function parse(argv) {
  // flags.config keeps the last --config, as before; configs keeps every one,
  // for the daemon.
  const out = { _: [], flags: {}, configs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (['config', 'reason', 'issue', 'interval', 'target', 'out', 'host', 'item', 'option', 'note', 'limit', 'since', 'allow'].includes(k)) { if (k === 'allow') (out.flags.allow = out.flags.allow || []).push(next); else out.flags[k] = next; i++; if (k === 'config') out.configs.push(next); }
      else out.flags[k] = true;
    } else out._.push(a);
  }
  return out;
}

function usage(code = EXIT.usage) {
  // The header comment, from its first line of text to the line before its close.
  const lines = fs.readFileSync(__filename, 'utf8').split('\n');
  process.stderr.write(lines.slice(4, lines.indexOf(' */')).map(l => l.replace(/^ \*\s?/, '')).join('\n') + '\n');
  process.exit(code);
}

// An allow rule that lets a worker run any command through one of these is as
// broad as no lane at all: Bash(node *) runs any script, including one that
// writes outside allowedPaths. Doctor warns on Bash(<name> *) and Bash(<name>:*).
const BROAD_BINS = ['node', 'python', 'python3', 'bash', 'sh', 'zsh', 'pwsh', 'docker', 'podman', 'npx', 'deno', 'bun', 'ruby', 'perl', 'sqlcmd', 'psql', 'mysql'];
const BROAD_RULE = new RegExp(`^Bash\\((${BROAD_BINS.join('|')})(?: \\*|:\\*)\\)$`);

// broadAllowRules -> { ok, ref, rules } | { ok:false, ref, error }
// The broad permissions.allow rules in the target's .claude/settings.json on
// origin/<defaultBranch>, the branch workers are cut from. No file is no rules.
function broadAllowRules(cfg, t) {
  const ref = `origin/${t.defaultBranch}`;
  const file = '.claude/settings.json';
  const g = args => run(cfg.bins.git, ['-C', t.localPath, ...args], { timeoutMs: 60000 });
  const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;
  const ls = g(['ls-tree', '--name-only', ref, '--', file]);
  if (ls.status !== 0) return { ok: false, ref, error: `git ls-tree failed: ${why(ls)}` };
  if (!ls.stdout.trim()) return { ok: true, ref, rules: [] };
  const show = g(['show', `${ref}:${file}`]);
  if (show.status !== 0) return { ok: false, ref, error: `git show failed: ${why(show)}` };
  let s;
  try { s = JSON.parse(show.stdout); } catch (e) { return { ok: false, ref, error: `not valid JSON (${e.message})` }; }
  const allow = s && s.permissions && Array.isArray(s.permissions.allow) ? s.permissions.allow : [];
  return { ok: true, ref, rules: allow.filter(r => typeof r === 'string' && BROAD_RULE.test(r)) };
}

// What a broad rule lets a worker do, after the words naming where it is.
function broadWhy(r) {
  return `lets a worker run any command through ${r.slice(5, r.search(/[ :]\*\)$/))} without a prompt, so the lane's allowedPaths do not bound it; allow the package's own commands instead, e.g. Bash(node scripts/*)`;
}

function config(flags) {
  const file = flags.config || process.env.FLEET_CONFIG || 'fleet.config.json';
  try { return loadConfig(file); }
  catch (e) { process.stderr.write(`${e.message}\n`); process.exit(EXIT.usage); }
}

// fleet export (src/snapshot.js): one fleet-snapshot/1 of this fleet. The
// snapshot is checked before anything is written: a string scrubbing left that
// is an absolute path or holds the home directory is exit 70 naming its JSON
// path, and nothing is written or printed. --out writes a temporary file in
// the target's directory, mode 0600, and renames it over the target.
async function exportSnapshot(pos, flags) {
  const fail = (code, msg) => { process.stderr.write(`fleet export: ${msg}\n`); process.exit(code); };
  const USAGE = 'usage: fleet export [--config <file>] [--out <file> | --dry-run] [--host <label>]';
  const unknown = Object.keys(flags).filter(k => !['config', 'out', 'dry-run', 'host'].includes(k));
  if (unknown.length) fail(EXIT.usage, `unknown option ${unknown.map(k => `--${k}`).join(', ')}; ${USAGE}`);
  const value = k => typeof flags[k] === 'string' && flags[k].trim() !== '' && !flags[k].startsWith('--');
  for (const k of ['config', 'out', 'host']) if (k in flags && !value(k)) fail(EXIT.usage, `--${k} needs a value; ${USAGE}`);
  if (pos.length !== 1) fail(EXIT.usage, `unexpected argument ${pos.slice(1).join(' ')}; ${USAGE}`);
  if (('out' in flags) === Boolean(flags['dry-run'])) fail(EXIT.usage, `give one of --out <file> or --dry-run; ${USAGE}`);

  const file = path.resolve(flags.config || process.env.FLEET_CONFIG || 'fleet.config.json');
  const cfg = config({ config: file });
  const snapshotMod = require('../src/snapshot');
  let built;
  try {
    built = await snapshotMod.build({ fleet: { file, config: cfg }, host: flags.host || require('os').hostname() });
  } catch (e) {
    fail(EXIT.internal, `${e.status === 502 ? 'tracker read failed: ' : ''}${e.message}`);
  }
  const { snapshot, leaks } = built;
  if (leaks.length) {
    fail(EXIT.internal, `refused: ${leaks.length} value(s) are an absolute path or hold the home directory; nothing written. Each, by JSON path:\n${leaks.map(p => `  ${p}`).join('\n')}`);
  }
  const v = snapshotMod.validate(snapshot);
  if (!v.ok) fail(EXIT.internal, `the snapshot does not validate; nothing written:\n${v.problems.map(p => `  ${p}`).join('\n')}`);
  const text = JSON.stringify(snapshot, null, 2) + '\n';

  if (flags['dry-run']) { process.stdout.write(text); process.exit(EXIT.ok); }

  const target = path.resolve(flags.out);
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`);
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try { fs.fchmodSync(fd, 0o600); fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* never created, or already renamed */ }
    fail(EXIT.internal, `cannot write ${target}: ${e.message}`);
  }
  process.stderr.write(`fleet export: wrote ${target} (${snapshot.packages.packages.length} packages, ${snapshot.sessions.sessions.length} sessions, ${snapshot.cycles.length} cycles)\n`);
  process.exit(EXIT.ok);
}

// fleet attach (N0.4): a person reaches a running tmux worker without knowing
// the socket or the target (N-D5). The package is an id (N0.4) or an issue
// (449, #449); of several records, the latest startedAt is the one. A record
// with no terminal predates workerTerminal and was launched detached. Live is
// what stop and reap judge by: the pid exists and is the process launched.
// Exit: 64 usage or unknown package, 65 detached, 66 not alive, 69 tmux does
// not run, else tmux's own code. Nothing here writes state.
const ATTACH_USAGE = 'usage: fleet attach <package-id | #issue | issue> [--config <file>] [--print]';
const EXIT_DETACHED = 65;
const EXIT_NOT_ALIVE = 66;

function shellWord(s) { return /^[A-Za-z0-9._:\/=@%+,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`; }

function attach(pos, flags) {
  const fail = (code, msg) => { process.stderr.write(`fleet attach: ${msg}\n`); process.exit(code); };
  const unknown = Object.keys(flags).filter(k => !['config', 'print'].includes(k));
  if (unknown.length) fail(EXIT.usage, `unknown option ${unknown.map(k => `--${k}`).join(', ')}; ${ATTACH_USAGE}`);
  if ('config' in flags && (typeof flags.config !== 'string' || !flags.config.trim())) fail(EXIT.usage, `--config needs a file; ${ATTACH_USAGE}`);
  if (pos.length !== 2 || !String(pos[1]).trim()) fail(EXIT.usage, ATTACH_USAGE);
  const want = String(pos[1]).trim();
  const issue = /^#?\d+$/.test(want) ? Number(want.replace(/^#/, '')) : null;

  const cfg = config(flags);
  const state = new Store(cfg.stateDir).load();
  const matches = Object.values(state.sessions || {})
    .filter(s => s && (issue !== null ? Number(s.issue) === issue : s.id === want))
    .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0));
  if (!matches.length) fail(EXIT.usage, `no session for ${want} in ${cfg.stateDir}; fleet status lists them`);
  const s = matches[0];
  const name = s.id || `#${s.issue}`;
  const t = s.terminal || { kind: 'detached' };
  if (t.kind !== 'tmux') fail(EXIT_DETACHED, `${name} was launched detached; set workerTerminal: "tmux" for new launches`);
  if (typeof t.socket !== 'string' || !t.socket || typeof t.target !== 'string' || !t.target) {
    fail(EXIT.internal, `${name} (#${s.issue}) is a tmux record with no socket or target: ${JSON.stringify(t)}`);
  }
  if (!(isAlive(s.pid) && sameProcess(s.pid, s.procStart))) {
    fail(EXIT_NOT_ALIVE, `${name} (#${s.issue}) is not alive: pid ${s.pid || '-'} ${isAlive(s.pid) ? 'is another process now (procStart differs)' : 'is gone'}; status ${s.status}${s.outcome ? `, outcome ${s.outcome}` : ''}`);
  }
  const args = ['-L', t.socket, 'attach', '-t', t.target];
  if (flags.print) { process.stdout.write(`${['tmux', ...args].map(shellWord).join(' ')}\n`); process.exit(EXIT.ok); }
  const bin = (cfg.bins && cfg.bins.tmux) || process.env.TMUX_BIN || 'tmux';
  const r = require('child_process').spawnSync(bin, args, { stdio: 'inherit' });
  if (r.error) fail(EXIT.missingBinary, `${bin} does not run (${r.error.message}); install tmux, or set bins.tmux or TMUX_BIN`);
  process.exit(r.status === null ? EXIT.internal : r.status);
}

function main() {
  // fleet ui is fleet-ui.js with its arguments as given: its flags are its own,
  // so they are not parsed here.
  if (process.argv[2] === 'ui') {
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'fleet-ui.js'), ...process.argv.slice(3)], { stdio: 'inherit' });
    if (r.error) { process.stderr.write(`fleet ui: ${r.error.message}\n`); process.exit(EXIT.internal); }
    process.exit(r.status === null ? EXIT.internal : r.status);
  }
  const { _: pos, flags, configs } = parse(process.argv.slice(2));
  const cmd = pos[0];
  if (!cmd || flags.help || cmd === 'help') usage(cmd ? EXIT.ok : EXIT.usage);

  if (cmd === 'daemon') {
    // Runs until SIGTERM/SIGINT; each cycle is `fleet cycle --apply` for one config.
    const files = configs.length ? configs : [process.env.FLEET_CONFIG || 'fleet.config.json'];
    if (files.some(f => f === undefined)) { process.stderr.write('fleet daemon: --config needs a file\n'); process.exit(EXIT.usage); }
    if ('interval' in flags && flags.interval === undefined) { process.stderr.write('fleet daemon: --interval needs a number of minutes\n'); process.exit(EXIT.usage); }
    try { require('../src/daemon').start({ files, intervalMinutes: flags.interval, fleetBin: __filename }); }
    catch (e) {
      if (e.code !== 'EUSAGE' && e.code !== 'ECONFIG') throw e;
      process.stderr.write(`${e.message}\n`); process.exit(EXIT.usage);
    }
    return;
  }

  if (cmd === 'cycle') {
    const cfg = config(flags);
    const { report: r, exit } = runCycle(cfg, { apply: Boolean(flags.apply), log: m => process.stderr.write(`fleet: ${m}\n`) });
    process.stdout.write(flags.json ? JSON.stringify(r, null, 2) + '\n' : report.render(r) + '\n');
    process.stderr.write(report.summarize(r) + '\n');
    process.exit(exit);
  }

  if (cmd === 'launch') {
    // The cycle is the only launch path; this narrows it to one issue so a
    // coordinator can dispatch a single package by hand and still get the
    // same worktree, scope commit, claim and record.
    const n = Number(pos[1] || flags.issue);
    if (!Number.isInteger(n)) usage();
    const cfg = config(flags);
    process.env.FLEET_ONLY_ISSUE = String(n);
    const { report: r, exit } = runCycle(cfg, { apply: Boolean(flags.apply) });
    const mine = r.launched.filter(l => l.issue === n);
    // The alarms for this issue, and every alarm with no issue: those are the
    // fleet's own (latched, locked, a failed read) and are why nothing launched.
    const alarms = r.alarms.filter(a => a.issue === n || a.issue == null);
    // The cycle raises `latched` only under --apply; a dry run names the latch
    // too, with the same detail, read from the state the cycle left as it was.
    if (!flags.apply && !alarms.some(a => a.code === 'latched')) {
      const latched = new Store(cfg.stateDir).load().latched;
      if (latched) alarms.push({ code: 'latched', detail: `stop condition fired at ${latched.at} after ${latched.streak} cycles without movement; run \`fleet resume --reason <text>\`` });
    }
    process.stdout.write(JSON.stringify({ cycleId: r.cycleId, launched: mine, alarms, dryRun: r.dryRun }, null, 2) + '\n');
    // A launch: 0, whatever alarms are listed. Else an alarm for the issue:
    // internal. Else the cycle's own exit (78 latched, 79 locked).
    process.exit(mine.length ? EXIT.ok : (alarms.some(a => a.issue === n) ? EXIT.internal : exit));
  }

  if (cmd === 'claim') {
    // An external worker's operator starts on its assigned package. Exit 1 on
    // a refusal, which changes nothing; 64 on bad arguments.
    const n = Number(pos[1]);
    const worker = pos[2];
    // An unknown flag is refused, never ignored: a mistyped --dry-run would
    // otherwise push the branch and start a real session.
    const unknown = Object.keys(flags).filter(k => !['dry-run', 'interactive', 'resume', 'config'].includes(k));
    if (unknown.length) { process.stderr.write(`fleet claim: unknown option ${unknown.map(k => `--${k}`).join(', ')}\n`); }
    if (unknown.length || !/^\d+$/.test(String(pos[1] || '')) || !Number.isInteger(n) || n <= 0 || typeof worker !== 'string' || pos.length !== 3) {
      process.stderr.write('fleet claim: usage: fleet claim [--resume] [--dry-run] [--interactive] <issue> <worker>\n');
      process.exit(EXIT.usage);
    }
    const cfg = config(flags);
    const resume = Boolean(flags.resume);
    const r = require('../src/claim').claim(cfg, { issue: n, worker, dryRun: Boolean(flags['dry-run']), interactive: Boolean(flags.interactive), resume }, { tracker: new Tracker(cfg.bins, cfg.forges) });
    if (!r.ok) { process.stderr.write(`fleet claim: ${r.source === 'claim' ? 'claim' : 'launch'}-${r.stage}: ${r.error}\n`); process.exit(1); }
    const p = r.plan;
    const head = [`issue: #${p.issue} ${p.id}`, `worktree: ${p.worktree}`, `branch: ${p.branch}`, `base: ${p.base}`, `identity: ${p.identity}`, `session: ${p.session}`];
    if (resume) head.push(`pr: #${p.pr} at ${p.head}`, `reason: ${p.reason}`);
    if (r.dryRun) {
      process.stdout.write(`${head.join('\n')}\nlane:\n${JSON.stringify(p.lane, null, 2)}\nprompt:\n${r.prompt}\n`);
      process.stderr.write('fleet claim: dry run; nothing written\n');
      process.exit(EXIT.ok);
    }
    if (r.status !== undefined) process.exit(r.status);
    process.stdout.write(`${head.join('\n')}\npid: ${r.pid}\nlog: ${r.logPath}\n`);
    process.stderr.write(`fleet claim: ${p.branch} ${resume ? 'checked out at the PR head, nothing pushed' : 'pushed'}; claude -p started detached in ${p.worktree}\n`);
    process.exit(EXIT.ok);
  }

  if (cmd === 'standards') {
    // Drafts a manifest for a human to commit. Reads the clone, writes at most
    // one new file with --write, and never stages, commits or pushes.
    if (pos[1] !== 'init') usage();
    if (typeof flags.target !== 'string') { process.stderr.write('fleet standards init: --target <owner/repo> is required\n'); process.exit(EXIT.usage); }
    const cfg = config(flags);
    const target = cfg.targets.find(t => t.repo === flags.target);
    if (!target) {
      process.stderr.write(`fleet standards init: ${flags.target} is not in targets[] (${cfg.targets.map(t => t.repo).join(', ')})\n`);
      process.exit(EXIT.usage);
    }
    const manifestPath = path.join(target.localPath, '.claude', 'standards.json');
    if (flags.write && fs.existsSync(manifestPath)) {
      process.stderr.write(`fleet standards init: ${manifestPath} exists; refusing to overwrite it\n`);
      process.exit(1);
    }
    let draft;
    try { draft = require('../src/standards').draftManifest(target.localPath); }
    catch (e) { process.stderr.write(`fleet standards init: ${e.message}\n`); process.exit(1); }
    const text = JSON.stringify(draft.manifest, null, 2) + '\n';
    process.stdout.write(text);
    for (const n of draft.notes) process.stderr.write(`fleet standards init: ${n}\n`);
    if (flags.write) {
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, text, { flag: 'wx' });
      process.stderr.write(`fleet standards init: wrote ${manifestPath}; review it and commit it yourself\n`);
    }
    const checker = path.join(cfg.scriptsDir, 'check-standards.js');
    if (!fs.existsSync(checker)) { process.stderr.write(`fleet standards init: no validator at ${checker}; the draft is not validated\n`); process.exit(1); }
    const ls = run(cfg.bins.git, ['-C', target.localPath, 'ls-files', '-z'], { timeoutMs: 60000 });
    if (ls.status !== 0) {
      process.stderr.write(`fleet standards init: git ls-files failed in ${target.localPath}: ${ls.error || ls.stderr.trim()}; the draft is not validated\n`);
      process.exit(1);
    }
    const files = ls.stdout.split('\0').filter(Boolean);
    const v = require(checker).validateStandards({ text, files });
    for (const w of v.warnings) process.stderr.write(`fleet standards init: warning: ${w}\n`);
    if (!v.ok) {
      for (const d of v.defects) process.stderr.write(`fleet standards init: defect: ${d}\n`);
      process.stderr.write('fleet standards init: the draft does not validate\n');
      process.exit(1);
    }
    process.stderr.write('fleet standards init: the draft validates\n');
    process.exit(EXIT.ok);
  }

  if (cmd === 'install') {
    // Writes the worker files on a new branch and pushes it; never opens a PR.
    // By default it enables the plugin in .claude/settings.json; --copy commits
    // copies of the hooks, the contract and their registrations instead.
    if (typeof flags.target !== 'string') { process.stderr.write('fleet install: --target <owner/repo> is required\n'); process.exit(EXIT.usage); }
    const cfg = config(flags);
    const target = cfg.targets.find(t => t.repo === flags.target);
    if (!target) {
      process.stderr.write(`fleet install: ${flags.target} is not in targets[] (${cfg.targets.map(t => t.repo).join(', ')})\n`);
      process.exit(EXIT.usage);
    }
    const install = require('../src/install');
    const copy = Boolean(flags.copy);
    const list = p => { for (const x of p.files) process.stdout.write(`${x.status.padEnd(6)} ${x.path}\n`); };
    if (!flags.apply) {
      let p;
      try { p = install.plan(cfg, target, { copy }); } catch (e) { process.stderr.write(`fleet install: ${e.message}\n`); process.exit(1); }
      list(p);
      process.stderr.write(`fleet install: dry run against ${p.ref}; nothing written. Run with --apply to write the files on a branch\n`);
      process.exit(EXIT.ok);
    }
    let r;
    try { r = install.apply(cfg, target, undefined, { copy }); } catch (e) { process.stderr.write(`fleet install: ${e.message}\n`); process.exit(1); }
    if (!r.ok) { process.stderr.write(`fleet install: ${r.stage}: ${r.error}\n`); process.exit(1); }
    list(r.plan);
    if (!r.branch) { process.stderr.write(`fleet install: every worker file in ${target.repo} is the same as the plugin's on ${r.plan.ref}; no branch created\n`); process.exit(EXIT.ok); }
    process.stderr.write(`fleet install: committed and pushed ${r.branch} from ${r.worktree}; open the PR with:\n`);
    process.stdout.write(`${r.prCommand}\n`);
    process.exit(EXIT.ok);
  }

  if (cmd === 'reap') {
    const cfg = config(flags);
    const store = new Store(cfg.stateDir);
    const tracker = new Tracker(cfg.bins, cfg.forges);
    const state = store.load();
    const pulls = [];
    const heads = Object.values(state.sessions).map(s => s.branch);
    for (const t of cfg.targets) { const p = tracker.listPulls(t.repo, heads); if (p.ok) pulls.push(...p.pulls); }
    const out = reapMod.reap(cfg, state, pulls);
    if (flags.apply) store.save(state);
    process.stdout.write(JSON.stringify({ dryRun: !flags.apply, ...out }, null, 2) + '\n');
    process.exit(EXIT.ok);
  }

  if (cmd === 'unblock') {
    // src/unblock.js. An unknown flag is refused, never ignored: a mistyped
    // --apply would otherwise be a silent dry run.
    const sub = pos[1];
    const allowed = sub === 'list' ? ['json', 'config'] : ['item', 'option', 'note', 'allow', 'apply', 'config'];
    const unknown = Object.keys(flags).filter(k => !allowed.includes(k));
    const str = k => typeof flags[k] === 'string' && flags[k].trim() !== '' && !flags[k].includes('\0');
    const USAGE = 'fleet unblock: usage: fleet unblock list [--json] | fleet unblock apply --item <id> --option <key> [--note <text>] [--allow <rule>]... [--apply]';
    if (unknown.length) process.stderr.write(`fleet unblock: unknown option ${unknown.map(k => `--${k}`).join(', ')}\n`);
    const allowOk =!('allow' in flags) || (sub === 'apply' && Array.isArray(flags.allow) && flags.allow.every(r => typeof r === 'string' && r.trim() !== '' && !r.includes('\0') && !r.startsWith('--')));
    const badApply = sub === 'apply' && (!allowOk || !str('item') || !str('option') || ('note' in flags && (typeof flags.note !== 'string' || flags.note.includes('\0'))));
    if (unknown.length || !['list', 'apply'].includes(sub) || pos.length !== 2 || badApply) { process.stderr.write(`${USAGE}\n`); process.exit(EXIT.usage); }
    const cfg = config(flags);
    const unblock = require('../src/unblock');
    const deps = { store: new Store(cfg.stateDir), tracker: new Tracker(cfg.bins, cfg.forges) };
    if (sub === 'list') {
      let r;
      try { r = unblock.list(cfg, deps); }
      catch (e) { if (e.code !== 'EREAD') throw e; process.stderr.write(`fleet unblock: ${e.message}\n`); process.exit(EXIT.internal); }
      if (flags.json) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
      else {
        if (!r.items.length) process.stdout.write('nothing is blocked\n');
        for (const i of r.items) {
          process.stdout.write(`${i.id}  ${i.source}${i.package ? ` ${i.package}` : ''}${i.issue ? ` #${i.issue}` : ''}: ${i.question || i.raw || ''}\n`);
          process.stdout.write(`    class ${i.class || 'none'} · policy: ${i.policy}\n`);
          for (const o of i.options) process.stdout.write(`    ${o.key === i.recommended ? '*' : ' '} ${o.key}: ${o.label}\n`);
        }
      }
      process.exit(EXIT.ok);
    }
    const file = path.resolve(flags.config || process.env.FLEET_CONFIG || 'fleet.config.json');
    const r = unblock.apply(cfg, { item: flags.item, option: flags.option, note: flags.note, allow: flags.allow || [], apply: Boolean(flags.apply), configFile: file }, deps);
    process.stdout.write(JSON.stringify(r.report, null, 2) + '\n');
    process.stderr.write(`fleet unblock: ${r.summary}\n`);
    process.exit(r.exit);
  }

  if (cmd === 'journal') {
    // src/journal.js read: what the exceptions' record holds (J0.10), the read
    // GET /api/fleets/:id/journal makes. Read-only. --limit keeps the newest n
    // of what --issue and --since keep; with none, every event. An unknown
    // flag is refused, as unblock's are.
    const allowed = ['json', 'limit', 'issue', 'since', 'config'];
    const unknown = Object.keys(flags).filter(k => !allowed.includes(k));
    const count = k => typeof flags[k] === 'string' && /^[1-9]\d*$/.test(flags[k]) && Number.isSafeInteger(Number(flags[k]));
    const bad = [];
    if (unknown.length) bad.push(`unknown option ${unknown.map(k => `--${k}`).join(', ')}`);
    if (pos.length !== 1) bad.push(`unexpected argument ${pos.slice(1).map(a => JSON.stringify(a)).join(', ')}`);
    for (const k of ['limit', 'issue']) if (k in flags && !count(k)) bad.push(`--${k} takes a positive integer`);
    if ('since' in flags && (typeof flags.since !== 'string' || Number.isNaN(Date.parse(flags.since)))) bad.push('--since takes an ISO 8601 time');
    if (bad.length) {
      for (const b of bad) process.stderr.write(`fleet journal: ${b}\n`);
      process.stderr.write('fleet journal: usage: fleet journal [--json] [--limit <n>] [--issue <n>] [--since <iso>]\n');
      process.exit(EXIT.usage);
    }
    const cfg = config(flags);
    const r = require('../src/journal').read(cfg.stateDir, {
      since: flags.since,
      issue: 'issue' in flags ? Number(flags.issue) : undefined,
      limit: 'limit' in flags ? Number(flags.limit) : undefined,
    });
    if (flags.json) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
    else {
      // One line per event: a line break in a note or a detail is a space.
      const flat = v => String(v).replace(/\s*[\r\n]+\s*/g, ' ');
      for (const e of r.events) {
        const what = [e.issue !== undefined && e.issue !== null ? `#${e.issue}` : null, e.package].filter(Boolean).join(' ');
        const parts = [e.at, e.type, e.key, what,
          e.by ? `by ${e.by}` : null,
          e.option ? `${e.option}${e.label ? ` (${e.label})` : ''}` : null,
          e.note, e.detail];
        process.stdout.write(parts.filter(p => p !== undefined && p !== null && p !== '').map(flat).join('  ') + '\n');
      }
      if (r.skipped) process.stderr.write(`fleet journal: ${r.skipped} line${r.skipped === 1 ? '' : 's'} skipped: not an event (a torn line)\n`);
    }
    process.exit(EXIT.ok);
  }

  if (cmd === 'export') {
    exportSnapshot(pos, flags).catch(e => { process.stderr.write(`fleet export: ${e && e.stack || e}\n`); process.exit(EXIT.internal); });
    return;
  }

  if (cmd === 'attach') attach(pos, flags);

  if (cmd === 'status') {
    const cfg = config(flags);
    const store = new Store(cfg.stateDir);
    const state = store.load();
    // lastResultAt: the time of the session's last result event, which a tmux
    // worker's relay writes to <exit>.result (bin/fleet-worker-tty.js).
    const lastResultAt = s => {
      if (!s.exitPath) return null;
      try { return fs.readFileSync(`${s.exitPath}.result`, 'utf8').trim() || null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    };
    // Only a session that has one carries the field.
    const sessions = Object.values(state.sessions).map(s => {
      const at = lastResultAt(s);
      return { ...s, alive: ['launching', 'running'].includes(s.status) && isAlive(s.pid), ...(at ? { lastResultAt: at } : {}) };
    });
    const view = { stateDir: cfg.stateDir, streak: state.streak, latched: state.latched, lastCycleId: state.lastCycleId, unposted: state.unposted, sessions, dispatches: state.dispatches };
    if (flags.json) process.stdout.write(JSON.stringify(view, null, 2) + '\n');
    else {
      process.stdout.write(`state: ${cfg.stateDir}\nstreak: ${state.streak}${state.latched ? `  LATCHED at ${state.latched.at}: ${state.latched.reason}` : ''}\nlast cycle: ${state.lastCycleId || 'none'}\n`);
      for (const s of sessions) process.stdout.write(`  #${s.issue} ${s.id} worker:${s.worker} ${s.status}${s.alive ? ' (alive)' : ''} attempt ${s.attempt} tier ${s.tier} ${s.branch} pid ${s.pid || '-'} ${s.outcome || ''}${s.lastResultAt ? ` last result ${s.lastResultAt}` : ''}\n`);
    }
    process.exit(EXIT.ok);
  }

  if (cmd === 'resume') {
    if (!flags.reason) { process.stderr.write('fleet resume: --reason <text> is required; the reason is recorded.\n'); process.exit(EXIT.usage); }
    const cfg = config(flags);
    const store = new Store(cfg.stateDir);
    const state = store.load();
    const was = require('../src/store').resumeLatch(state, flags.reason);
    store.save(state);
    process.stdout.write(`latch cleared${was ? ` (was: ${was.reason} at ${was.at})` : ' (was not latched)'}; reason recorded.\n`);
    process.exit(EXIT.ok);
  }

  if (cmd === 'stop') {
    // A coordinator stops one worker (src/stop.js). An unknown flag is refused,
    // never ignored: a mistyped --apply would otherwise be a silent dry run.
    const n = Number(pos[1]);
    const unknown = Object.keys(flags).filter(k => !['apply', 'reason', 'config'].includes(k));
    if (unknown.length) process.stderr.write(`fleet stop: unknown option ${unknown.map(k => `--${k}`).join(', ')}\n`);
    const badReason = 'reason' in flags && (typeof flags.reason !== 'string' || !flags.reason.trim() || flags.reason.includes('\0'));
    if (unknown.length || badReason || !/^\d+$/.test(String(pos[1] || '')) || !Number.isInteger(n) || n <= 0 || pos.length !== 2) {
      process.stderr.write('fleet stop: usage: fleet stop <issue> [--apply] [--reason <text>]; a --reason must not be blank\n');
      process.exit(EXIT.usage);
    }
    const cfg = config(flags);
    const r = require('../src/stop').stop(cfg, { issue: n, apply: Boolean(flags.apply), reason: flags.reason }, { store: new Store(cfg.stateDir), tracker: new Tracker(cfg.bins, cfg.forges) });
    process.stdout.write(JSON.stringify(r.report, null, 2) + '\n');
    process.stderr.write(`fleet stop: ${r.summary}\n`);
    process.exit(r.exit);
  }

  if (cmd === 'release') {
    // src/release.js. An unknown flag is refused, never ignored.
    const unknown = Object.keys(flags).filter(k => !['apply', 'reason', 'config'].includes(k));
    if (unknown.length) process.stderr.write(`fleet release: unknown option ${unknown.map(k => `--${k}`).join(', ')}\n`);
    const reasonOk = typeof flags.reason === 'string' && flags.reason.trim() && !flags.reason.includes('\0');
    if (unknown.length || !reasonOk || !/^[1-9]\d*$/.test(String(pos[1] || '')) || pos.length !== 2) {
      process.stderr.write('fleet release: usage: fleet release <issue> --reason <text> [--apply]; the reason is recorded\n');
      process.exit(EXIT.usage);
    }
    const cfg = config(flags);
    const r = require('../src/release').release(cfg, { issue: Number(pos[1]), apply: Boolean(flags.apply), reason: flags.reason }, { store: new Store(cfg.stateDir), tracker: new Tracker(cfg.bins, cfg.forges) });
    process.stdout.write(JSON.stringify(r.report, null, 2) + '\n');
    process.stderr.write(`fleet release: ${r.summary}\n`);
    process.exit(r.exit);
  }

  if (cmd === 'close' || cmd === 'reopen') {
    // src/close.js. An unknown flag is refused, never ignored: a mistyped
    // --apply would otherwise be a silent dry run.
    const allowed = cmd === 'close' ? ['apply', 'force', 'reason', 'config'] : ['reason', 'config'];
    const unknown = Object.keys(flags).filter(k => !allowed.includes(k));
    if (unknown.length) process.stderr.write(`fleet ${cmd}: unknown option ${unknown.map(k => `--${k}`).join(', ')}\n`);
    const blank = 'reason' in flags && (typeof flags.reason !== 'string' || !flags.reason.trim());
    const needReason = (cmd === 'reopen' || flags.force) && !('reason' in flags);
    if (unknown.length || blank || needReason || pos.length !== 1) {
      process.stderr.write(cmd === 'close'
        ? 'fleet close: usage: fleet close [--apply] [--force --reason <text>]; --force needs a --reason, and a --reason must not be blank\n'
        : 'fleet reopen: usage: fleet reopen --reason <text>; the reason is recorded\n');
      process.exit(EXIT.usage);
    }
    const cfg = config(flags);
    const closeMod = require('../src/close');
    const deps = { store: new Store(cfg.stateDir), tracker: new Tracker(cfg.bins, cfg.forges) };
    const r = cmd === 'close'
      ? closeMod.close(cfg, { apply: Boolean(flags.apply), force: Boolean(flags.force), reason: flags.reason || null }, deps)
      : closeMod.reopen(cfg, { reason: flags.reason }, deps);
    process.stdout.write(JSON.stringify(r.report, null, 2) + '\n');
    process.stderr.write(`fleet ${cmd}: ${r.summary}\n`);
    process.exit(r.exit);
  }

  if (cmd === 'doctor') {
    const cfg = config(flags);
    let bad = 0;
    // --json: one object at the end, { checks: [{ level, label, detail }],
    // effectiveConfig: [{ path, value, layer }] }, in place of the lines.
    const json = Boolean(flags.json);
    const checks = [];
    const line = (level, label, detail, text) => { checks.push({ level, label, detail: detail || '' }); if (!json) process.stdout.write(text); };
    const check = (ok, label, detail) => { line(ok ? 'ok' : 'FAIL', label, detail, `${ok ? 'ok   ' : 'FAIL '} ${label}${detail ? `: ${detail}` : ''}\n`); if (!ok) bad++; };
    const warn = (label, detail) => line('WARN', label, detail, `WARN  ${label}: ${detail}\n`);
    // Each setting, its value and the layer that set it (config.js cfg.sources).
    const effective = effectiveConfig(cfg);
    if (!json) {
      process.stdout.write('effective config:\n');
      for (const e of effective) process.stdout.write(`  ${e.path} ${typeof e.value === 'string' ? e.value : JSON.stringify(e.value)} (${e.layer})\n`);
    }
    // The decision policy (F0.6): what `fleet unblock list` marks policy: apply.
    check(true, 'decision policy', `${cfg.decisionPolicy}; classes ${cfg.decisionPolicyAllow.join(', ') || 'none'}; at most ${cfg.decisionPolicyMaxPerPackage} per package`);
    // tmux takes -V and has no --version (#476).
    for (const [name, bin] of Object.entries(cfg.bins)) { const r = run(bin, name === 'tmux' ? ['-V'] : ['--version'], { timeoutMs: 15000 }); check(r.status === 0, `${name} (${bin})`, r.status === 0 ? r.stdout.trim().split('\n')[0] : (r.error || r.stderr.trim())); }
    // The forge of each repo, where it came from, and for Gitea the token's login.
    {
      const tracker = new Tracker(cfg.bins, cfg.forges);
      for (const [repo, f] of Object.entries(cfg.forges)) {
        const where = f.type === 'gitea' ? `gitea ${f.url}` : 'github';
        if (f.type !== 'gitea') { check(true, `forge ${repo}`, `${where} (from ${f.source})`); continue; }
        const me = tracker.login(repo);
        check(me.ok, `forge ${repo}`, me.ok ? `${where} (from ${f.source}), token of ${me.login}` : `${where} (from ${f.source}): ${me.error}`);
      }
      for (const t of cfg.targets) if (t.forge.mismatch) warn(`forge ${t.repo}`, `the config names github, and ${t.forge.mismatch}; the config wins`);
    }
    check(fs.existsSync(path.join(cfg.scriptsDir, 'sync-cells.sh')), 'sync-cells.sh', cfg.scriptsDir);
    check(fs.existsSync(path.join(cfg.scriptsDir, 'assign-cells.sh')), 'assign-cells.sh', cfg.scriptsDir);
    check(fs.existsSync(cfg.contractPath), 'worker-contract.md', cfg.contractPath);
    const emit = run('bash', [path.join(cfg.scriptsDir, 'sync-cells.sh'), '--help'], { timeoutMs: 15000 });
    check(/--emit-state/.test(emit.stdout), 'sync-cells.sh supports --emit-state', 'needs agentic-work-packages >= 1.4.1');
    check(/--epic/.test(emit.stdout), 'sync-cells.sh supports --epic', 'needs an agentic-work-packages with sync-cells.sh --epic');
    // The launch precondition instructions-leak, for every worktree under worktreesDir.
    if (cfg.isolateWorkers) {
      const leaks = require('../src/launch').instructionFilesFrom(cfg.worktreesDir);
      check(!leaks.length, `no instruction file in worktreesDir or an ancestor: ${cfg.worktreesDir}`, leaks.length ? `${leaks.join(', ')}; an isolated worker would read ${leaks.length > 1 ? 'them' : 'it'}, so launch refuses instructions-leak. Set worktreesDir to a directory with no CLAUDE.md, CLAUDE.local.md or .claude/CLAUDE.md in it or any ancestor, or set isolateWorkers to false` : '');
    } else check(true, `no instruction file in worktreesDir or an ancestor: ${cfg.worktreesDir}`, 'not checked, isolateWorkers is false');
    for (const [i, t] of cfg.targets.entries()) {
      check(fs.existsSync(t.localPath), `clone ${t.repo}`, t.localPath);
      // The ref workers are cut from and open PRs against (launch.js baseRef).
      const launchMod = require('../src/launch');
      const base = launchMod.baseRef(t);
      const be = launchMod.baseRefExists(cfg, t);
      check(be.ok && be.exists, `base ref ${t.repo}: ${base}`, !be.ok ? `cannot be read: ${be.error}`
        : be.exists ? `exists${t.integrationBranch ? ` (integrationBranch; PRs open against ${t.integrationBranch})` : ''}`
        : `missing${t.integrationBranch ? `; launch refuses integration-branch-missing. Create it by running ${launchMod.createIntegrationCommand(t)} in ${t.localPath}` : `; fetch origin in ${t.localPath}`}`);
      // With isolateWorkers, the target's settings on the base ref enable the
      // plugin, or its committed worker files match the plugin's.
      require('../src/install').doctor(cfg, t, check);
      // A WARN names a broad allow rule; it does not fail doctor or refuse a launch.
      const broad = broadAllowRules(cfg, t);
      if (!broad.ok) warn(`allow rules in ${t.repo}`, `.claude/settings.json on ${broad.ref} cannot be read, so its allow rules are not checked: ${broad.error}`);
      else for (const r of broad.rules) warn(`broad allow rule in ${t.repo}: ${r}`, `.claude/settings.json on ${broad.ref} ${broadWhy(r)}`);
      // The same check over the config layers' rules (user, fleet, target),
      // which launch passes as --allowedTools; the WARN names the layer.
      for (const r of (cfg.sources[`targets[${i}].permissions.allow`] || []).filter(x => BROAD_RULE.test(x.rule))) {
        const where = r.layer === 'target' ? `targets[${i}].permissions.allow in the fleet config` : r.layer.startsWith('user:') ? `the user config ${r.layer.slice(5)} (${r.layer})` : r.layer;
        warn(`broad allow rule in ${t.repo}: ${r.rule}`, `${where} ${broadWhy(r.rule)}`);
      }
      const tr = trust.isTrusted(cfg.bins.git, t.localPath);
      check(tr.trusted, `workspace trusted for -p permission rules: ${t.repo}`, tr.trusted ? tr.key : `not trusted; ${trust.howToTrust(tr)}`);
      // The launch precondition identity-missing: whose name the scope commit carries.
      const id = require('../src/launch').readIdentity(cfg.bins.git, t.localPath);
      check(id.ok, `commit identity for ${t.repo}`, id.ok ? `${id.name} <${id.email}>` : id.error);
    }
    const tracker = new Tracker(cfg.bins, cfg.forges);
    const labels = run(cfg.bins.gh, ['label', 'list', '--repo', cfg.repo, '--limit', '200', '--json', 'name', '--jq', '[.[].name]'], { timeoutMs: 60000 });
    if (labels.status === 0) {
      let have = []; try { have = JSON.parse(labels.stdout); } catch { /* ignore */ }
      for (const l of ['agent-ready', 'cell:queued', 'cell:active', 'cell:awaiting-review', 'cell:blocked', 'cell:merged', 'cell:contract-change', ...cfg.workerIds.map(w => `worker:${w}`), ...(cfg.readyForReview ? ['ready-for-review'] : [])]) check(have.includes(l), `label ${l}`, have.includes(l) ? '' : 'run bootstrap-github-labels.sh');
    } else check(false, `gh label list ${cfg.repo}`, labels.error || labels.stderr.trim());
    // Label provenance (X0.3): who applied agent-ready, cell:* and worker:* on
    // the epic's open issues, the packages the cycle acts on. Off, it reads nothing.
    const list = tracker.listIssues(cfg.repo, { label: cfg.programLabel });
    if (!cfg.coordinators.length) warn('coordinators', 'not set; fleet trusts agent-ready, cell:* and worker:* from any account');
    else {
      const me = tracker.login(cfg.repo);
      if (!me.ok) check(false, "fleet's gh login", `cannot be read: ${me.error}`);
      // Logins compare lowercased, as the cycle's coordinator check does (X0.3b).
      else if (!cfg.coordinators.some(c => String(c).toLowerCase() === me.login.toLowerCase())) check(false, `fleet's gh login ${me.login} is not in coordinators`, `${cfg.coordinators.join(', ')}; sync, assign and promote write labels as it, so the cycle refuses config-invalid`);
      if (!list.ok) check(false, 'label provenance', `not checked, issue list ${cfg.repo} cannot be read: ${list.error}`);
      else {
        const open = list.issues.filter(i => String(i.state).toUpperCase() === 'OPEN' && scope.partOf(i.body) === cfg.epic);
        const judged = open.filter(i => i.labels.some(provenance.JUDGED)).length;
        const p = provenance.foreign(cfg, open, tracker);
        for (const e of p.errors) check(false, `label provenance on #${e.number} ${e.id}`, `timeline cannot be read: ${e.error}`);
        for (const f of p.flagged) check(false, `label ${f.label} on #${f.number} ${f.id}`, `applied by ${f.actor === null ? 'an unknown account (no labeled event by a known login)' : f.actor}, not a coordinator`);
        if (!p.errors.length && !p.flagged.length) check(true, 'label provenance', `${judged} issues, all from coordinators`);
      }
    }
    const epic = tracker.viewIssue(cfg.repo, cfg.epic);
    check(epic.ok, `epic #${cfg.epic}`, epic.ok ? epic.issue.title : epic.error);
    // A package is an open issue that is agent-ready or already carries a
    // cell:* label; a cycle acts only on those whose **Part of** names the epic.
    if (list.ok) {
      const packages = list.issues.filter(i => String(i.state).toUpperCase() === 'OPEN'
        && i.labels.some(l => l === 'agent-ready' || l.startsWith('cell:')));
      const inEpic = packages.filter(i => scope.partOf(i.body) === cfg.epic).length;
      check(true, `packages of epic #${cfg.epic}`, `${inEpic} open in ${cfg.repo}, ${packages.length - inEpic} open outside the epic`);
    } else check(false, `issue list ${cfg.repo}`, list.error);
    if (json) process.stdout.write(JSON.stringify({ checks, effectiveConfig: effective }, null, 2) + '\n');
    process.exit(bad ? EXIT.internal : EXIT.ok);
  }

  usage();
}

main();
