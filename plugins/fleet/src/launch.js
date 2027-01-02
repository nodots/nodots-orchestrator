'use strict';

/*
 * Launching a worker for one package.
 *
 * Local mode: a git worktree on the package branch, the SCOPE.json from the
 * issue committed as "<ID>: scope", a plain push (the claim: a rejected push
 * means someone else owns the branch and this launch stops), then a detached
 * `claude -p` in the worktree. The session record is persisted before the
 * spawn so a crash between the two is visible to the next cycle.
 *
 * Cloud mode is a registered seam that returns "not implemented" until the
 * Phase B spike answers how `claude --cloud` behaves.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { run, spawnDetached, spawnTmux, processStart } = require('./exec');
const { defaultColor } = require('./palette');
const scope = require('./scope');
const trust = require('./trust');
const { DEFAULT_WORKER_ENV } = require('./config');

const TIERS = ['cheapest', 'default', 'strongest'];

// FLEET_CRASH_AT=<stage> kills the process at a chosen point so the fixture
// tests can prove recovery. Honored only with FLEET_TEST_HOOKS=1, so a stray
// variable in a real environment cannot stop a launch.
function crashPoint(stage) {
  if (process.env.FLEET_TEST_HOOKS === '1' && process.env.FLEET_CRASH_AT === stage) {
    process.stderr.write(`fleet: FLEET_CRASH_AT=${stage}, exiting\n`);
    process.exit(70);
  }
}

function tierUp(tier) {
  const i = TIERS.indexOf(tier || 'default');
  return TIERS[Math.min(i + 1, TIERS.length - 1)];
}

// **Repo:** `owner/name` on the package header line; a bare name takes the
// host's owner. Same rule as sync-cells.sh.
function declaredRepo(body, hostRepo) {
  const m = /\*\*Repo:\*\*\s*`?([A-Za-z0-9_.\-]+(?:\/[A-Za-z0-9_.\-]+)?)`?/.exec(String(body || ''));
  if (!m) return null;
  return m[1].includes('/') ? m[1] : `${hostRepo.split('/')[0]}/${m[1]}`;
}

function targetFor(cfg, issue) {
  const declared = declaredRepo(issue.body, cfg.repo);
  if (!declared) return cfg.targets[0];
  return cfg.targets.find(t => t.repo === declared) || null;
}

// The prefix rule for "does this rule apply to the lane": the literal prefix of
// a glob is the text before its first *, ?, [ or {, trailing / trimmed, and two
// globs overlap when one prefix is a string prefix of the other. Deliberately
// coarse: it can name a rule that matches nothing in the lane (packages/webapp
// against packages/web), never omit one that does.
function literalPrefix(glob) {
  const s = String(glob);
  const i = s.search(/[*?[{]/);
  return (i === -1 ? s : s.slice(0, i)).replace(/\/+$/, '');
}
function pathsOverlap(a, b) {
  const pa = literalPrefix(a), pb = literalPrefix(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}
// A rule with no paths applies everywhere.
function applicableRules(manifest, allowedPaths) {
  const lane = allowedPaths || [];
  return manifest.rules.filter(r => r.paths === null || r.paths.some(p => lane.some(a => pathsOverlap(p, a))));
}

function checkStandardsModule(cfg) {
  return require(path.join(cfg.scriptsDir, 'check-standards.js'));
}

// The branch a target's workers start from and open their PRs against: its
// integrationBranch when it names one (config.js), else its defaultBranch.
// baseRef is that branch on origin, as the local clone knows it. The manifest
// and settings reads, the worktree start point and the prompt all use it.
function baseBranch(target) { return target.integrationBranch || target.defaultBranch; }
function baseRef(target) { return `origin/${baseBranch(target)}`; }

// The SCOPE.json a launch commits: the issue's block, plus baseBranch for a
// target with integrationBranch, so the worker's hooks measure the lane from
// the branch it was cut from rather than from the default branch.
function laneScope(target, sc) {
  return target.integrationBranch ? { ...sc, baseBranch: target.integrationBranch } : sc;
}

// baseRefExists -> { ok, exists } | { ok:false, error }
function baseRefExists(cfg, target) {
  const r = run(cfg.bins.git, ['-C', target.localPath, 'rev-parse', '--verify', '--quiet', `refs/remotes/${baseRef(target)}^{commit}`], { timeoutMs: 60000 });
  if (r.status === 0) return { ok: true, exists: true };
  if (r.status === 1) return { ok: true, exists: false };
  return { ok: false, error: r.error || r.stderr.trim() || `exit ${r.status}` };
}

// The command that creates a target's missing integration branch from its
// default branch. Run it in the local clone: the push updates its origin/ ref.
function createIntegrationCommand(target) {
  return `git push origin ${target.defaultBranch}:${target.integrationBranch}`;
}

// checkIntegrationBranch -> { ok } | { ok:false, stage, error }
// A target without integrationBranch passes untouched.
function checkIntegrationBranch(cfg, target) {
  if (!target.integrationBranch) return { ok: true };
  const e = baseRefExists(cfg, target);
  const fix = `create it from ${target.defaultBranch} by running ${createIntegrationCommand(target)} in ${target.localPath}`;
  if (!e.ok) return { ok: false, stage: 'integration-branch-missing', error: `${target.repo}: cannot read ${baseRef(target)} in ${target.localPath}, so no worker is launched: ${e.error}; if the branch does not exist, ${fix}` };
  if (!e.exists) return { ok: false, stage: 'integration-branch-missing', error: `${target.repo}: integrationBranch ${target.integrationBranch} does not exist as ${baseRef(target)} in ${target.localPath}, so no worker is launched; ${fix}` };
  return { ok: true };
}

// readBranchStandards -> { ok, manifest } | { ok:false, stage, error }
// The manifest as published on the base ref of the local clone, with the
// tracked file list of that same tree, validated by check-standards.js.
function readBranchStandards(cfg, target) {
  const ref = baseRef(target);
  const rel = path.posix.normalize(target.standards.manifest);
  const g = args => run(cfg.bins.git, ['-C', target.localPath, ...args], { timeoutMs: 60000 });
  const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;
  const ls = g(['ls-tree', '-r', '-z', '--name-only', ref]);
  if (ls.status !== 0) return { ok: false, stage: 'standards-unreadable', error: `${target.repo}: git ls-tree -r --name-only ${ref} failed in ${target.localPath}, so the standards manifest cannot be read and no worker is launched: ${why(ls)}` };
  const files = ls.stdout.split('\0').filter(Boolean);
  if (!files.includes(rel)) return { ok: false, stage: 'standards-missing', error: `${target.repo} has no ${rel} on ${ref}; publish a standards manifest there, or set targets[].standards to "off" in fleet.config.json` };
  const show = g(['show', `${ref}:${rel}`]);
  if (show.status !== 0) return { ok: false, stage: 'standards-unreadable', error: `${target.repo}: git show ${ref}:${rel} failed in ${target.localPath}: ${why(show)}` };
  const v = checkStandardsModule(cfg).validateStandards({ text: show.stdout, files });
  if (!v.ok) return { ok: false, stage: 'standards-invalid', error: `${target.repo}: ${rel} on ${ref} is not a valid standards manifest, so no worker is launched: ${v.defects.join('; ')}` };
  return { ok: true, manifest: v.manifest };
}

// The worktree's copy, read after prepareWorktree and validated again. A copy
// that differs from the one read on the base ref (it changed between the two
// reads, or an adopted branch carries another) is refused standards-invalid:
// the prompt must describe the manifest the dry run reported.
function readWorktreeStandards(cfg, target, worktree, expected) {
  const rel = path.posix.normalize(target.standards.manifest);
  const refuse = msg => ({ ok: false, stage: 'standards-invalid', error: `${target.repo}: ${rel} in ${worktree} ${msg}` });
  let text;
  try { text = fs.readFileSync(path.join(worktree, rel), 'utf8'); } catch (e) { return refuse(`cannot be read (${e.code || e.message}), so it differs from ${baseRef(target)}`); }
  const ls = run(cfg.bins.git, ['-C', worktree, 'ls-files', '-z'], { timeoutMs: 60000 });
  if (ls.status !== 0) return refuse(`cannot be validated: git ls-files failed: ${ls.error || ls.stderr.trim()}`);
  const v = checkStandardsModule(cfg).validateStandards({ text, files: ls.stdout.split('\0').filter(Boolean) });
  if (!v.ok) return refuse(`is not a valid standards manifest: ${v.defects.join('; ')}`);
  if (JSON.stringify(v.manifest) !== JSON.stringify(expected)) return refuse(`differs from the one on ${baseRef(target)} read before the worktree was prepared`);
  return { ok: true, manifest: v.manifest };
}

// An isolated worker (isolateWorkers, config.js) reads settings from the repo
// only, so the target's own .claude/settings.json on the base ref has
// to provide the worker hooks and the plugins the manifest declares. A hook
// counts when a hook command there names its file by path, or when
// agentic-work-packages is enabled there from any marketplace.
const PROJECT_SETTINGS = '.claude/settings.json';
const WORKER_HOOKS = ['enforce-scope', 'require-handoff'];
const HOOKS_PLUGIN = 'agentic-work-packages';

// readBranchSettings -> { ok, settings } | { ok:false, stage, error }
// settings is null when the file is absent from the branch.
function readBranchSettings(cfg, target) {
  const ref = baseRef(target);
  const g = args => run(cfg.bins.git, ['-C', target.localPath, ...args], { timeoutMs: 60000 });
  const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;
  const refuse = msg => ({ ok: false, stage: 'hooks-missing', error: `${target.repo}: ${PROJECT_SETTINGS} on ${ref} ${msg}, so the worker hooks cannot be confirmed and no isolated worker is launched` });
  const ls = g(['ls-tree', '--name-only', ref, '--', PROJECT_SETTINGS]);
  if (ls.status !== 0) return refuse(`cannot be read: git ls-tree failed in ${target.localPath}: ${why(ls)}`);
  if (!ls.stdout.trim()) return { ok: true, settings: null };
  const show = g(['show', `${ref}:${PROJECT_SETTINGS}`]);
  if (show.status !== 0) return refuse(`cannot be read: git show failed in ${target.localPath}: ${why(show)}`);
  let settings;
  try { settings = JSON.parse(show.stdout); } catch (e) { return refuse(`is not valid JSON (${e.message})`); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return refuse('is not a JSON object');
  return { ok: true, settings };
}

function pluginEnabled(settings, key) {
  const ep = settings && settings.enabledPlugins;
  return Boolean(ep && typeof ep === 'object' && ep[key] === true);
}

function hookWiredByPath(settings, name) {
  const file = new RegExp(`(^|[\\\\/"'\\s])${name}\\.c?js(["'\\s]|$)`);
  const events = settings && settings.hooks && typeof settings.hooks === 'object' ? Object.values(settings.hooks) : [];
  return events.some(groups => Array.isArray(groups) && groups.some(g => g && Array.isArray(g.hooks)
    && g.hooks.some(h => h && typeof h.command === 'string' && file.test(h.command))));
}

// checkIsolation -> { ok } | { ok:false, stage, error }
// manifest: the validated standards manifest, or null when standards is "off".
function checkIsolation(cfg, target, manifest) {
  const s = readBranchSettings(cfg, target);
  if (!s.ok) return s;
  const ref = baseRef(target);
  const settings = s.settings;
  const viaPlugin = settings && settings.enabledPlugins && typeof settings.enabledPlugins === 'object'
    && Object.keys(settings.enabledPlugins).some(k => k.startsWith(`${HOOKS_PLUGIN}@`) && pluginEnabled(settings, k));
  const absent = viaPlugin ? [] : WORKER_HOOKS.filter(h => !hookWiredByPath(settings, h));
  if (absent.length) {
    const where = settings ? `${PROJECT_SETTINGS} on ${ref} does not provide` : `there is no ${PROJECT_SETTINGS} on ${ref} to provide`;
    return { ok: false, stage: 'hooks-missing', error: `${target.repo}: ${where} ${absent.join(' or ')}, and an isolated worker (--setting-sources project,local) loads no plugin enabled only in user settings, so ${absent.length > 1 ? 'those hooks' : 'that hook'} would not run. Fix it in that file either way: wire each hook by path in a hooks command (node "$CLAUDE_PROJECT_DIR/.claude/hooks/<hook>.cjs"), or set enabledPlugins["${HOOKS_PLUGIN}@<marketplace>"] to true. Or set isolateWorkers to false in fleet.config.json` };
  }
  const missing = manifest ? manifest.plugins.map(p => `${p.name}@${p.marketplace}`).filter(k => !pluginEnabled(settings, k)) : [];
  if (missing.length) {
    return { ok: false, stage: 'plugin-missing', error: `${target.repo}: the standards manifest declares ${missing.join(', ')}, which ${PROJECT_SETTINGS} on ${ref} does not enable; an isolated worker (--setting-sources project,local) loads no plugin enabled only in user settings. Set enabledPlugins["<name>@<marketplace>"] to true there for each, or set isolateWorkers to false in fleet.config.json` };
  }
  return { ok: true };
}

// Claude Code loads CLAUDE.md and .claude/CLAUDE.md from every ancestor of the
// working directory as project instructions, and --setting-sources does not
// keep them out: a worktree under $HOME loads the operator's
// ~/.claude/CLAUDE.md. Isolation holds only when no ancestor of the worktree
// holds an instruction file.
const INSTRUCTION_FILES = ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')];

// instructionFilesFrom(dir) -> the instruction files in dir and each of its
// ancestors to /, nearest first.
function instructionFilesFrom(dir) {
  const found = [];
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    for (const f of INSTRUCTION_FILES) if (fs.existsSync(path.join(d, f))) found.push(path.join(d, f));
    if (path.dirname(d) === d) return found;
  }
}

// checkInstructionsLeak -> { ok } | { ok:false, stage, error }
// worktree: the path the launch will use; the walk starts at its parent.
function checkInstructionsLeak(worktree) {
  const found = instructionFilesFrom(path.dirname(worktree));
  if (!found.length) return { ok: true };
  return { ok: false, stage: 'instructions-leak', error: `${worktree} has ${found.join(', ')} in an ancestor directory, and Claude Code loads an instruction file from every ancestor of the working directory, so an isolated worker (--setting-sources project,local) would read ${found.length > 1 ? 'them' : 'it'}. Set worktreesDir in fleet.config.json to a directory with no CLAUDE.md, CLAUDE.local.md or .claude/CLAUDE.md in it or any ancestor, or set isolateWorkers to false` };
}

// Fleet's own commits (the scope commit and its re-cut) are made under the
// human identity configured in the target clone, never one fleet makes up.
// readIdentity -> { ok, name, email } | { ok:false, stage, error }
// git config exits 1 for an unset key; anything else is a failure to read.
function readIdentity(git, localPath) {
  const fix = `git -C ${localPath} config user.name "<your name>" and git -C ${localPath} config user.email "<your email>"`;
  const values = {};
  for (const key of ['user.name', 'user.email']) {
    const r = run(git, ['-C', localPath, 'config', key], { timeoutMs: 15000 });
    if (r.status !== 0 && r.status !== 1) return { ok: false, stage: 'identity-unreadable', error: `git -C ${localPath} config ${key} failed, so the identity fleet commits under cannot be read: ${r.error || r.stderr.trim() || `exit ${r.status}`}` };
    values[key] = r.status === 0 ? r.stdout.trim() : '';
  }
  const missing = Object.keys(values).filter(k => !values[k]);
  if (missing.length) return { ok: false, stage: 'identity-missing', error: `${localPath} has no ${missing.join(' and no ')} configured, and fleet commits the scope under the clone's own identity, never a made-up one, so no worker is launched. Set it with ${fix}` };
  return { ok: true, name: values['user.name'], email: values['user.email'] };
}

// The identity as author and committer: -c for the config, and the GIT_*
// variables, which git would otherwise let override it from the environment.
function commitAs(identity) {
  return {
    args: ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`],
    env: { ...process.env, GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email },
  };
}

function standardsRecord(manifest, sc) {
  if (!manifest) return 'off';
  return { checks: manifest.checks.map(c => c.name), rules: manifest.rules.length, applicable: applicableRules(manifest, sc.allowedPaths).length };
}

// When a VERIFIED stamp is needed. Worker contract §6 step 2 says it in the
// same words (standards-launch.test.sh compares them).
const STAMP_RULE = 'A VERIFIED stamp is needed only when the checks ran outside CI: when a workflow in .github/workflows runs them on pull requests, a green CI run at the head is the evidence and no stamp is needed.';

function standardsLines(target, title, sc, manifest) {
  const rel = target.standards.manifest;
  const checks = manifest.checks.map(c => `${c.name}: ${c.command}`).join('; ');
  // Every target: the worker runs every check in the worktree once, before its
  // first push, and pushes once. CI, where a workflow runs the checks, confirms
  // that run; it is never the worker's test runner (worker contract §6 step 2).
  const runOnce = `Before you claim ${title}, run every check in order in this worktree, once, before your first push, whatever its when; while you work, run only the tests your change touches.`;
  const lines = [(target.ci && target.ci.gate) === 'external'
    ? `Standards for ${target.repo} are in ${rel} in this worktree. ${runOnce} Then push once, and quote each command with its summary in the VERIFIED stamp: ${checks}`
    : `Standards for ${target.repo} are in ${rel} in this worktree. Checks: ${checks}. ${runOnce} Then push once, open the PR, and wait for every check at the head. ${STAMP_RULE} If none does, quote each command with its summary in the VERIFIED stamp. A CI red the worktree run did not show is classified under worker contract §5 before any push. A push is a change, never a way to run tests.`];
  const rules = applicableRules(manifest, sc.allowedPaths);
  lines.push(rules.length
    ? `Rules for your lane; read each doc before changing code under its paths: ${rules.map(r => `${r.doc} (${r.paths ? r.paths.join(', ') : 'all paths'})`).join('; ')}`
    : `No rule in ${rel} names paths in your lane; the checks still apply.`);
  if (manifest.plugins.length) lines.push(`This repo's standards expect ${manifest.plugins.map(p => `${p.name}@${p.marketplace}`).join(', ')}; if a skill or hook from it is absent in this session, say so in HANDOFF.md.`);
  return lines;
}

// A target with verify (config.js) admits one verifier run at a time, so the
// worker stops at a "[VERIFY]:" PR the queue picks up. These lines replace the
// contract's "[READY]:" title and VERIFIED stamp; "[READY]" is never said.
// The worker cannot read outside its worktree, so the in-repo contract wins
// when the worktree has one. Without one, the plugin's copy is inlined at the
// end of the prompt: a target repo needs no copy of its own, and an isolated
// worker (no prompts, --setting-sources project,local) is never asked to read
// a file under the plugin cache it has no permission for. preflight refuses a
// launch whose plugin copy cannot be read, so the path below is named only to
// a direct caller that skipped preflight.
// standards: the worktree's validated manifest ({ manifest }); launch() passes
// it whenever the target's standards is not "off", and refuses the launch when
// it cannot. Absent, the prompt carries no standards lines.
// openPr: the number of the package's open PR, set only by fleet claim
// --resume; the worker updates that PR instead of opening one. launch() never
// passes it.
function buildPrompt(cfg, { issue, id, sc, workerId, target, attempt, reason, handoffPresent, worktree, standards, openPr }) {
  const queued = Boolean(target.verify);
  const title = queued ? `[VERIFY]: ${id}` : `[READY]: ${id}`;
  const inRepo = Boolean(worktree) && fs.existsSync(path.join(worktree, '.claude', 'worker-contract.md'));
  const inline = inRepo ? null : readContract(cfg);
  const lines = [
    `You are worker ${workerId} executing work package ${id} (issue #${issue.number} in ${cfg.repo}) in repository ${target.repo}.`,
    inRepo
      ? 'Follow the worker contract at .claude/worker-contract.md in this worktree, in order. It governs everything below.'
      : inline.ok
        ? `Follow the worker contract at the end of this prompt, between "${CONTRACT_BEGIN}" and "${CONTRACT_END}", in order. It governs everything below. Do not look for a copy of it on disk.`
        : `Follow the worker contract at ${cfg.contractPath}, in order. It governs everything below.`,
    `Your lane is .agentic/cells/${sc.branch}/SCOPE.json in this worktree. Execution pattern: ${(sc.execution && sc.execution.pattern) || 'solo'}.`,
    ...(standards ? standardsLines(target, title, sc, standards.manifest) : []),
    `Read the package with: gh issue view ${issue.number} --repo ${cfg.repo}`,
    openPr
      ? `Branch ${sc.branch} is checked out and already pushed. PR #${openPr} is open: commit on the branch and push to update it; do not open another PR. Keep its title starting "${title}" and its body containing "Closes #${issue.number}".`
      : `Branch ${sc.branch} is checked out and already pushed. Commit on it. Open the PR against ${baseBranch(target)} with a title starting "${title}" and a body containing "Closes #${issue.number}".`,
    'Do not change any cell:* or worker:* label. Do not edit SCOPE.json. If you need a file outside allowedPaths, stop and write BLOCKER.md.',
  ];
  const env = envLine(target, sc);
  if (env) lines.push(env);
  if (queued) {
    lines.push(
      `${target.repo} is verified through a queue that admits one run at a time (${target.verify.kind}, suite ${target.verify.suite}). For this target the PR title above and the steps below replace the contract's completion title and its VERIFIED stamp.`,
      'Do not run the verifier, and do not claim any lock it uses. Do not post a VERIFIED stamp: the queue runs the verifier and stamps the PR.',
      `In the PR body, paste the selection this target's tooling lists for your change. How to list it: ${target.ci.verifiedBy}.`,
    );
  } else if (target.ci && target.ci.gate === 'external') {
    lines.push(`No GitHub Actions workflow verifies ${target.repo}. Verification for this target: ${target.ci.verifiedBy}. Your VERIFIED stamp must come from that run, not from a pipeline.`);
  }
  if (attempt > 1) lines.push(`This is attempt ${attempt}.${handoffPresent ? ' HANDOFF.md is present: read it first, you are resuming.' : ''}${reason ? ` The previous attempt ended with: ${reason}.` : ''}`);
  if (inline && inline.ok) lines.push('', CONTRACT_BEGIN, inline.text.replace(/\n+$/, ''), CONTRACT_END);
  return lines.join('\n');
}

const CONTRACT_BEGIN = '=== worker contract ===';
const CONTRACT_END = '=== end of worker contract ===';

// readContract(cfg) -> { ok, text } | { ok:false, error }: the plugin's copy
// of the worker contract (cfg.contractPath, config.js), read by fleet, which
// the worker itself may not be permitted to read.
function readContract(cfg) {
  try {
    const text = fs.readFileSync(cfg.contractPath, 'utf8');
    if (!text.trim()) return { ok: false, error: `${cfg.contractPath} is empty` };
    return { ok: true, text };
  } catch (e) {
    return { ok: false, error: `cannot read ${cfg.contractPath}: ${e.message}` };
  }
}

// A tmux worker (cfg.workerTerminal) takes its prompt as the first stream-json
// user message from the relay, never on argv. stream-json in needs stream-json
// out, and under -p that needs --verbose (N-D7 a, recorded by N0.2). The
// permission, budget, session and model flags are the same for both.
// terminal is passed, not read from cfg: fleet claim (claim.js) always starts
// a detached worker, whatever workerTerminal says.
// target: the validated target (config.js). Its permissions, the shipped rules
// merged with the target's, go to claude as --allowedTools and
// --disallowedTools, each rule its own argv element after the flag (F-D2).
// They add to the repo's settings; --setting-sources is not touched, so the
// repo's hooks still load.
// packageAllow: the package's own rules (state.packageAllow[<id>], set by
// `fleet unblock` allow for this package, F0.9), after the target's, for this
// package's launches only.
function buildArgs(cfg, { prompt, tier, sessionId, terminal = 'detached', target, packageAllow = [] }) {
  const args = terminal === 'tmux'
    ? ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
    : ['-p', prompt, '--output-format', 'json'];
  args.push('--permission-mode', cfg.permissionMode, '--permission-prompts', cfg.permissionPrompts,
    '--max-budget-usd', String(cfg.maxBudgetUsd), '--session-id', sessionId);
  const model = cfg.models[tier || 'default'];
  if (model) args.push('--model', model);
  if (cfg.isolateWorkers) args.push('--setting-sources', 'project,local');
  const perms = (target && target.permissions) || { allow: [], deny: [] };
  const allow = [...perms.allow, ...(packageAllow || []).filter(x => !perms.allow.includes(x))];
  if (allow.length) args.push('--allowedTools', ...allow);
  if (perms.deny.length) args.push('--disallowedTools', ...perms.deny);
  return args;
}

// configEnv(target, sc, inherited) -> { set: { NAME: value }, unset: [NAME], shipped: [NAME] }
// The worker variables config decides (F0.4): the target's env (config.js),
// then the package's execution.env over it (scope.js validates both). A shipped
// default (DEFAULT_WORKER_ENV) is added only when neither the inherited
// environment nor config names it; shipped lists the names added so. A ""
// value removes the variable.
function configEnv(target, sc, inherited = process.env) {
  const merged = { ...((target && target.env) || {}), ...((sc && sc.execution && sc.execution.env) || {}) };
  const own = k => Object.prototype.hasOwnProperty.call(merged, k);
  const shipped = [];
  for (const [k, v] of Object.entries(DEFAULT_WORKER_ENV)) if (!own(k) && inherited[k] === undefined) { merged[k] = v; shipped.push(k); }
  const set = {}, unset = [];
  for (const [k, v] of Object.entries(merged)) { if (v === '') unset.push(k); else set[k] = v; }
  return { set, unset, shipped };
}

// The prompt line naming each variable the target or package config sets, or
// null when it sets none. A shipped default alone adds no line.
function envLine(target, sc) {
  const { set, shipped } = configEnv(target, sc);
  const pairs = Object.entries(set).filter(([k]) => !shipped.includes(k)).map(([k, v]) => `${k}=${v}`);
  return pairs.length ? `Set in your environment: ${pairs.join(', ')}; run commands without prefixing them.` : null;
}

// The worker's environment: fleet's own, then the config variables for its
// target and package (configEnv), then the FLEET_* ids. cfg: the ntfy token
// variable notify.ntfy.tokenEnv names is fleet's, never the worker's, in every
// launch, and stays removed whatever config sets.
function workerEnv({ workerId, issue, id, sc, target }, cfg) {
  const env = { ...process.env };
  delete env.CLAUDECODE;        // a nested-session guard in Claude Code; the worker is its own session
  const { set, unset } = configEnv(target, sc);
  for (const k of unset) delete env[k];
  Object.assign(env, set);
  const tokenEnv = cfg && cfg.notify && cfg.notify.ntfy && cfg.notify.ntfy.tokenEnv;
  if (tokenEnv) delete env[tokenEnv];
  env.FLEET_WORKER_ID = workerId;
  env.FLEET_ISSUE = String(issue.number);
  env.FLEET_PACKAGE = id;
  return env;
}

// prepareWorktree -> { ok, worktree, headSha, created } | { ok:false, stage, error }
// identity: readIdentity's result for target.localPath, read again here when
// absent, since a commit is never made without one.
function prepareWorktree(cfg, tracker, { target, id, sc, identity }) {
  const git = cfg.bins.git;
  const worktree = scope.worktreePath(cfg.worktreesDir, target.repo, id);
  const g = (args, cwd) => run(git, ['-C', cwd || target.localPath, ...args], { timeoutMs: 120000 });

  if (!fs.existsSync(target.localPath)) return { ok: false, stage: 'clone', error: `no clone at ${target.localPath}` };

  const who = identity || readIdentity(git, target.localPath);
  if (!who.ok) return who;
  const as = commitAs(who);
  const commit = (args, cwd) => run(git, ['-C', cwd, ...as.args, 'commit', ...args], { timeoutMs: 120000, env: as.env });

  const f = g(['fetch', 'origin', '--prune']);
  if (f.status !== 0) return { ok: false, stage: 'fetch', error: f.error || f.stderr.trim() };

  const exists = tracker.remoteBranchExists(target.localPath, sc.branch);
  if (!exists.ok) return { ok: false, stage: 'ls-remote', error: exists.error };

  if (fs.existsSync(worktree)) {
    // Adopt only a worktree that is on this branch; anything else is a collision.
    const b = g(['rev-parse', '--abbrev-ref', 'HEAD'], worktree);
    if (b.status !== 0 || b.stdout.trim() !== sc.branch) return { ok: false, stage: 'worktree', error: `${worktree} exists and is not on ${sc.branch}` };
    // The issue is the source of truth for the lane. If the coordinator re-cut
    // it (a parked package whose lane was wrong), the committed copy follows,
    // as its own commit, so the hook enforces the lane that was decided.
    const rel = path.join('.agentic', 'cells', ...sc.branch.split('/'), 'SCOPE.json');
    const want = JSON.stringify(laneScope(target, sc), null, 2) + '\n';
    let have = null; try { have = fs.readFileSync(path.join(worktree, rel), 'utf8'); } catch { /* absent */ }
    const recut = have !== want;
    if (recut) {
      fs.mkdirSync(path.dirname(path.join(worktree, rel)), { recursive: true });
      fs.writeFileSync(path.join(worktree, rel), want);
    }
    // A lane on disk is not a claim. A launch that died before its commit (an
    // ignored .agentic/, say) left the file untracked, so commit it here: a
    // never-committed lane as "<ID>: scope", like a new worktree's, and a lane
    // that changed against HEAD as a re-cut. Only the lane is committed.
    const tracked = g(['ls-files', '--error-unmatch', '--', rel], worktree).status === 0;
    if (!tracked || g(['diff', '--quiet', 'HEAD', '--', rel], worktree).status !== 0) {
      const a = g(['add', '--', rel], worktree);
      if (a.status !== 0) return { ok: false, stage: 'commit', error: a.error || a.stderr.trim() };
      const c = commit(['-q', '-m', tracked ? `${id}: scope re-cut` : `${id}: scope`, '--', rel], worktree);
      if (c.status !== 0) return { ok: false, stage: tracked ? 'recut' : 'commit', error: c.error || c.stderr.trim() };
    }
    // Push when the branch does not track its own remote branch, or is ahead
    // of it. Plain push, never forced: a rejection is someone else's claim.
    const u = g(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], worktree);
    const ownUpstream = u.status === 0 && u.stdout.trim() === `origin/${sc.branch}`;
    const ahead = ownUpstream ? g(['rev-list', '--count', '@{u}..HEAD'], worktree) : null;
    if (ahead && ahead.status !== 0) return { ok: false, stage: 'worktree', error: ahead.error || ahead.stderr.trim() };
    if (!ownUpstream || Number(ahead.stdout.trim()) > 0) {
      const p = g(['push', '-u', 'origin', sc.branch], worktree);
      if (p.status !== 0) return { ok: false, stage: 'claim', error: `push of adopted ${sc.branch} was rejected; another worker may own it: ${p.error || p.stderr.trim()}`, worktree };
    }
    const h = g(['rev-parse', 'HEAD'], worktree);
    return { ok: true, worktree, headSha: h.stdout.trim(), created: false, adopted: true, recut, remoteExisted: exists.exists };
  }

  if (exists.exists) return { ok: false, stage: 'claim', error: `branch ${sc.branch} already exists on origin and no local worktree holds it; another worker may own it` };

  fs.mkdirSync(cfg.worktreesDir, { recursive: true });
  const w = g(['worktree', 'add', '-b', sc.branch, worktree, baseRef(target)]);
  if (w.status !== 0) return { ok: false, stage: 'worktree', error: w.error || w.stderr.trim() };

  const rel = path.join('.agentic', 'cells', ...sc.branch.split('/'), 'SCOPE.json');
  fs.mkdirSync(path.dirname(path.join(worktree, rel)), { recursive: true });
  fs.writeFileSync(path.join(worktree, rel), JSON.stringify(laneScope(target, sc), null, 2) + '\n');
  const a = g(['add', '--', rel], worktree);
  if (a.status !== 0) return { ok: false, stage: 'commit', error: a.error || a.stderr.trim() };
  const c = commit(['-q', '-m', `${id}: scope`], worktree);
  if (c.status !== 0) return { ok: false, stage: 'commit', error: c.error || c.stderr.trim() };

  // Plain push. No --force of any kind: a rejection means the branch appeared
  // between ls-remote and now, and that is someone else's claim.
  const p = g(['push', '-u', 'origin', sc.branch], worktree);
  if (p.status !== 0) return { ok: false, stage: 'push', error: p.error || p.stderr.trim(), worktree };

  crashPoint('after-push');
  const h = g(['rev-parse', 'HEAD'], worktree);
  return { ok: true, worktree, headSha: h.stdout.trim(), created: true, remoteExisted: false };
}

