'use strict';

/*
 * fleet.config.json: loaded once per command, validated, defaults filled.
 *
 * Nothing here is tracker state. The file names the program (host repo and
 * epic), the target repos and their local clones, the worker ids and how each
 * one runs, and the knobs the cycle needs. Binaries are resolved from GH_BIN,
 * GIT_BIN and CLAUDE_BIN so the fixture tests can stub them, the same seam the
 * plugin scripts use.
 */

const fs = require('fs');
const path = require('path');
const forgeConfig = require('./forge/config');
const { run } = require('./exec');
const scopeMod = require('./scope');
const palette = require('./palette');

const MODES = new Set(['local', 'cloud', 'external']);
const PERMISSION_MODES = new Set(['acceptEdits', 'auto', 'dontAsk', 'default', 'plan', 'bypassPermissions']);
const APPROVAL_MODES = new Set(['off', 'branch-protection', 'ruleset']);
const CI_GATES = new Set(['github-actions', 'external']);
const WORKER_TERMINALS = new Set(['detached', 'tmux']);
const WORKER_ID = /^[A-Za-z0-9_-]+$/;
const VERIFY_KINDS = new Set(['lab-runner', 'manual']);
const SUITE_ID = /^[A-Za-z0-9_-]+$/;

const DEFAULTS = {
  wipCap: 4,
  permissionMode: 'acceptEdits',
  permissionPrompts: 'none',
  maxBudgetUsd: 25,
  sessionTimeoutMinutes: 120,
  killGraceSeconds: 60,
  maxEscalations: 2,
  noMovementLimit: 3,
  maxCycleMinutes: 30,
  externalStartTimeoutMinutes: 240,
  ciMaxAgeDays: 14,
  approvalEnforcement: 'off',
  // isolateWorkers: workers run under --setting-sources project,local, so the
  // operator's user settings, user-enabled plugins and user instruction file do
  // not reach a target repo. The spike on #128 found a plugin enabled only in
  // user settings does not load then, so its hooks do not run; a plugin enabled
  // in the repo's .claude/settings.json, or hooks wired there by path, do. Launch
  // refuses a target that provides neither (hooks-missing, plugin-missing).
  isolateWorkers: true,
  // readyForReview: each cycle labels the open PRs a person is the next step on
  // `ready-for-review`, and takes it off the others (ready.js). Off by default,
  // so an existing config writes no new labels.
  readyForReview: false,
  // workerTerminal: where a cycle-launched local worker runs. "detached": a
  // background `claude -p` (exec.spawnDetached). "tmux": a window named for the
  // package in fleet's own tmux server, through bin/fleet-worker-tty.js, so a
  // person can attach, read and reply (N-D3, N-D5).
  workerTerminal: 'detached',
  // The decision policy (F0.6, decision classes): which blocked items of
  // `fleet unblock list` the policy would apply (src/unblock.js policyVerdict).
  // "manual" applies none. The allow list names decision classes
  // (DECISION_CLASSES); the cap is the policy decisions per package.
  decisionPolicy: 'manual',
  decisionPolicyAllow: Object.freeze(['resume', 'redispatch', 'ci-rerun', 'lane-test', 'baseline']),
  decisionPolicyMaxPerPackage: 3,
  models: { cheapest: 'haiku', default: null, strongest: 'opus' },
};

// The decision classes: the `**Class:**` field of a BLOCKER.md, and the class
// unblock.js gives the latch, the alarms and held packages.
const DECISION_CLASSES = Object.freeze(['resume', 'redispatch', 'ci-rerun', 'lane-test', 'baseline', 'allow-rule', 'scope', 'forbidden-path', 'target-repo', 'budget', 'epic']);
const DECISION_POLICIES = Object.freeze(['manual', 'recommended']);

// validateDecisionPolicy(obj): the three keys where obj sets them, the same
// rules in the fleet file and the user layer.
function validateDecisionPolicy(o) {
  if (o.decisionPolicy !== undefined && !DECISION_POLICIES.includes(o.decisionPolicy)) fail(`decisionPolicy [${o.decisionPolicy}] must be one of ${DECISION_POLICIES.join(', ')}`);
  if (o.decisionPolicyAllow !== undefined) {
    if (!Array.isArray(o.decisionPolicyAllow)) fail(`decisionPolicyAllow must be an array of decision classes (${DECISION_CLASSES.join(', ')})`);
    o.decisionPolicyAllow.forEach((k, i) => { if (!DECISION_CLASSES.includes(k)) fail(`decisionPolicyAllow[${i}] [${k}] is not a decision class (${DECISION_CLASSES.join(', ')})`); });
  }
  const max = o.decisionPolicyMaxPerPackage;
  if (max !== undefined && (!Number.isInteger(max) || max <= 0)) fail(`decisionPolicyMaxPerPackage [${max}] must be a positive integer`);
}

// Worker permissions (decisions F-D2, F-D3, F-D4 on #492): the rules every
// worker gets, as Claude Code permission rules. launch.js passes them to
// `claude -p` as --allowedTools and --disallowedTools, which add to the target
// repo's own settings and drop no settings source. A target adds its own with
// targets[].permissions; permissions.defaults: false drops the shipped allow
// list, never the shipped deny list. A deny from any source wins.
const DEFAULT_WORKER_ALLOW = Object.freeze([
  ...['status', 'diff', 'log', 'show', 'add', 'commit', 'fetch', 'rm', 'mv', 'rev-parse', 'merge', 'push'].map(c => `Bash(git ${c}:*)`),
  ...['view', 'list', 'checks', 'create', 'edit', 'comment'].map(c => `Bash(gh pr ${c}:*)`),
  ...['view', 'list', 'download'].map(c => `Bash(gh run ${c}:*)`),
  'Bash(gh issue view:*)',
]);
const DEFAULT_WORKER_DENY = Object.freeze([
  'Bash(git push --force*)',
  'Bash(git push -f*)',
  'Bash(git push * --force*)',
  'Bash(git push * -f*)',
  'Bash(git push * +*)',
  'Bash(gh pr merge:*)',
]);
const PERMISSION_KEYS = new Set(['allow', 'deny', 'defaults']);

