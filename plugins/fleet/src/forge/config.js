'use strict';

/*
 * Which forge holds each repo of a fleet: GitHub (through gh) or Gitea
 * (through its REST API, forge/gitea.js).
 *
 *   "forge": { "type": "github" }                                the host repo
 *   "forge": { "type": "gitea", "url": "https://git.example" }
 *   "targets": [{ ..., "forge": { ... } }]                       one target
 *
 * A target without "forge" is discovered from its clone, first match wins:
 *   1. a .gitea/ directory at the clone's root                -> gitea
 *   2. the host of its origin remote is github.com            -> github
 *   3. otherwise                                              -> github (default)
 * A discovered Gitea forge takes its url from the origin remote when that is
 * http(s); an ssh remote names no web address, so the config must give it.
 * The host repo without "forge" takes the forge of the target with its name,
 * else the one Gitea forge every target is on, else GitHub.
 *
 * Each resolved forge records where it came from (source): "config",
 * ".gitea/", "origin <host>", "target <repo>", "targets" or "default".
 * mismatch notes a config that names GitHub for a clone with a .gitea/
 * directory; doctor warns on it, and the config wins.
 *
 * The Gitea token is read from FLEET_GITEA_TOKEN when a call is made. It is
 * never part of the config.
 */

const fs = require('fs');
const path = require('path');
const { run } = require('../exec');

const TYPES = new Set(['github', 'gitea']);

function fail(msg) {
  const e = new Error(`fleet config: ${msg}`);
  e.code = 'ECONFIG';
  throw e;
}

function validateForge(f, at) {
  if (f === undefined) return undefined;
  if (!f || typeof f !== 'object' || Array.isArray(f)) fail(`${at} must be an object {type, url}`);
  if (!TYPES.has(f.type)) fail(`${at}.type [${f.type}] must be one of ${[...TYPES].join(', ')}`);
  if (f.type === 'github') {
    if (f.url !== undefined) fail(`${at}.url is not used by type github; remove it`);
    return { type: 'github' };
  }
  let u;
  try { u = new URL(String(f.url)); } catch { fail(`${at}.url [${f.url}] is not a URL; type gitea needs the instance's web address`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail(`${at}.url must be http or https`);
  if (u.username || u.password) fail(`${at}.url must not carry credentials; the token is read from FLEET_GITEA_TOKEN`);
  return { type: 'gitea', url: `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}` };
}

// The web address of an http(s) remote URL, or null.
function webBase(remote) {
  let u;
  try { u = new URL(remote); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const p = u.pathname.replace(/\/+$/, '').replace(/\.git$/, '').split('/').slice(0, -2).join('/');
  return `${u.protocol}//${u.host}${p}`;
}

// The host of a remote URL, https or scp-like ssh (git@host:owner/repo).
function remoteHost(remote) {
  try { return new URL(remote).hostname; } catch { /* scp-like */ }
  const m = /^[^@\s]+@([^:\s]+):/.exec(String(remote || ''));
  return m ? m[1] : null;
}

function discover(localPath, gitBin) {
  const gitea = fs.existsSync(path.join(localPath, '.gitea'));
  const r = fs.existsSync(localPath) ? run(gitBin, ['-C', localPath, 'config', '--get', 'remote.origin.url'], { timeoutMs: 10000 }) : null;
  const remote = r && r.status === 0 ? r.stdout.trim() : '';
  if (gitea) {
    const url = webBase(remote);
    if (!url) return { type: 'gitea', url: null, source: '.gitea/', error: `has a .gitea/ directory, but its origin remote${remote ? ` (${remote})` : ''} is not http(s); set forge {"type": "gitea", "url": ...}` };
    return { type: 'gitea', url, source: '.gitea/' };
  }
  const host = remoteHost(remote);
  if (host === 'github.com') return { type: 'github', source: `origin ${host}` };
  return { type: 'github', source: 'default' };
}

// resolve(c, raw, gitBin) sets each target's forge, c.forge (the host repo's)
// and c.forges ({ <repo>: forge }). A target's own config wins over discovery.
// With a Gitea repo in it, gh goes through the shim (useShim).
function resolve(c, raw, gitBin) {
  c.targets.forEach((t, i) => {
    const given = validateForge((raw.targets[i] || {}).forge, `targets[${i}].forge`);
    const found = discover(t.localPath, gitBin);
    if (given) {
      t.forge = { ...given, source: 'config' };
      if (given.type === 'github' && found.type === 'gitea') t.forge.mismatch = `${t.localPath} has a .gitea/ directory`;
    } else {
      if (found.error) fail(`targets[${i}] ${found.error}`);
      t.forge = found;
    }
  });
  const host = validateForge(raw.forge, 'forge');
  const same = c.targets.find(t => t.repo === c.repo);
  const giteas = [...new Set(c.targets.filter(t => t.forge.type === 'gitea').map(t => t.forge.url))];
  if (host) c.forge = { ...host, source: 'config' };
  else if (same) c.forge = { ...same.forge, source: `target ${same.repo}` };
  else if (giteas.length === 1 && c.targets.every(t => t.forge.type === 'gitea')) c.forge = { type: 'gitea', url: giteas[0], source: 'targets' };
  else c.forge = { type: 'github', source: 'default' };

  c.forges = { [c.repo]: c.forge };
  for (const t of c.targets) c.forges[t.repo] = t.forge;
  // The branches a target's PRs may be opened against: a Gitea PR is looked
  // up by base and head (forge/gitea.js).
  for (const [repo, f] of Object.entries(c.forges)) {
    if (f.type !== 'gitea') continue;
    f.bases = [...new Set(c.targets.filter(t => t.repo === repo).flatMap(t => [t.defaultBranch, t.integrationBranch].filter(Boolean)))];
  }
  if (Object.values(c.forges).some(f => f.type === 'gitea')) useShim(c);
}

const SHIM_DIR = path.resolve(__dirname, '..', '..', 'bin', 'gitea-shim');

// The first executable <name> on PATH outside dir, or null.
function which(name, skip) {
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    if (!d || path.resolve(d) === skip) continue;
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
  }
  return null;
}

// A fleet with a Gitea repo runs every gh through bin/gitea-shim/gh
// (gh-gitea.js): the fleet process (cfg.bins.gh), the scripts it runs
// (GH_BIN) and its workers (gh on PATH). The shim answers for the Gitea repos
// named in FLEET_FORGES and hands every other call to FLEET_REAL_GH, the gh
// the config named. These are set on this process's environment, which every
// child inherits; FLEET_FORGES keeps the repos of each config loaded here.
function useShim(c) {
  const named = c.bins.gh;
  const real = named.includes('/') ? path.resolve(named) : which(named, SHIM_DIR);
  if (path.resolve(real || '') === path.join(SHIM_DIR, 'gh')) return;   // loaded twice
  c.bins.realGh = real || named;
  c.bins.gh = path.join(SHIM_DIR, 'gh');
  let all = {};
  try { all = JSON.parse(process.env.FLEET_FORGES || '{}'); } catch { all = {}; }
  for (const [repo, f] of Object.entries(c.forges)) if (f.type === 'gitea') all[repo] = { type: 'gitea', url: f.url, bases: f.bases };
  process.env.FLEET_FORGES = JSON.stringify(all);
  process.env.FLEET_REAL_GH = c.bins.realGh;
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  if (!dirs.includes(SHIM_DIR)) process.env.PATH = [SHIM_DIR, ...dirs].join(path.delimiter);
}

module.exports = { validateForge, resolve, discover, webBase, remoteHost, SHIM_DIR, TYPES };