// checkoutWorktree(cfg, { target, id, sc }) -> { ok, worktree, headSha, reused } | { ok:false, stage, error, worktree? }
// fleet claim --resume (claim.js): a branch already on origin, checked out as
// the clone knows origin/<branch>, with no commit, no push and no fetch. A
// worktree already at the path is fast-forwarded; else the local branch is
// checked out and fast-forwarded; else origin/<branch>, tracking it. The
// caller has checked that a worktree there is clean and on the branch, and
// that neither it nor the local branch has a commit origin/<branch> lacks.
function checkoutWorktree(cfg, { target, id, sc }) {
  const g = (args, cwd) => run(cfg.bins.git, ['-C', cwd || target.localPath, ...args], { timeoutMs: 120000 });
  const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;
  const worktree = scope.worktreePath(cfg.worktreesDir, target.repo, id);
  const remote = `origin/${sc.branch}`;
  const reused = fs.existsSync(worktree);
  if (!reused) {
    fs.mkdirSync(cfg.worktreesDir, { recursive: true });
    const local = g(['rev-parse', '--verify', '--quiet', `refs/heads/${sc.branch}`]).status === 0;
    const w = local ? g(['worktree', 'add', worktree, sc.branch]) : g(['worktree', 'add', '--track', '-b', sc.branch, worktree, remote]);
    if (w.status !== 0) return { ok: false, stage: 'worktree', error: `git worktree add ${worktree} failed: ${why(w)}` };
  }
  const m = g(['merge', '--ff-only', '-q', remote], worktree);
  if (m.status !== 0) return { ok: false, stage: 'worktree', error: `${worktree}: git merge --ff-only ${remote} failed: ${why(m)}`, worktree };
  const h = g(['rev-parse', 'HEAD'], worktree);
  if (h.status !== 0) return { ok: false, stage: 'worktree', error: `${worktree}: git rev-parse HEAD failed: ${why(h)}`, worktree };
  return { ok: true, worktree, headSha: h.stdout.trim(), reused };
}