// Worker variables (F0.4): what launch.js sets in a worker's environment when
// neither the inherited environment nor config (targets[].env, a package's
// execution.env) sets the name. A lint that runs out of heap is the commonest
// stop that config can prevent. A config value of "" removes the variable.
const DEFAULT_WORKER_ENV = Object.freeze({ NODE_OPTIONS: '--max-old-space-size=6144' });

// The keys fleet reads. Any other key fails validation, so a misspelled key is
// refused rather than ignored. The set is every cfg.*, target and worker key
// read in src/ and bin/, among them the keys validate() derives (skillRoot,
// scriptsDir, contractPath, forges, workerIds, ownedIds), which a config may
// carry and validate() overwrites. tests/worker-permissions.test.sh pins it.
const KNOWN_KEYS = Object.freeze({
  top: new Set([
    'repo', 'epic', 'programLabel', 'protectedBranches', 'targets', 'workers', 'coordinators', 'reviewers', 'notify',
    'wipCap', 'permissionMode', 'permissionPrompts', 'maxBudgetUsd', 'sessionTimeoutMinutes', 'killGraceSeconds',
    'maxEscalations', 'noMovementLimit', 'maxCycleMinutes', 'externalStartTimeoutMinutes', 'ciMaxAgeDays',
    'approvalEnforcement', 'isolateWorkers', 'readyForReview', 'workerTerminal', 'models', 'daemonIntervalMinutes',
    'worktreesDir', 'stateDir', 'pluginRoot', 'bins', 'forge', 'forges',
    'skillRoot', 'scriptsDir', 'contractPath', 'workerIds', 'ownedIds',
  ]),
  target: new Set(['repo', 'localPath', 'defaultBranch', 'ci', 'verify', 'standards', 'integrationBranch', 'autoMerge', 'forge', 'permissions', 'env']),
  worker: new Set(['mode']),
});
// A key that moved: the message names where it went.
const MOVED_TARGET_KEYS = { workerAllow: 'permissions.allow' };

function rejectUnknown(obj, known, at) {
  for (const k of Object.keys(obj)) if (!known.has(k)) fail(`${at(k)} is not a fleet config key`);
}

function ruleList(v, at) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every(r => typeof r === 'string' && r.trim())) fail(`${at} must be an array of non-empty strings (Claude Code permission rules, such as "Bash(gh pr view:*)")`);
  return v;
}
// layeredRules([[layer, rules], ...]) -> [{ rule, layer }]: the lists in order,
// each rule once, with the layer of its first appearance.
function layeredRules(lists) {
  const out = [], seen = new Set();
  for (const [layer, rules] of lists) for (const rule of rules) if (!seen.has(rule)) { seen.add(rule); out.push({ rule, layer }); }
  return out;
}
// validatePermissions(p, i, userPerms, userLayer) -> { allow, deny, sources }:
// the shipped lists, then the user layer's, then the target's, order kept,
// duplicates dropped. A deny from any layer wins at launch; it removes nothing
// from allow. defaults: false drops the shipped allow list only.
function validatePermissions(p, i, userPerms = {}, userLayer = null) {
  const at = `targets[${i}].permissions`;
  if (p === undefined) p = {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail(`${at} must be an object {allow, deny, defaults}`);
  for (const k of Object.keys(p)) if (!PERMISSION_KEYS.has(k)) fail(`${at}.${k} is not a permissions key (${[...PERMISSION_KEYS].join(', ')})`);
  const defaults = p.defaults === undefined ? true : p.defaults;
  if (typeof defaults !== 'boolean') fail(`${at}.defaults [${p.defaults}] must be true or false`);
  const allow = layeredRules([['shipped', defaults ? DEFAULT_WORKER_ALLOW : []], [userLayer, userPerms.allow || []], ['target', ruleList(p.allow, `${at}.allow`)]]);
  const deny = layeredRules([['shipped', DEFAULT_WORKER_DENY], [userLayer, userPerms.deny || []], ['target', ruleList(p.deny, `${at}.deny`)]]);
  return { allow: allow.map(r => r.rule), deny: deny.map(r => r.rule), sources: { allow, deny } };
}

function fail(msg) {
  const e = new Error(`fleet config: ${msg}`);
  e.code = 'ECONFIG';
  throw e;
}

// The two plugins ship side by side, in two layouts:
//   repo:      <root>/plugins/fleet/src  ->  <root>/plugins/agentic-work-packages
//   installed: <cache>/<marketplace>/fleet/<ver>/src -> <cache>/<marketplace>/agentic-work-packages/<highest ver>
// A directory counts only when it holds .claude-plugin/plugin.json.
function isPlugin(dir) { return fs.existsSync(path.join(dir, '.claude-plugin', 'plugin.json')); }
function highestVersionDir(parent) {
  let dirs = [];
  try { dirs = fs.readdirSync(parent).filter(d => /^\d+\.\d+\.\d+/.test(d) && isPlugin(path.join(parent, d))); } catch { return null; }
  dirs.sort((a, b) => { const pa = a.split(/[.-]/).map(Number), pb = b.split(/[.-]/).map(Number); for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pb[i] || 0) - (pa[i] || 0); return 0; });
  return dirs.length ? path.join(parent, dirs[0]) : null;
}
function defaultPluginRoot(fromDir = __dirname) {
  const sibling = path.resolve(fromDir, '..', '..', 'agentic-work-packages');
  if (isPlugin(sibling)) return sibling;
  const installed = path.resolve(fromDir, '..', '..', '..', 'agentic-work-packages');
  return highestVersionDir(installed);
}

