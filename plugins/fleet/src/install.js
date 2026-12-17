'use strict';

/*
 * Installing the worker files in a target repo.
 *
 * By default a target enables the plugin in its .claude/settings.json
 * (enabledPlugins["agentic-work-packages@<marketplace>"]: true). An isolated
 * worker (--setting-sources project,local) loads a plugin the project enables,
 * so it gets every hook from the plugin, and launch falls back to the plugin's
 * worker contract when the worktree has none.
 *
 * With copy, a target instead commits copies of the plugin's worker hooks, its
 * worker contract and the hook registrations of settings-snippet.json, for a
 * worker that runs where the plugin is not installed.
 *
 * plan() compares the files with the target's base ref (launch.js baseRef);
 * apply() writes the ones that differ on a new branch cut from that ref,
 * commits once under the clone's identity and pushes. Nothing here opens a PR.
 * doctor() checks the worker files only when isolateWorkers is true, and
 * accepts the enabled plugin in place of the copies.
 */

const fs = require('fs');
const path = require('path');
const { run } = require('./exec');
const launch = require('./launch');

const SETTINGS = '.claude/settings.json';

// [target path, source path relative to pluginRoot], settings.json excepted:
// it is merged, never copied.
const COPIES = [
  ['.claude/hooks/enforce-scope.cjs', 'hooks/enforce-scope.cjs'],
  ['.claude/hooks/require-coordinator.cjs', 'hooks/require-coordinator.cjs'],
  ['.claude/hooks/require-handoff.cjs', 'hooks/require-handoff.cjs'],
  ['.claude/hooks/standards-preamble.cjs', 'hooks/standards-preamble.cjs'],
  ['.claude/worker-contract.md', 'skills/agentic-work-packages/assets/worker-contract.md'],
];
const SNIPPET = 'skills/agentic-work-packages/assets/settings-snippet.json';