// The relay a tmux window runs (bin/fleet-worker-tty.js, N-D3), as argv.
const RELAY = path.join(__dirname, '..', 'bin', 'fleet-worker-tty.js');

// The tmux session for a config: the default stateDir basename is .fleet for
// every config, so the session is named for a hash of the whole path (N-D5).
function tmuxSession(stateDir) {
  return `fleet-${crypto.createHash('sha256').update(stateDir).digest('hex').slice(0, 10)}`;
}

// The fleet color (G0.3) outside the UI (G0.5). FLEET_HEX is each palette
// name's value on a dark background, the UI's dark value (ui/src/palette.js),
// which is an ES module this file cannot require;
// tests/fleet-color-outside.test.sh pins the two equal, name for name.
const FLEET_HEX = Object.freeze({
  red: '#e83743', orange: '#f09646', gold: '#f8e38b', green: '#a3ebb3', teal: '#84f7f6',
  blue: '#71a8ec', purple: '#953cf3', pink: '#db4583', brown: '#bc9876', slate: '#96a4ba',
});

// fleetColor(cfg) -> the fleet's palette name: cfg.color, or the default of
// its repo and epic, the one GET /api/fleets shows.
function fleetColor(cfg) { return cfg.color || defaultColor(cfg.repo, cfg.epic); }