// The user layer (F0.5, decision F-D6 on #492): one file of the operator's,
// read by every fleet, between the shipped defaults and the fleet file. Layers,
// lowest first: shipped defaults, user, fleet, target, repo files, package.
// FLEET_USER_CONFIG names it, else ~/.config/fleet/defaults.json. An absent
// file is no layer; a file that cannot be read or is not JSON fails, naming it.
// It may hold only the settings an operator keeps the same in every fleet,
// each validated as in the fleet file.
const USER_KEYS = new Set(['notify', 'workerTerminal', 'models', 'permissions', 'env', 'decisionPolicy', 'decisionPolicyAllow', 'decisionPolicyMaxPerPackage']);
const DECISION_POLICY_KEYS = ['decisionPolicy', 'decisionPolicyAllow', 'decisionPolicyMaxPerPackage'];
// Top-level keys of the fleet file that are not user-layer keys and are not in
// the pinned KNOWN_KEYS.top: color (G0.3), one fleet's own.
const FLEET_ONLY_KEYS = ['color'];
const USER_PERMISSION_KEYS = new Set(['allow', 'deny']);

function userConfigFile(env = process.env) {
  return env.FLEET_USER_CONFIG ? path.resolve(env.FLEET_USER_CONFIG) : path.join(require('os').homedir(), '.config', 'fleet', 'defaults.json');
}

// loadUserLayer(file) -> { file, raw } | null (no file there).
function loadUserLayer(file = userConfigFile()) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    fail(`user config ${file} cannot be read: ${e.message}`);
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { fail(`user config ${file} is not valid JSON: ${e.message}`); }
  const inFile = fn => {
    try { return fn(); }
    catch (e) { if (e.code !== 'ECONFIG') throw e; fail(`user config ${file}: ${e.message.replace(/^fleet config: /, '')}`); }
  };
  inFile(() => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object');
    for (const k of Object.keys(raw)) if (!USER_KEYS.has(k)) fail(`${k} is not a user-layer key (${[...USER_KEYS].join(', ')}); set it in the fleet config`);
    if (raw.workerTerminal !== undefined && !WORKER_TERMINALS.has(raw.workerTerminal)) fail(`workerTerminal [${raw.workerTerminal}] must be one of ${[...WORKER_TERMINALS].join(', ')}`);
    if (raw.models !== undefined) {
      if (!raw.models || typeof raw.models !== 'object' || Array.isArray(raw.models)) fail('models must be an object {cheapest, default, strongest}');
      for (const [k, v] of Object.entries(raw.models)) if (v !== null && typeof v !== 'string') fail(`models.${k} [${v}] must be a model name or null`);
    }
    if (raw.permissions !== undefined) {
      const p = raw.permissions;
      if (!p || typeof p !== 'object' || Array.isArray(p)) fail('permissions must be an object {allow, deny}');
      for (const k of Object.keys(p)) if (!USER_PERMISSION_KEYS.has(k)) fail(`permissions.${k} is not a user-layer permissions key (allow, deny)`);
      ruleList(p.allow, 'permissions.allow');
      ruleList(p.deny, 'permissions.deny');
    }
    const envProblems = scopeMod.envProblems(raw.env, 'env');
    if (envProblems.length) fail(envProblems[0]);
    validateNotify(raw.notify);
    validateDecisionPolicy(raw);
  });
  return { file, raw };
}

function loadConfig(file) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) fail(`no such file: ${abs}`);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(abs, 'utf8')); }
  catch (e) { fail(`${abs} is not valid JSON: ${e.message}`); }
  return validate(raw, path.dirname(abs), { user: loadUserLayer(), file: abs });
}

