'use strict';

/*
 * Workspace trust. Under `claude -p` the project's permissions.allow rules are
 * ignored unless the workspace has been trusted once, and Claude Code says so
 * on stderr: "Ignoring N permissions.allow entries from .claude/settings.json:
 * this workspace has not been trusted." A worker launched into an untrusted
 * clone can read but cannot commit, push or open a PR, so it ends with a
 * HANDOFF.md and no artifact. Trust is recorded per main-clone path in
 * ~/.claude.json (projects[<path>].hasTrustDialogAccepted); a linked worktree
 * inherits its clone's entry. The runtime checks before launching rather than
 * discovering it one denied command at a time.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { run } = require('./exec');

function configFile() { return process.env.CLAUDE_CONFIG_FILE || path.join(os.homedir(), '.claude.json'); }

// The key Claude Code uses: the main clone's top level, not the worktree.
function mainClonePath(gitBin, localPath) {
  const r = run(gitBin, ['-C', localPath, 'rev-parse', '--git-common-dir'], { timeoutMs: 15000 });
  if (r.status !== 0) return path.resolve(localPath);
  const common = path.resolve(localPath, r.stdout.trim());
  return path.dirname(common);
}

// isTrusted(gitBin, localPath) -> { trusted, key, file, error }
function isTrusted(gitBin, localPath) {
  const file = configFile();
  const key = mainClonePath(gitBin, localPath);
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return { trusted: false, key, file, error: `cannot read ${file}: ${e.message}` }; }
  const entry = cfg.projects && cfg.projects[key];
  return { trusted: Boolean(entry && entry.hasTrustDialogAccepted), key, file, error: null };
}

function howToTrust(t) {
  return `run Claude Code interactively in ${t.key} once and accept the trust dialog, or set projects["${t.key}"].hasTrustDialogAccepted: true in ${t.file}`;
}

/*
 * acceptTrust(key) -> { file, backup }: sets projects[key].hasTrustDialogAccepted
 * = true in configFile(), as accepting the dialog in Claude Code does. The file
 * is read again here, just before the write, and one that cannot be read or
 * does not parse is never written: that throws with code ETRUSTFILE and leaves
 * no backup. Otherwise the file is copied to <file>.bak-<timestamp> first, then
 * the new text goes to a temp file in the same directory, with the file's mode,
 * and is renamed over it. Every other key and value is kept, in order; the
 * layout is JSON.stringify's with two spaces, as Claude Code writes the file.
 */
function acceptTrust(key) {
  if (typeof key !== 'string' || !key) throw new TypeError('acceptTrust: key must be a non-empty string');
  const file = configFile();
  const refuse = msg => Object.assign(new Error(msg), { code: 'ETRUSTFILE', file });
  // A symlinked file (a dotfiles checkout) is written through the link, never replaced by a copy.
  let text, cfg, st, target;
  try { target = fs.realpathSync(file); st = fs.statSync(target); text = fs.readFileSync(target, 'utf8'); }
  catch (e) { throw refuse(`cannot read ${file}: ${e.message}`); }
  try { cfg = JSON.parse(text); }
  catch (e) { throw refuse(`${file} does not parse as JSON, so it is not written: ${e.message}`); }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw refuse(`${file} is not a JSON object, so it is not written`);
  if (cfg.projects !== undefined && (!cfg.projects || typeof cfg.projects !== 'object' || Array.isArray(cfg.projects))) {
    throw refuse(`${file}: projects is not an object, so it is not written`);
  }
  const projects = cfg.projects || (cfg.projects = {});
  const entry = projects[key];
  if (entry !== undefined && (!entry || typeof entry !== 'object' || Array.isArray(entry))) {
    throw refuse(`${file}: projects[${JSON.stringify(key)}] is not an object, so it is not written`);
  }
  projects[key] = { ...(entry || {}), hasTrustDialogAccepted: true };
  const out = JSON.stringify(cfg, null, 2) + (text.endsWith('\n') ? '\n' : '');

  const mode = st.mode & 0o777;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // A backup is never overwritten, even by one of the same name.
  let backup = `${file}.bak-${stamp}`;
  for (let n = 1; fs.existsSync(backup); n++) backup = `${file}.bak-${stamp}-${n}`;
  fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(backup, mode);

  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeSync(fd, out);
    fs.fchmodSync(fd, mode);   // the umask does not narrow it
    fs.fsyncSync(fd);
  } catch (e) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  fs.closeSync(fd);
  try { fs.renameSync(tmp, target); }
  catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return { file, backup };
}

module.exports = { isTrusted, mainClonePath, howToTrust, configFile, acceptTrust };