// fleetHex(cfg) -> "#rrggbb" of the fleet color, or undefined for a name
// outside the palette (loadConfig refuses one).
function fleetHex(cfg) {
  const name = fleetColor(cfg);
  return Object.prototype.hasOwnProperty.call(FLEET_HEX, name) ? FLEET_HEX[name] : undefined;
}

// spawnInTmux -> { pid, target, socket, styleError? }; throws when the files cannot be
// written or tmux fails. The prompt and the worker's environment go to the
// relay in 0600 files beside the log, never on argv, in -e or in a shell
// string. The relay deletes the env file once read.
function spawnInTmux(cfg, req, record, args, prompt) {
  const base = path.join(path.dirname(record.logPath), `${req.issue.number}-${record.attempt}`);
  const promptFile = `${base}.prompt`;
  const envFile = `${base}.env.json`;
  const write = (file, text) => {
    fs.rmSync(file, { force: true });   // a stale file of a wider mode is not reused
    fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  };
  write(promptFile, prompt);
  write(envFile, JSON.stringify(workerEnv(req, cfg)));
  const argv = [process.execPath, RELAY, '--log', record.logPath, '--exit', record.exitPath,
    '--prompt-file', promptFile, '--env-file', envFile, '--cwd', record.worktree, '--', cfg.bins.claude, ...args];
  return spawnTmux({ tmux: cfg.bins.tmux, socket: process.env.FLEET_TMUX_SOCKET || 'fleet', session: tmuxSession(cfg.stateDir), window: req.id, argv, color: fleetHex(cfg) });
}