// verify: a target whose verifier admits one run at a time. A worker there does
// not run the verifier; it stops at a "[VERIFY]:" PR the queue picks up. The
// verifier is reached on loopback only, and the suite id goes into a request,
// so both are checked here rather than trusted. ci.gate must be external: a
// target verified by GitHub Actions has no queue to hand the PR to.
// kind "manual": the verifier is a person or a script outside fleet. fleet
// makes no request, so a url is refused rather than ignored. suite is optional;
// the worker prompt (launch.js) names it, and prints "undefined" without it.
function isLoopback(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}
function validateVerify(v, ci, i) {
  const at = `targets[${i}].verify`;
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(`${at} must be an object {kind, url, suite}`);
  if (!VERIFY_KINDS.has(v.kind)) fail(`${at}.kind [${v.kind}] must be one of ${[...VERIFY_KINDS].join(', ')}`);
  if (v.kind === 'manual') {
    if (ci.gate !== 'external') fail(`${at} requires targets[${i}].ci.gate external: a target with a verify queue is not verified by GitHub Actions`);
    if (v.url !== undefined) fail(`${at}.url is not used by kind manual: fleet makes no request to a manual verifier; remove it`);
    if (v.suite !== undefined && (typeof v.suite !== 'string' || !SUITE_ID.test(v.suite))) fail(`${at}.suite [${v.suite}] must match ${SUITE_ID}`);
    return v.suite === undefined ? { kind: 'manual' } : { kind: 'manual', suite: v.suite };
  }
  let u;
  try { u = new URL(String(v.url)); } catch { fail(`${at}.url [${v.url}] is not a URL`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail(`${at}.url must be http or https`);
  if (!isLoopback(u.hostname)) fail(`${at}.url host [${u.hostname}] must be loopback (127.0.0.0/8, localhost or ::1)`);
  if (typeof v.suite !== 'string' || !SUITE_ID.test(v.suite)) fail(`${at}.suite [${v.suite}] must match ${SUITE_ID}`);
  if (ci.gate !== 'external') fail(`${at} requires targets[${i}].ci.gate external: a target with a verify queue is not verified by GitHub Actions`);
  return { kind: v.kind, url: v.url, suite: v.suite };
}

// standards: where the target publishes its standards manifest. Launch reads it
// from the default branch and refuses a target without a valid one (launch.js).
// The string "off" launches without one, and the dry run and report say so.
const DEFAULT_STANDARDS_MANIFEST = '.claude/standards.json';
function validateStandardsField(s, i) {
  const at = `targets[${i}].standards`;
  if (s === undefined) return { manifest: DEFAULT_STANDARDS_MANIFEST };
  if (s === 'off') return 'off';
  if (!s || typeof s !== 'object' || Array.isArray(s)) fail(`${at} must be {"manifest": "<relative path>"} or "off"`);
  const m = s.manifest;
  if (typeof m !== 'string' || !m) fail(`${at}.manifest must be a non-empty relative path`);
  if (path.isAbsolute(m) || m.startsWith('/')) fail(`${at}.manifest [${m}] must be relative to the target repo root`);
  if (m.split(/[\\/]/).includes('..')) fail(`${at}.manifest [${m}] must not contain a ".." segment`);
  return { manifest: m };
}

// integrationBranch: the branch a target's workers are cut from and open PRs
// against (launch.js baseRef). It must not be a branch people merge to by hand:
// the built-in names, the target's defaultBranch, and protectedBranches are
// refused. autoMerge (default false) means nothing without one.
const BUILTIN_PROTECTED = ['main', 'master', 'develop', 'development'];
const BRANCH_NAME = /^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/;
function validBranchName(b) {
  return typeof b === 'string' && BRANCH_NAME.test(b) && !b.includes('..') && !b.includes('//') && !b.endsWith('/') && !b.endsWith('.lock');
}
function isProtected(cfg, target, branch) {
  return BUILTIN_PROTECTED.includes(branch) || branch === target.defaultBranch || (cfg.protectedBranches || []).includes(branch);
}
function validateIntegration(c, t, target, i) {
  if (t.integrationBranch !== undefined) {
    const b = t.integrationBranch;
    if (!validBranchName(b)) fail(`targets[${i}].integrationBranch [${b}] must be a branch name (letters, digits, ., _, - and /, not starting with - or /)`);
    if (isProtected(c, target, b)) fail(`targets[${i}].integrationBranch [${b}] is a protected branch (${[...BUILTIN_PROTECTED, target.defaultBranch, ...c.protectedBranches].filter((x, j, a) => a.indexOf(x) === j).join(', ')}); name a branch workers may merge to`);
    target.integrationBranch = b;
  }
  if (t.autoMerge !== undefined && typeof t.autoMerge !== 'boolean') fail(`targets[${i}].autoMerge [${t.autoMerge}] must be true or false`);
  if (t.autoMerge === true && t.integrationBranch === undefined) fail(`targets[${i}].autoMerge requires targets[${i}].integrationBranch: auto-merge applies only to an integration branch`);
  target.autoMerge = t.autoMerge === true;
}

// reviewers: the commands the review stage (review.js) runs, in this order, on
// a PR that its repo's review policy holds at cell:awaiting-reviewer. A
// reviewer is any command; fleet names no vendor and parses no flag of it.
// In argv, {prompt}, {worktree} and {out} are replaced by the prompt file, the
// reviewer's worktree and the verdict file.
const REVIEWER_NAME = /^[A-Za-z0-9_.-]+$/;
const DEFAULT_REVIEW_TIMEOUT_MINUTES = 20;
function validateReviewers(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) fail('reviewers must be an array of {name, argv, timeoutMinutes}');
  const names = new Set();
  return list.map((r, i) => {
    const at = `reviewers[${i}]`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail(`${at} must be an object {name, argv, timeoutMinutes}`);
    if (typeof r.name !== 'string' || !REVIEWER_NAME.test(r.name)) fail(`${at}.name [${r.name}] must match ${REVIEWER_NAME}`);
    if (names.has(r.name)) fail(`${at}.name [${r.name}] is used by an earlier reviewer; each reviewer stamps under its own name`);
    names.add(r.name);
    if (!Array.isArray(r.argv) || r.argv.length === 0 || !r.argv.every(a => typeof a === 'string') || !r.argv[0]) fail(`${at}.argv must be a non-empty array of strings, the command first`);
    const timeoutMinutes = r.timeoutMinutes === undefined ? DEFAULT_REVIEW_TIMEOUT_MINUTES : r.timeoutMinutes;
    if (!Number.isInteger(timeoutMinutes) || timeoutMinutes <= 0) fail(`${at}.timeoutMinutes [${r.timeoutMinutes}] must be a positive integer`);
    return { name: r.name, argv: [...r.argv], timeoutMinutes };
  });
}

// The review policy is the target repo's (its .claude/standards.json on the
// default branch), so it is known only once the sync has read it. The cycle
// calls this with the sync's reviewPolicies: a target with a policy and no
// reviewer to meet it is a config that fails validation, naming the target.
function requireReviewers(c, policies) {
  if (c.reviewers.length) return;
  const held = c.targets.filter(t => policies && policies[t.repo]).map(t => t.repo);
  if (held.length) fail(`${held.join(', ')} ${held.length === 1 ? 'has' : 'have'} a review policy (review in .claude/standards.json) and reviewers is empty; configure at least one reviewer, or no PR there leaves cell:awaiting-reviewer`);
}

// coordinators: the GitHub logins trusted to apply agent-ready, cell:* and
// worker:* (decision X-D1 on #242). A package carrying one of those labels
// from any other account is held (src/provenance.js). Absent or [] turns the
// check off. Fleet's own login has to be in the list, because sync, assign and
// promote write those labels as it; the cycle checks that (it needs gh).
// GitHub logins are case-insensitive, so every comparison goes through
// loginKey (lower-cased); the list keeps the case it was written in.
const loginKey = l => String(l).toLowerCase();
function validateCoordinators(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) fail(`coordinators [${JSON.stringify(list)}] must be an array of GitHub logins`);
  const seen = new Set();
  list.forEach((l, i) => {
    if (typeof l !== 'string' || !l.trim()) fail(`coordinators[${i}] [${JSON.stringify(l)}] must be a non-empty GitHub login`);
    if (seen.has(loginKey(l))) fail(`coordinators[${i}] [${l}] is listed twice (logins are case-insensitive); name each login once`);
    seen.add(loginKey(l));
  });
  return [...list];
}