// Earlier releases installed the hooks as .js. In a target whose
// package.json sets "type": "module", Node loads a .js hook as an ES module and
// it fails on require; a .cjs file is CommonJS in every target. install
// removes each legacy .js copy and rewrites a legacy registration in place.
const legacyPath = p => p.replace(/\.cjs$/, '.js');
const legacyCommand = c => c.replace(/\.cjs(?=["'\s]|$)/g, '.js');

function pluginVersion(cfg) {
  const file = path.join(cfg.pluginRoot, '.claude-plugin', 'plugin.json');
  let v;
  try { v = JSON.parse(fs.readFileSync(file, 'utf8')).version; } catch (e) { throw new Error(`cannot read the plugin version from ${file}: ${e.message}`); }
  if (typeof v !== 'string' || !v) throw new Error(`${file} has no version`);
  return v;
}

// The marketplace pluginRoot comes from, in the two layouts of config.js:
//   repo:      <root>/plugins/agentic-work-packages, with <root>/.claude-plugin/marketplace.json
//   installed: <cache>/<marketplace>/agentic-work-packages/<ver>
function pluginMarketplace(cfg) {
  const repoFile = path.resolve(cfg.pluginRoot, '..', '..', '.claude-plugin', 'marketplace.json');
  if (fs.existsSync(repoFile)) {
    let name;
    try { name = JSON.parse(fs.readFileSync(repoFile, 'utf8')).name; } catch (e) { throw new Error(`cannot read the marketplace name from ${repoFile}: ${e.message}`); }
    if (typeof name !== 'string' || !name) throw new Error(`${repoFile} has no name`);
    return name;
  }
  const parent = path.dirname(path.resolve(cfg.pluginRoot));
  if (path.basename(parent) === launch.HOOKS_PLUGIN) return path.basename(path.dirname(parent));
  throw new Error(`cannot tell the marketplace of ${cfg.pluginRoot}: no .claude-plugin/marketplace.json two levels up, and it is not under <marketplace>/${launch.HOOKS_PLUGIN}/<version>`);
}

function pluginKey(cfg) { return `${launch.HOOKS_PLUGIN}@${pluginMarketplace(cfg)}`; }

function readSnippet(cfg) {
  const file = path.join(cfg.pluginRoot, SNIPPET);
  const text = fs.readFileSync(file, 'utf8');
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error(`${file} is not valid JSON (${e.message})`); }
  return { text, json };
}

// Each registration in the snippet: { event, matcher, group, hook }.
// A group without a matcher matches as "".
function registrations(snippet) {
  const out = [];
  for (const [event, groups] of Object.entries(snippet.hooks || {})) {
    for (const group of groups) for (const hook of group.hooks || []) out.push({ event, matcher: group.matcher || '', group, hook });
  }
  return out;
}

// A registration is present when a group of its event with the same matcher
// runs the same command.
function hasRegistration(settings, r) {
  const groups = settings && settings.hooks && Array.isArray(settings.hooks[r.event]) ? settings.hooks[r.event] : [];
  return groups.some(g => g && (g.matcher || '') === r.matcher && Array.isArray(g.hooks)
    && g.hooks.some(h => h && h.command === r.hook.command));
}

// settings with each missing registration added: into a group of the same
// event and matcher when there is one, else as a new group. Every other key
// and entry is kept.
function mergeSettings(settings, missing) {
  const s = JSON.parse(JSON.stringify(settings));
  if (!s.hooks || typeof s.hooks !== 'object' || Array.isArray(s.hooks)) s.hooks = {};
  for (const r of missing) {
    if (!Array.isArray(s.hooks[r.event])) s.hooks[r.event] = [];
    const g = s.hooks[r.event].find(x => x && (x.matcher || '') === r.matcher && Array.isArray(x.hooks));
    const old = g && g.hooks.findIndex(h => h && typeof h.command === 'string' && h.command === legacyCommand(r.hook.command));
    if (g && old >= 0) g.hooks[old] = { ...g.hooks[old], command: r.hook.command };
    else if (g) g.hooks.push({ ...r.hook });
    else s.hooks[r.event].push({ ...r.group, hooks: [{ ...r.hook }] });
  }
  return s;
}

// readAt(cfg, cwd, ref, file) -> { ok, text } where text is null for a file
// absent from ref | { ok:false, error }
function readAt(cfg, cwd, ref, file) {
  const g = args => run(cfg.bins.git, ['-C', cwd, ...args], { timeoutMs: 60000 });
  const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;
  const ls = g(['ls-tree', '--name-only', ref, '--', file]);
  if (ls.status !== 0) return { ok: false, error: `git ls-tree ${ref} -- ${file} failed in ${cwd}: ${why(ls)}` };
  if (!ls.stdout.trim()) return { ok: true, text: null };
  const show = g(['show', `${ref}:${file}`]);
  if (show.status !== 0) return { ok: false, error: `git show ${ref}:${file} failed in ${cwd}: ${why(show)}` };
  return { ok: true, text: show.stdout };
}

// readSettings(cfg, target, ref) -> the parsed .claude/settings.json on ref,
// or null when it is absent. Throws when it cannot be read or is not an object.
function readSettings(cfg, target, ref) {
  const have = readAt(cfg, target.localPath, ref, SETTINGS);
  if (!have.ok) throw new Error(have.error);
  if (have.text === null) return null;
  let settings;
  try { settings = JSON.parse(have.text); } catch (e) { throw new Error(`${SETTINGS} on ${ref} in ${target.localPath} is not valid JSON (${e.message}); fix it by hand before installing`); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error(`${SETTINGS} on ${ref} in ${target.localPath} is not a JSON object; fix it by hand before installing`);
  return settings;
}

// The key of an enabledPlugins entry that is true for agentic-work-packages
// from any marketplace, as launch.js checkIsolation accepts it, or null.
function enabledPluginKey(settings) {
  const ep = settings && settings.enabledPlugins;
  if (!ep || typeof ep !== 'object' || Array.isArray(ep)) return null;
  return Object.keys(ep).find(k => k.startsWith(`${launch.HOOKS_PLUGIN}@`) && ep[k] === true) || null;
}

// plan(cfg, target, { copy }) -> { ref, mode, pluginKey, files: [{ path, status, content }], registrations: [{ event, command, present }] }
// mode is plugin (the default) or copy. status is add, update, remove (a
// legacy .js hook copy) or same; content is what --apply writes. Throws on a
// base ref or a settings.json that cannot be read.
function plan(cfg, target, { copy = false } = {}) {
  return copy ? planCopy(cfg, target) : planPlugin(cfg, target);
}

// The plugin route: .claude/settings.json with
// enabledPlugins["agentic-work-packages@<marketplace>"] set to true. Every
// other key and entry is kept; no file is copied.
function planPlugin(cfg, target) {
  const ref = launch.baseRef(target);
  const key = pluginKey(cfg);
  const settings = readSettings(cfg, target, ref);
  const enabled = Boolean(settings && settings.enabledPlugins && typeof settings.enabledPlugins === 'object'
    && !Array.isArray(settings.enabledPlugins) && settings.enabledPlugins[key] === true);
  let file;
  if (enabled) file = { path: SETTINGS, status: 'same', content: null };
  else {
    const s = settings ? JSON.parse(JSON.stringify(settings)) : {};
    if (!s.enabledPlugins || typeof s.enabledPlugins !== 'object' || Array.isArray(s.enabledPlugins)) s.enabledPlugins = {};
    s.enabledPlugins[key] = true;
    file = { path: SETTINGS, status: settings ? 'update' : 'add', content: JSON.stringify(s, null, 2) + '\n' };
  }
  return { ref, mode: 'plugin', pluginKey: key, files: [file], registrations: [] };
}

// The copy route: the hooks, the worker contract and the snippet's
// registrations, committed in the target.
function planCopy(cfg, target) {
  const ref = launch.baseRef(target);
  const files = [];
  for (const [dest, src] of COPIES) {
    const want = fs.readFileSync(path.join(cfg.pluginRoot, src), 'utf8');
    const have = readAt(cfg, target.localPath, ref, dest);
    if (!have.ok) throw new Error(have.error);
    files.push({ path: dest, status: have.text === null ? 'add' : have.text === want ? 'same' : 'update', content: want });
    if (legacyPath(dest) === dest) continue;
    const legacy = readAt(cfg, target.localPath, ref, legacyPath(dest));
    if (!legacy.ok) throw new Error(legacy.error);
    if (legacy.text !== null) files.push({ path: legacyPath(dest), status: 'remove', content: null });
  }
  const snippet = readSnippet(cfg);
  const regs = registrations(snippet.json);
  const settings = readSettings(cfg, target, ref);
  const missing = regs.filter(r => !hasRegistration(settings, r));
  if (settings === null) files.push({ path: SETTINGS, status: 'add', content: snippet.text });
  else if (missing.length) files.push({ path: SETTINGS, status: 'update', content: JSON.stringify(mergeSettings(settings, missing), null, 2) + '\n' });
  else files.push({ path: SETTINGS, status: 'same', content: null });
  return { ref, mode: 'copy', pluginKey: null, files, registrations: regs.map(r => ({ event: r.event, command: r.hook.command, present: !missing.includes(r) })) };
}

function installBranch(version) { return `chore/install-agentic-work-packages-${version}`; }

// The identity as author and committer, as launch.js commits the scope.
function commitAs(identity) {
  return {
    args: ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`],
    env: { ...process.env, GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email },
  };
}

// apply(cfg, target, log, { copy }) -> { ok, branch, worktree, plan, prCommand } | { ok, branch:null, plan } when
// every file is same | { ok:false, stage, error }
function apply(cfg, target, log = () => {}, { copy = false } = {}) {
  const git = cfg.bins.git;
  const g = (args, cwd) => run(git, ['-C', cwd || target.localPath, ...args], { timeoutMs: 120000 });
  const why = r => r.error || r.stderr.trim() || `exit ${r.status}`;
  if (!fs.existsSync(target.localPath)) return { ok: false, stage: 'clone', error: `no clone at ${target.localPath}` };

  const identity = launch.readIdentity(git, target.localPath);
  if (!identity.ok) return { ...identity, stage: `launch-${identity.stage}` };

  const f = g(['fetch', 'origin', '--prune']);
  if (f.status !== 0) return { ok: false, stage: 'fetch', error: why(f) };
  const e = launch.baseRefExists(cfg, target);
  if (!e.ok || !e.exists) return { ok: false, stage: 'base-ref', error: `${target.repo}: ${launch.baseRef(target)} ${e.ok ? 'does not exist' : `cannot be read: ${e.error}`} in ${target.localPath}` };

  const p = plan(cfg, target, { copy });
  const todo = p.files.filter(x => x.status !== 'same');
  if (!todo.length) return { ok: true, branch: null, plan: p };

  const version = pluginVersion(cfg);
  const branch = installBranch(version);
  const remote = g(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]);
  if (remote.status !== 0) return { ok: false, stage: 'ls-remote', error: why(remote) };
  if (remote.stdout.trim()) return { ok: false, stage: 'branch-exists', error: `${branch} already exists on origin of ${target.repo}; merge or close its PR and delete the branch, then run fleet install again` };
  if (g(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0) return { ok: false, stage: 'branch-exists', error: `${branch} already exists in ${target.localPath}; delete it (git -C ${target.localPath} branch -D ${branch}) and its worktree, then run fleet install again` };
  const worktree = path.join(cfg.worktreesDir, `${target.repo.split('/').pop()}-install-agentic-work-packages-${version}`);
  if (fs.existsSync(worktree)) return { ok: false, stage: 'worktree', error: `${worktree} exists; remove it (git -C ${target.localPath} worktree remove ${worktree}), then run fleet install again` };

  fs.mkdirSync(cfg.worktreesDir, { recursive: true });
  const w = g(['worktree', 'add', '-q', '-b', branch, worktree, p.ref]);
  if (w.status !== 0) return { ok: false, stage: 'worktree', error: why(w) };
  for (const x of todo) {
    if (x.status === 'remove') {
      const r = g(['rm', '-q', '--', x.path], worktree);
      if (r.status !== 0) return { ok: false, stage: 'commit', error: why(r) };
      log(`remove ${x.path}`);
      continue;
    }
    fs.mkdirSync(path.dirname(path.join(worktree, x.path)), { recursive: true });
    fs.writeFileSync(path.join(worktree, x.path), x.content);
    log(`${x.status} ${x.path}`);
  }
  const a = g(['add', '--', ...todo.filter(x => x.status !== 'remove').map(x => x.path)], worktree);
  if (a.status !== 0) return { ok: false, stage: 'commit', error: why(a) };
  const as = commitAs(identity);
  const c = run(git, ['-C', worktree, ...as.args, 'commit', '-q', '-m', `chore: install agentic-work-packages ${version} worker files`], { timeoutMs: 120000, env: as.env });
  if (c.status !== 0) return { ok: false, stage: 'commit', error: why(c) };
  // Plain push, never forced.
  const push = g(['push', '-q', '-u', 'origin', branch], worktree);
  if (push.status !== 0) return { ok: false, stage: 'push', error: why(push) };
  // The pushed branch is the result; the worktree and the local branch are
  // removed so the next install starts clean. A failure here is reported, the
  // push stands.
  const rm = g(['worktree', 'remove', worktree]);
  const del = rm.status === 0 ? g(['branch', '-q', '-D', branch]) : rm;
  if (del.status !== 0) log(`warning: ${branch} is pushed, but removing ${worktree} or the local branch failed: ${why(del)}`);
  const base = launch.baseBranch(target);
  // A target on Gitea: the same command through the gh shim (forge/config.js).
  const gitea = target.forge && target.forge.type === 'gitea'
    ? `FLEET_FORGES='${JSON.stringify({ [target.repo]: { type: 'gitea', url: target.forge.url, bases: target.forge.bases || [] } })}' ${require('./forge/config').SHIM_DIR}/`
    : '';
  const prCommand = `${gitea}gh pr create --repo ${target.repo} --base ${base} --head ${branch} --title "chore: install agentic-work-packages ${version} worker files" --body "${p.mode === 'copy'
    ? `Installs the worker hooks, the worker contract and the hook registrations of agentic-work-packages ${version}, written by fleet install --copy.`
    : `Enables ${p.pluginKey} in ${SETTINGS}, written by fleet install.`}"`;
  return { ok: true, branch, worktree, plan: p, prCommand };
}

// doctor(cfg, target, check): with isolateWorkers false, one check that says
// the worker files are not checked: a worker that is not isolated gets every
// hook from the plugin in user settings. With isolateWorkers true, one check
// when .claude/settings.json on the base ref enables agentic-work-packages
// from any marketplace, as launch.js checkIsolation accepts it; else one
// check per copied file, then one per snippet registration.
function doctor(cfg, target, check) {
  if (!cfg.isolateWorkers) { check(true, `worker files in ${target.repo}`, 'not checked, isolateWorkers is false'); return; }
  const fix = `run fleet install --target ${target.repo} to enable the plugin, or fleet install --target ${target.repo} --copy to commit copies`;
  const ref = launch.baseRef(target);
  let key;
  try { key = enabledPluginKey(readSettings(cfg, target, ref)); } catch (e) { check(false, `worker files in ${target.repo}`, `${e.message}; ${fix}`); return; }
  if (key) { check(true, `worker plugin in ${target.repo}`, `${SETTINGS} on ${ref} enables ${key}; no copies needed`); return; }
  let p;
  try { p = planCopy(cfg, target); } catch (e) { check(false, `worker files in ${target.repo}`, `${e.message}; ${fix}`); return; }
  for (const x of p.files) {
    if (x.path === SETTINGS) {
      check(x.status !== 'add', `worker file ${x.path} in ${target.repo}`, x.status === 'add' ? `missing on ${p.ref}; ${fix}` : `present on ${p.ref}; its registrations follow`);
      continue;
    }
    if (x.status === 'remove') {
      check(false, `legacy worker file ${x.path} in ${target.repo}`, `present on ${p.ref}; the hooks are .cjs now; ${fix}`);
      continue;
    }
    check(x.status === 'same', `worker file ${x.path} in ${target.repo}`, x.status === 'same' ? `same as the plugin's on ${p.ref}`
      : `${x.status === 'add' ? 'missing' : 'differs from the plugin\'s'} on ${p.ref}, and ${SETTINGS} enables no ${launch.HOOKS_PLUGIN}; ${fix}`);
  }
  for (const r of p.registrations) {
    check(r.present, `hook registration ${r.event} in ${target.repo}`, r.present ? r.command
      : `${SETTINGS} on ${p.ref} does not register ${r.command}, and enables no ${launch.HOOKS_PLUGIN}; ${fix}`);
  }
}

module.exports = { plan, apply, doctor, pluginVersion, pluginMarketplace, pluginKey, installBranch, registrations, hasRegistration, mergeSettings, COPIES, SETTINGS };