// launch(cfg, tracker, store, req, persist) -> { ok, session } | { ok:false, stage, error }
// req: { issue, id, sc, workerId, attempt, tier, reason, dryRun, packageAllow? }
// persist(record) is called with status 'launching' before the spawn and
// 'running' after it, so the state file always leads the process.
function launch(cfg, tracker, store, req, persist) {
  const mode = (req.sc.execution && req.sc.execution.mode) || cfg.workers[req.workerId].mode;
  if (mode === 'cloud') return { ok: false, stage: 'mode', error: 'cloud launch is not implemented (Phase B); set workers.<id>.mode to local or execution.mode to local' };
  if (mode !== 'local') return { ok: false, stage: 'mode', error: `worker ${req.workerId} is ${mode}; the cycle only labels it` };

  const target = targetFor(cfg, req.issue);
  if (!target) return { ok: false, stage: 'target', error: `package names a repo that is not in targets: ${declaredRepo(req.issue.body, cfg.repo)}` };

  const pre = preflight(cfg, target, req.issue, req.sc, { tracker, id: req.id });
  if (!pre.ok) return pre;
  const { identity, ciRecord } = pre;
  const standardsOff = target.standards === 'off';
  const branchStandards = pre.standards;
  const standards = standardsRecord(branchStandards, req.sc);

  if (req.dryRun) {
    return { ok: true, dryRun: true, session: { issue: req.issue.number, id: req.id, branch: req.sc.branch, worktree: scope.worktreePath(cfg.worktreesDir, target.repo, req.id), target: target.repo, tier: req.tier || 'default', mode, ci: ciRecord, standards } };
  }

  const prep = prepareWorktree(cfg, tracker, { target, id: req.id, sc: req.sc, identity });
  if (!prep.ok) return prep;

  // The worktree now exists and its branch is pushed; a refusal here leaves
  // them for the next cycle to adopt, and starts no worker.
  let worktreeStandards = null;
  if (!standardsOff) {
    const s = readWorktreeStandards(cfg, target, prep.worktree, branchStandards);
    if (!s.ok) return s;
    worktreeStandards = { manifest: s.manifest };
  }

  const attempt = req.attempt || 1;
  const sessionId = crypto.randomUUID();
  const handoffPresent = fs.existsSync(path.join(prep.worktree, 'HANDOFF.md'))
    || fs.existsSync(path.join(prep.worktree, '.agentic', 'cells', ...req.sc.branch.split('/'), 'HANDOFF.md'));
  const prompt = buildPrompt(cfg, { issue: req.issue, id: req.id, sc: req.sc, workerId: req.workerId, target, attempt, reason: req.reason, handoffPresent, worktree: prep.worktree, standards: worktreeStandards });
  const args = buildArgs(cfg, { prompt, tier: req.tier, sessionId, terminal: cfg.workerTerminal, target, packageAllow: req.packageAllow });

  // A relaunch at the same attempt appends to that attempt's log and would be
  // judged by its exit file: record where this run's log starts, and take the
  // earlier run's exit file away.
  const logPath = store.logPath(req.issue.number, attempt);
  const exitPath = store.exitPath(req.issue.number, attempt);
  const logStart = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
  fs.rmSync(exitPath, { force: true });

  const record = {
    issue: req.issue.number, id: req.id, worker: req.workerId, mode, target: target.repo,
    branch: req.sc.branch, worktree: prep.worktree, attempt, tier: req.tier || 'default',
    sessionId, pid: null, procStart: null, ci: ciRecord, standards,
    logPath, exitPath, logStart,
    startedAt: new Date().toISOString(), launchHeadSha: prep.headSha,
    issueHash: crypto.createHash('sha256').update(`${req.issue.title}\n${req.issue.body || ''}`).digest('hex'),
    status: 'launching', outcome: null, termSentAt: null,
  };
  persist(record);
  crashPoint('after-persist');

  let pid;
  if (cfg.workerTerminal === 'tmux') {
    let t;
    try { t = spawnInTmux(cfg, { ...req, target }, record, args, prompt); }
    catch (e) {
      // The record stays 'launching' with no pid, as after a crash between the
      // persist and the spawn, and the next cycle reaps it as one.
      try { fs.appendFileSync(record.logPath, `fleet: ${e.message}\n`, { mode: 0o600 }); } catch { /* the alarm still carries it */ }
      return { ok: false, stage: 'tmux', error: e.message };
    }
    pid = t.pid;
    record.terminal = { kind: 'tmux', socket: t.socket, target: t.target };
    if (t.styleError) {
      // The worker runs; only the window's color is missing (G0.5).
      process.stderr.write(`fleet: ${t.styleError}\n`);
      try { fs.appendFileSync(record.logPath, `fleet: ${t.styleError}\n`, { mode: 0o600 }); } catch { /* stderr still carries it */ }
    }
  } else {
    pid = spawnDetached(cfg.bins.claude, args, { cwd: prep.worktree, env: workerEnv({ ...req, target }, cfg), logPath: record.logPath, exitPath: record.exitPath }).pid;
    record.terminal = { kind: 'detached' };
  }
  record.pid = pid;
  record.procStart = processStart(pid);
  record.status = 'running';
  persist(record);
  record.adopted = Boolean(prep.adopted);
  record.recut = Boolean(prep.recut);
  return { ok: true, session: record, args, adopted: Boolean(prep.adopted), recut: Boolean(prep.recut) };
}

