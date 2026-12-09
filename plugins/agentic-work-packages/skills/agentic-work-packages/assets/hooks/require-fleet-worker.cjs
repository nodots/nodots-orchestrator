#!/usr/bin/env node
'use strict';

// Loaded as an ES module (a copy renamed .js in a repo whose package.json sets
// "type": "module"), require does not exist. Fail open, as on any other error.
if (typeof require !== 'function') {
  try {
    process.stderr.write('require-fleet-worker: loaded as an ES module, where require does not exist; rename this file .cjs. Allowing.\n');
  } catch { /* stderr gone; nothing further this hook can do */ }
  process.exit(0);
}

/*
 * Fleet-worker-only package writes (self-contained; Node builtins only). Opt-in.
 *
 * PreToolUse, Edit|Write: in a session without FLEET_WORKER_ID, refuses
 *   - a write of a SCOPE.json lane file: <root>/SCOPE.json, or a SCOPE.json
 *     anywhere under .agentic/cells/ or .auto-shop/cells/, on any branch. Fleet
 *     writes it, from the package issue;
 *   - any write in a repository whose current branch has a lane: a SCOPE.json
 *     at .agentic/cells/<branch>/, .auto-shop/cells/<branch>/ or the root.
 * A coordinator session, or one started by hand, would otherwise land changes
 * in a worker's lane with no worker accountable for them. Package work runs
 * through `fleet cycle --apply` or `fleet claim`, which start a worker with
 * FLEET_WORKER_ID set.
 *
 * The repository is the one holding the target file, not the session's cwd:
 * `git rev-parse --show-toplevel` from the file's nearest existing ancestor
 * directory, with symlinks followed and the session's GIT_* variables
 * dropped. A file in another worktree, given by absolute path, is judged by
 * that worktree's branch. A relative file_path resolves against the event cwd.
 * A lane file is matched case-insensitively.
 *
 * Opt-in, not wired by the plugin: wired for every session it would also block
 * a coordinator's sanctioned direct fix on a package branch.
 *
 * Control header
 * --------------
 * Default: deny, for the writes above, in a session without FLEET_WORKER_ID
 *   (an empty value is unset). With the variable set, or for a file outside
 *   any repository, the hook does nothing. A refusal is exit 2 with the reason
 *   on stderr, never a permission ask: an ask is a click-through on the very
 *   check this hook makes.
 * Fail posture: open, and loud. Any error evaluating the write exits 0 after
 *   one stderr line naming this hook and the error. Open, because this is a
 *   coordination guardrail and not a security control; loud, because a silent
 *   exit 0 is indistinguishable from "allowed".
 * Residue — what is still not caught: writes made through Bash; MCP tools
 *   that write files; NotebookEdit and any tool other than Edit and Write; a
 *   session that sets FLEET_WORKER_ID itself, which passes as a worker.
 *
 * Wire it up in .claude/settings.json (see settings-snippet-optional.json):
 *   { "hooks": { "PreToolUse": [ { "matcher": "Edit|Write",
 *       "hooks": [ { "type": "command",
 *                    "command": "node .claude/hooks/require-fleet-worker.cjs" } ] } ] } }
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HOOK = 'require-fleet-worker';
const CELL_DIRS = ['.agentic', '.auto-shop'];

// The session's GIT_DIR, GIT_WORK_TREE and the like would make git judge the
// session's repository instead of the file's, so none is passed on.
const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

// execFile, not a shell string: `dir` comes from the hook input. A failure
// throws with git's stderr on err.stderr.
function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: GIT_ENV,
  }).trim();
}

// The physical path `p` names: a symlink is followed, since the write lands on
// its target. For a path that does not exist yet, the nearest existing
// ancestor is resolved and the rest appended. Also that ancestor directory.
function resolveTarget(p) {
  if (fs.existsSync(p)) {
    const full = fs.realpathSync(p);
    return { full, dir: path.dirname(full) };
  }
  let dir = path.dirname(p);
  while (!fs.existsSync(dir)) {
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const real = fs.realpathSync(dir);
  return { dir: real, full: path.join(real, path.relative(dir, p)) };
}

// The repository's top level, or null when `dir` is in no repository. Any
// other git failure (no git, unsafe ownership, a path inside .git) throws,
// so the hook fails open and loud rather than reading it as "no repository".
function repoRoot(dir) {
  try {
    return git(dir, ['rev-parse', '--show-toplevel']) || null;
  } catch (err) {
    if (/not a git repository/i.test(String(err && err.stderr))) return null;
    throw err;
  }
}

// The checked-out branch, unborn included; null on a detached HEAD, where
// `symbolic-ref -q` exits 1 with no message.
function currentBranch(root) {
  try {
    return git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
  } catch (err) {
    if (err && err.status === 1 && !String(err.stderr).trim()) return null;
    throw err;
  }
}

// Case-insensitive: a case-insensitive file system (macOS by default) writes
// `scope.json` onto `SCOPE.json`.
function isLaneFile(rel) {
  const r = rel.toLowerCase();
  if (r === 'scope.json') return true;
  return CELL_DIRS.some(d => r.startsWith(`${d}/cells/`) && r.endsWith('/scope.json'));
}

// The SCOPE.json that gives the branch a lane, relative to the root; or null.
function laneScope(root, branch) {
  const candidates = [];
  if (branch) {
    const parts = branch.split('/').filter(Boolean);
    for (const d of CELL_DIRS) candidates.push(path.join(d, 'cells', ...parts, 'SCOPE.json'));
  }
  candidates.push('SCOPE.json');
  const hit = candidates.find(c => fs.existsSync(path.join(root, c)));
  return hit ? hit.split(path.sep).join('/') : null;
}

function refuse(message) {
  // Deny, never ask: stderr carries the reason, exit 2 blocks the call.
  process.stderr.write(
    `${HOOK}: refused. ${message} This session has no FLEET_WORKER_ID, so no worker is ` +
    `accountable for the change. Package work runs through \`fleet cycle --apply\` or ` +
    `\`fleet claim\`.\n`
  );
  process.exit(2);
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  try {
    const event = JSON.parse(input);
    if (process.env.FLEET_WORKER_ID) process.exit(0);
    const filePath = event && event.tool_input && event.tool_input.file_path;
    if (typeof filePath !== 'string' || !filePath) process.exit(0);

    const abs = path.resolve(event.cwd || process.cwd(), filePath);
    const { dir, full } = resolveTarget(abs);
    const root = repoRoot(dir);
    if (!root) process.exit(0); // outside any repository

    const rel = path.relative(root, full).split(path.sep).join('/');
    if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) process.exit(0);
    const branch = currentBranch(root);
    const named = branch ? `branch ${branch}` : 'a detached HEAD';

    if (isLaneFile(rel)) {
      refuse(`${rel} (on ${named}) is a SCOPE.json lane file; fleet writes it.`);
    }
    const scope = laneScope(root, branch);
    if (scope) {
      refuse(`${rel} is on ${named}, which has a work package lane (${scope}).`);
    }
    process.exit(0);
  } catch (err) {
    // Fail open, but never silently: one line.
    try {
      const msg = String((err && err.message) || err).split('\n')[0];
      process.stderr.write(`${HOOK}: could not evaluate this write, allowing it. ${msg}\n`);
    } catch { /* stderr gone; there is nothing further this hook can do */ }
    process.exit(0);
  }
});