// The cycle reads the login gh runs as, once, and calls this with it.
function requireFleetCoordinator(c, login) {
  if (!c.coordinators.length || c.coordinators.some(l => loginKey(l) === loginKey(login))) return;
  fail(`coordinators (${c.coordinators.join(', ')}) does not include ${login}, the account fleet's gh runs as; sync, assign and promote write labels as it, so every package would be held. Add ${login} to coordinators`);
}

// notify: notices of new alarms, parked packages and the latch (src/notify.js).
// Absent, nothing is sent. Channels are opt-in: desktop: true, and/or ntfy.
// The ntfy token is never in the config: tokenEnv names the variable holding it.
const NOTIFY_KEYS = new Set(['desktop', 'uiUrl', 'fleetId', 'ntfy']);
const NTFY_KEYS = new Set(['server', 'topic', 'tokenEnv']);
const NTFY_TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
function httpUrl(v, at) {
  let u;
  try { u = new URL(String(v)); } catch { fail(`${at} [${v}] is not a URL`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail(`${at} [${v}] must be http or https`);
  if (u.username || u.password) fail(`${at} must not carry credentials`);
  return String(v);
}
function validateNotify(n) {
  if (n === undefined) return undefined;
  if (!n || typeof n !== 'object' || Array.isArray(n)) fail('notify must be an object {desktop, uiUrl, fleetId, ntfy}');
  for (const k of Object.keys(n)) if (!NOTIFY_KEYS.has(k)) fail(`notify.${k} is not a notify key (${[...NOTIFY_KEYS].join(', ')})`);
  const out = { desktop: false };
  if (n.desktop !== undefined) {
    if (typeof n.desktop !== 'boolean') fail(`notify.desktop [${n.desktop}] must be true or false`);
    out.desktop = n.desktop;
  }
  if (n.uiUrl !== undefined) out.uiUrl = httpUrl(n.uiUrl, 'notify.uiUrl');
  if (n.fleetId !== undefined) {
    if (typeof n.fleetId !== 'string' || !n.fleetId.trim()) fail(`notify.fleetId [${n.fleetId}] must be a non-empty string`);
    out.fleetId = n.fleetId;
  }
  if (n.ntfy !== undefined) {
    const t = n.ntfy;
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail('notify.ntfy must be an object {server, topic, tokenEnv}');
    for (const k of Object.keys(t)) if (!NTFY_KEYS.has(k)) fail(`notify.ntfy.${k} is not an ntfy key (${[...NTFY_KEYS].join(', ')}); the token goes in the variable tokenEnv names`);
    const server = httpUrl(t.server, 'notify.ntfy.server');
    if (typeof t.topic !== 'string' || !NTFY_TOPIC.test(t.topic)) fail(`notify.ntfy.topic [${t.topic}] must match ${NTFY_TOPIC}`);
    if (t.tokenEnv !== undefined && (typeof t.tokenEnv !== 'string' || !ENV_NAME.test(t.tokenEnv))) fail(`notify.ntfy.tokenEnv [${t.tokenEnv}] must match ${ENV_NAME}`);
    out.ntfy = { server, topic: t.topic, ...(t.tokenEnv !== undefined ? { tokenEnv: t.tokenEnv } : {}) };
  }
  if (!out.desktop && !out.ntfy) fail('notify turns on no channel: set notify.desktop to true, or notify.ntfy');
  return out;
}

// validate(raw, baseDir, layers) -> cfg. layers.user: loadUserLayer's result,
// or null/absent for none (checkConfigChange passes none, so a UI save never
// writes user values into the fleet file). layers.file: the fleet file, for the
// layer names in cfg.sources.
// cfg.sources maps each setting path to the layer that set it: "shipped",
// "user:<file>", "fleet:<file>" (or "fleet" without a file) or "target". A rule
// list (targets[i].permissions.allow, .deny) maps to [{ rule, layer }].
function validate(raw, baseDir, layers = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('the config must be a JSON object');
  // The decision-policy keys and color are known too; they are kept out of
  // KNOWN_KEYS.top, which tests/worker-permissions.test.sh pins, and listed in
  // DECISION_POLICY_KEYS and FLEET_ONLY_KEYS.
  rejectUnknown(raw, new Set([...KNOWN_KEYS.top, ...DECISION_POLICY_KEYS, ...FLEET_ONLY_KEYS]), k => k);
  const user = (layers.user && layers.user.raw) || {};
  const USER = layers.user ? `user:${layers.user.file}` : null;
  const FLEET = layers.file ? `fleet:${layers.file}` : 'fleet';
  const userScalars = {};
  for (const k of ['workerTerminal', ...DECISION_POLICY_KEYS]) if (user[k] !== undefined) userScalars[k] = user[k];
  const c = { ...DEFAULTS, ...userScalars, ...raw, models: { ...DEFAULTS.models, ...(user.models || {}), ...(raw.models || {}) } };
  const sources = {};
  const layerOf = (inFleet, inUser) => inFleet ? FLEET : inUser ? USER : 'shipped';
  for (const k of Object.keys(DEFAULTS)) if (k !== 'models') sources[k] = layerOf(raw[k] !== undefined, user[k] !== undefined);
  for (const k of Object.keys(c.models)) sources[`models.${k}`] = layerOf(raw.models && raw.models[k] !== undefined, user.models && user.models[k] !== undefined);
  validateDecisionPolicy(raw);
  c.decisionPolicyAllow = [...c.decisionPolicyAllow];

  if (typeof c.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(c.repo)) fail('repo must be "owner/name"');
  if (!Number.isInteger(c.epic) || c.epic <= 0) fail('epic must be a positive issue number');
  // programLabel: the label every package of the program carries, such as
  // program:payments. With it, the issue reads ask GitHub for that label only,
  // so their cost follows the program's size, not the host repo's. Without it,
  // they read every issue in the host repo. One label: gh reads a comma as two.
  if (c.programLabel !== undefined && (typeof c.programLabel !== 'string' || !c.programLabel.trim() || c.programLabel.includes(',') || c.programLabel !== c.programLabel.trim())) {
    fail(`programLabel [${c.programLabel}] must be one label name, without a comma or surrounding spaces`);
  }

  // color (G0.3): the fleet's color in the UI and the CLI, a palette name
  // (src/palette.js); without one, defaultColor(repo, epic).
  if (raw.color !== undefined && !palette.isColorName(raw.color)) fail(`color [${raw.color}] must be one of ${palette.COLOR_NAMES.join(', ')}`);
  c.color = raw.color !== undefined ? raw.color : palette.defaultColor(c.repo, c.epic);
  sources.color = raw.color !== undefined ? FLEET : 'shipped';

  if (c.protectedBranches === undefined) c.protectedBranches = [];
  if (!Array.isArray(c.protectedBranches) || !c.protectedBranches.every(validBranchName)) fail(`protectedBranches [${c.protectedBranches}] must be an array of branch names`);

  if (!Array.isArray(c.targets) || c.targets.length === 0) fail('targets must list at least one {repo, localPath, defaultBranch}');
  c.targets = c.targets.map((t, i) => {
    if (!t || typeof t.repo !== 'string') fail(`targets[${i}].repo is required`);
    if (typeof t.localPath !== 'string') fail(`targets[${i}].localPath is required`);
    for (const [old, now] of Object.entries(MOVED_TARGET_KEYS)) {
      if (t[old] !== undefined) fail(`targets[${i}].${old} is not a fleet config key; use targets[${i}].${now}`);
    }
    rejectUnknown(t, KNOWN_KEYS.target, k => `targets[${i}].${k}`);
    // ci: where this target's changes are verified. "github-actions" (the default) makes launch
    // require an enabled workflow and a recent run on defaultBranch. "external" is for a target
    // whose verification runs outside GitHub Actions (another CI, a lab, a device farm); launch
    // then skips that check, and verifiedBy has to say what verifies the work instead, because
    // the worker is told it and the dry run reports it. It is never silent.
    const ci = t.ci === undefined ? { gate: 'github-actions' } : t.ci;
    if (!ci || typeof ci !== 'object' || !CI_GATES.has(ci.gate)) fail(`targets[${i}].ci.gate must be one of ${[...CI_GATES].join(', ')}`);
    if (ci.gate === 'external' && (typeof ci.verifiedBy !== 'string' || !ci.verifiedBy.trim())) {
      fail(`targets[${i}].ci.verifiedBy is required when ci.gate is external: name what verifies this target's changes`);
    }
    const target = {
      repo: t.repo.includes('/') ? t.repo : `${c.repo.split('/')[0]}/${t.repo}`,
      localPath: path.resolve(baseDir, t.localPath),
      defaultBranch: t.defaultBranch || 'main',
      ci: ci.gate === 'external' ? { gate: 'external', verifiedBy: ci.verifiedBy.trim() } : { gate: 'github-actions' },
    };
    if (t.verify !== undefined) target.verify = validateVerify(t.verify, ci, i);
    target.standards = validateStandardsField(t.standards, i);
    validateIntegration(c, t, target, i);
    const perms = validatePermissions(t.permissions, i, user.permissions, USER);
    target.permissions = { allow: perms.allow, deny: perms.deny };
    sources[`targets[${i}].permissions.allow`] = perms.sources.allow;
    sources[`targets[${i}].permissions.deny`] = perms.sources.deny;
    // env: variables set in every worker's environment for this target
    // (launch.js workerEnv): the user layer's, then the target's over them, key
    // by key. Kept only when a layer sets one. A shipped default
    // (DEFAULT_WORKER_ENV) is not put here: launch adds it only when neither
    // config nor fleet's own environment sets the name.
    const envProblems = scopeMod.envProblems(t.env, `targets[${i}].env`);
    if (envProblems.length) fail(envProblems[0]);
    if (t.env !== undefined || user.env !== undefined) target.env = { ...(user.env || {}), ...(t.env || {}) };
    for (const k of Object.keys(DEFAULT_WORKER_ENV)) sources[`targets[${i}].env.${k}`] = 'shipped';
    for (const k of Object.keys(user.env || {})) sources[`targets[${i}].env.${k}`] = USER;
    for (const k of Object.keys(t.env || {})) sources[`targets[${i}].env.${k}`] = 'target';
    return target;
  });

  if (!c.workers || typeof c.workers !== 'object' || Object.keys(c.workers).length === 0) fail('workers must map at least one id to {mode}');
  for (const [id, w] of Object.entries(c.workers)) {
    if (!WORKER_ID.test(id)) fail(`worker id [${id}] may use letters, digits, _ and - only`);
    if (!w || !MODES.has(w.mode)) fail(`workers.${id}.mode must be one of local, cloud, external`);
    rejectUnknown(w, KNOWN_KEYS.worker, k => `workers.${id}.${k}`);
  }

  for (const k of ['wipCap', 'sessionTimeoutMinutes', 'killGraceSeconds', 'maxEscalations', 'noMovementLimit', 'maxCycleMinutes', 'externalStartTimeoutMinutes']) {
    if (!Number.isInteger(c[k]) || c[k] < 0 || (k === 'wipCap' && c[k] === 0)) fail(`${k} must be a non-negative integer${k === 'wipCap' ? ' above zero' : ''}`);
  }
  if (!Number.isInteger(c.ciMaxAgeDays) || c.ciMaxAgeDays <= 0) fail('ciMaxAgeDays must be a positive integer');
  if (!APPROVAL_MODES.has(c.approvalEnforcement)) fail(`approvalEnforcement [${c.approvalEnforcement}] must be one of ${[...APPROVAL_MODES].join(', ')}`);
  if (typeof c.maxBudgetUsd !== 'number' || c.maxBudgetUsd <= 0) fail('maxBudgetUsd must be a positive number');
  if (!PERMISSION_MODES.has(c.permissionMode)) fail(`permissionMode [${c.permissionMode}] is not a Claude Code permission mode`);
  if (c.permissionPrompts !== 'none' && c.permissionPrompts !== 'host') fail('permissionPrompts must be "none" or "host"');
  if (typeof c.isolateWorkers !== 'boolean') fail(`isolateWorkers [${c.isolateWorkers}] must be true or false`);
  if (typeof c.readyForReview !== 'boolean') fail(`readyForReview [${c.readyForReview}] must be true or false`);
  if (!WORKER_TERMINALS.has(c.workerTerminal)) fail(`workerTerminal [${c.workerTerminal}] must be one of ${[...WORKER_TERMINALS].join(', ')}`);
  c.reviewers = validateReviewers(raw.reviewers);
  c.coordinators = validateCoordinators(raw.coordinators);
  // notify: the fleet file's replaces the user layer's whole.
  c.notify = validateNotify(raw.notify !== undefined ? raw.notify : user.notify);
  if (c.notify === undefined) delete c.notify;
  else sources.notify = layerOf(raw.notify !== undefined, true);

  const first = c.targets[0];
  const repoName = first.repo.split('/')[1];
  c.worktreesDir = path.resolve(baseDir, c.worktreesDir || path.join(path.dirname(first.localPath), `${repoName}-worktrees`));
  c.stateDir = path.resolve(baseDir, c.stateDir || path.join(c.worktreesDir, '.fleet'));
  c.pluginRoot = c.pluginRoot ? path.resolve(baseDir, c.pluginRoot) : defaultPluginRoot();
  if (!c.pluginRoot) fail('pluginRoot is required: the path to the installed agentic-work-packages plugin');
  c.skillRoot = path.join(c.pluginRoot, 'skills', 'agentic-work-packages');
  c.scriptsDir = path.join(c.skillRoot, 'assets', 'scripts');
  c.contractPath = path.join(c.skillRoot, 'assets', 'worker-contract.md');

  c.bins = {
    gh: process.env.GH_BIN || (c.bins && c.bins.gh) || 'gh',
    git: process.env.GIT_BIN || (c.bins && c.bins.git) || 'git',
    claude: process.env.CLAUDE_BIN || (c.bins && c.bins.claude) || 'claude',
  };
  // The notice binaries, only with a notify block: `fleet doctor` runs every
  // bin with --version, and a config without notify needs neither. Without a
  // named notifier, notify.js uses osascript on macOS and notify-send elsewhere;
  // FLEET_NOTIFIER_BIN replaces both in tests.
  if (c.notify) {
    const named = raw.bins || {};
    c.bins.curl = process.env.CURL_BIN || named.curl || 'curl';
    const notifier = process.env.FLEET_NOTIFIER_BIN || named.notifier;
    if (notifier) c.bins.notifier = notifier;
  }
  // tmux, only for tmux workers, so a detached config needs none. A tmux that
  // does not run would leave every launch to fail; refused here instead.
  if (c.workerTerminal === 'tmux') {
    c.bins.tmux = process.env.TMUX_BIN || (raw.bins && raw.bins.tmux) || 'tmux';
    const v = run(c.bins.tmux, ['-V'], { timeoutMs: 15000 });
    if (v.status !== 0) fail(`workerTerminal is tmux, but ${c.bins.tmux} does not run (${v.error || v.stderr.trim() || `exit ${v.status}`}); install tmux, set bins.tmux or TMUX_BIN, or set workerTerminal to detached`);
  }
  forgeConfig.resolve(c, raw, c.bins.git);

  c.workerIds = Object.keys(c.workers);
  c.ownedIds = c.workerIds.filter(id => c.workers[id].mode !== 'external');
  c.sources = sources;
  return c;
}

// effectiveConfig(cfg) -> [{ path, value, layer }]: each setting in
// cfg.sources with its value, one entry per rule of a rule list. A shipped
// worker variable carries DEFAULT_WORKER_ENV's value; launch sets it only when
// fleet's own environment does not.
function effectiveConfig(cfg) {
  const out = [];
  const get = p => p.split('.').reduce((o, seg) => {
    if (o === undefined || o === null) return undefined;
    const m = /^(\w+)\[(\d+)\]$/.exec(seg);
    return m ? (o[m[1]] || [])[Number(m[2])] : o[seg];
  }, cfg);
  for (const [p, layer] of Object.entries(cfg.sources || {})) {
    if (Array.isArray(layer)) { for (const r of layer) out.push({ path: p, value: r.rule, layer: r.layer }); continue; }
    const env = /^targets\[\d+\]\.env\.(\w+)$/.exec(p);
    out.push({ path: p, value: env && layer === 'shipped' ? DEFAULT_WORKER_ENV[env[1]] : get(p), layer });
  }
  return out;
}

// Approval enforcement (decision D1): off by default. When off, nothing here
// blocks a merge. When on, the host forge enforces the rule; GitHub applies
// the payload below through the mechanism the plan supports.
const REVIEW_COUNT = 1;

function approvalPayload(c) {
  if (c.approvalEnforcement === 'branch-protection') {
    // PUT /repos/{owner}/{repo}/branches/{branch}/protection
    return { required_status_checks: null, enforce_admins: null, required_pull_request_reviews: { required_approving_review_count: REVIEW_COUNT }, restrictions: null };
  }
  if (c.approvalEnforcement === 'ruleset') {
    // POST /repos/{owner}/{repo}/rulesets
    return {
      name: 'require-human-approval', target: 'branch', enforcement: 'active',
      conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
      rules: [{ type: 'pull_request', parameters: { required_approving_review_count: REVIEW_COUNT, dismiss_stale_reviews_on_push: false, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } }],
    };
  }
  return null;
}

// pr: { number, approvals: [{ state, author, authorType? }] }. A bot approval does not count.
function approvalGate(c, pr) {
  if (c.approvalEnforcement === 'off') return { blocked: false, mechanism: null, reason: 'approvalEnforcement is off' };
  const humans = (pr.approvals || []).filter(a => a.state === 'APPROVED' && a.authorType !== 'Bot').length;
  if (humans >= REVIEW_COUNT) return { blocked: false, mechanism: c.approvalEnforcement, reason: 'human approval present' };
  return { blocked: true, mechanism: c.approvalEnforcement, reason: `PR #${pr.number} has no human approval` };
}

// The keys a config edit may not change: they name the code fleet runs, so
// they are edited in the file by hand.
const CONFIG_LOCKED = ['bins', 'pluginRoot'];

// checkConfigChange(file, body): throws ECONFIG when <file> cannot be read,
// when body changes a CONFIG_LOCKED key, or when body does not validate. The
// body is validated alone, without the user layer, so a save writes the fleet
// file's own values and never the user file's.
function checkConfigChange(file, body) {
  let current;
  try { current = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { const err = new Error(`config ${file} cannot be read: ${e.message}`); err.code = 'ECONFIG'; throw err; }
  for (const k of CONFIG_LOCKED) {
    if (!require('util').isDeepStrictEqual(body[k], current[k])) {
      const err = new Error(`${k} cannot be changed from the UI: it names the code fleet runs. Edit ${file} by hand to change it`);
      err.code = 'ECONFIG';
      throw err;
    }
  }
  validate(body, path.dirname(file));
}

// writeConfigFile(file, body) -> { file, backup }: <file> copied to
// <file>.bak-<timestamp> (never over an existing one), then body written as
// sent with store.atomicWrite, keeping the file's mode.
function writeConfigFile(file, body) {
  const { atomicWrite } = require('./store');
  const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  atomicWrite(file, JSON.stringify(body, null, 2) + '\n', fs.statSync(backup).mode & 0o777);
  return { file, backup };
}

// saveConfigFile(file, body): the config-save path (src/ui/routes/config-save.js)
// outside the UI: checkConfigChange, then writeConfigFile.
function saveConfigFile(file, body) {
  checkConfigChange(file, body);
  return writeConfigFile(file, body);
}

module.exports = { checkConfigChange, writeConfigFile, saveConfigFile, CONFIG_LOCKED, loadConfig, loadUserLayer, userConfigFile, effectiveConfig, USER_KEYS, validate, requireReviewers, requireFleetCoordinator, loginKey, defaultPluginRoot, approvalGate, approvalPayload, isProtected, DEFAULTS, MODES, DEFAULT_WORKER_ALLOW, DEFAULT_WORKER_DENY, DEFAULT_WORKER_ENV, KNOWN_KEYS, DECISION_CLASSES, DECISION_POLICY_KEYS, FLEET_ONLY_KEYS };