// preflight(cfg, target, issue, sc, deps) -> { ok, standards, ciRecord, identity } | { ok:false, stage, error }
// deps: { tracker, id }. Every check launch() runs before anything exists:
// the lane's base, trust, the commit identity, the CI gate, the integration
// branch, the standards manifest on the base ref, isolation and the
// instructions leak. Reads only; writes nothing. standards is the validated
// manifest on the base ref, or null when targets[].standards is "off".
// fleet claim (claim.js) runs the same checks, so a refusal reads the same.
function preflight(cfg, target, issue, sc, deps) {
  const { tracker, id } = deps;

  // The lane is measured from the integration branch the worker is cut from.
  // An issue block naming another would have the hooks measure from the wrong
  // base; refused before anything exists.
  if (target.integrationBranch && sc.baseBranch !== undefined && sc.baseBranch !== target.integrationBranch) {
    return { ok: false, stage: 'scope-base-mismatch', error: `${id}: the SCOPE.json block names baseBranch ${sc.baseBranch}, but ${target.repo} cuts its workers from integrationBranch ${target.integrationBranch}, so no worker is launched; set baseBranch to ${target.integrationBranch} in the issue block, or remove it` };
  }

  const t = trust.isTrusted(cfg.bins.git, target.localPath);
  if (!t.trusted) return { ok: false, stage: 'trust', error: `${target.localPath} is not a trusted workspace, so the worker's permissions.allow rules would be ignored under -p and it could not commit, push or open a PR; ${trust.howToTrust(t)}${t.error ? ` (${t.error})` : ''}` };

  const identity = readIdentity(cfg.bins.git, target.localPath);
  if (!identity.ok) return identity;

  // The prompt inlines the plugin's worker contract (buildPrompt); a launch
  // without it would tell the worker to follow a contract it cannot see.
  const contract = readContract(cfg);
  if (!contract.ok) return { ok: false, stage: 'contract-unreadable', error: `the worker contract is not readable, so no worker is launched: ${contract.error}` };

  // Unattended edits are only as safe as the CI that catches them. Blast
  // radius is not measured here; see references/scope-contract.md.
  // A target declared ci.gate "external" is verified elsewhere; its verifiedBy
  // goes to the worker and onto the session record instead of this check.
  const ciGate = (target.ci && target.ci.gate) || 'github-actions';
  if (ciGate === 'github-actions') {
    const ci = tracker.ciStatus(target.repo, target.defaultBranch);
    if (!ci.ok) return { ok: false, stage: 'ci-check-failed', error: `cannot read CI state for ${target.repo}, so no worker is launched: ${ci.error}` };
    if (ci.enabledWorkflows === 0) return { ok: false, stage: 'ci-disabled', error: `${target.repo} has no enabled CI workflow; enable one before unattended workers run there` };
    const ageDays = ci.lastRunAt ? (Date.now() - Date.parse(ci.lastRunAt)) / 86400000 : Infinity;
    if (!(ageDays <= cfg.ciMaxAgeDays)) return { ok: false, stage: 'ci-stale', error: `${target.repo}: ${ci.lastRunAt ? `the last workflow run on ${target.defaultBranch} was ${ci.lastRunAt}` : `no workflow run on ${target.defaultBranch}`}, outside the ${cfg.ciMaxAgeDays}-day window (ciMaxAgeDays)` };
  }
  const ciRecord = ciGate === 'external' ? { gate: 'external', verifiedBy: target.ci.verifiedBy } : { gate: 'github-actions' };

  // A target whose integration branch is not on origin has no base ref to
  // read from or cut from; refused before any worktree, branch or worker.
  const ib = checkIntegrationBranch(cfg, target);
  if (!ib.ok) return ib;

  // A target without a valid standards manifest is refused like one without
  // CI: before any worktree, branch or worker exists.
  const standardsOff = target.standards === 'off';
  let branchStandards = null;
  if (!standardsOff) {
    const s = readBranchStandards(cfg, target);
    if (!s.ok) return s;
    branchStandards = s.manifest;
  }

  if (cfg.isolateWorkers) {
    const iso = checkIsolation(cfg, target, branchStandards);
    if (!iso.ok) return iso;
    const leak = checkInstructionsLeak(scope.worktreePath(cfg.worktreesDir, target.repo, id));
    if (!leak.ok) return leak;
  }

  return { ok: true, standards: branchStandards, ciRecord, identity };
}

// A worktree this machine already holds on the package branch: a launch that
// crashed between its push and its record left one behind, and it is ours to adopt.
function localWorktreeOnBranch(cfg, target, id, branch) {
  const wt = scope.worktreePath(cfg.worktreesDir, target.repo, id);
  if (!fs.existsSync(wt)) return null;
  const r = run(cfg.bins.git, ['-C', wt, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 15000 });
  return r.status === 0 && r.stdout.trim() === branch ? wt : null;
}

module.exports = { localWorktreeOnBranch, launch, preflight, baseRef, baseBranch, laneScope, baseRefExists, createIntegrationCommand, prepareWorktree, checkoutWorktree, readIdentity, buildPrompt, buildArgs, workerEnv, configEnv, tmuxSession, fleetColor, fleetHex, FLEET_HEX, declaredRepo, targetFor, tierUp, TIERS, pathsOverlap, applicableRules, instructionFilesFrom, HOOKS_PLUGIN };
