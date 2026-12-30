'use strict';

// GET /api/fleets/:id/blockers -> { blockers: [{ issue, package, path, recognized, text }] }
//
// One entry per session whose worktree holds a BLOCKER.md in either place
// src/reap.js looks: the worktree root, then .agentic/cells/<branch>/. The
// file is the one reap reads (blockerCandidates, the first that exists), and
// recognized is reap's decision for it (blockerFor's known): true parks the
// package, false is a file reap escalates and relaunches past. text is the
// file's first 4000 characters when recognized is false, else null.
//
// The paths are the session records' (state.json), never the request's: the
// only request input is the fleet id. A session with no worktree, or one whose
// worktree is gone, gives no entry. A peer is a 404 before this handler runs
// (peers.js guardRoutes).
//
// A file that is not inside the session's worktree once its symlinks are
// followed is not read, and neither is a BLOCKER.md that is not a regular
// file: the entry names the session record's path, with recognized and text
// null. Reap follows such a link; this read does not, so it does not say what
// reap decides for it.
//
// Read-only: no tracker call, no state write. How the cycle treats a
// BLOCKER.md does not change here.
const fs = require('fs');
const path = require('path');
const { model } = require('../model');
const { Store } = require('../../store');
const { blockerCandidates, blockerFor } = require('../../reap');

const TEXT_MAX = 4000;

// The real path of p, or null when it names nothing.
function realOf(p) {
  try { return fs.realpathSync(p); }
  catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
}

function entryOf(session) {
  if (typeof session.worktree !== 'string' || session.worktree === '') return null;
  const root = realOf(session.worktree);
  if (root === null) return null;
  // The first candidate that exists, as reap.blockerFor takes it.
  const file = blockerCandidates(session).find(p => fs.existsSync(p));
  if (!file) return null;
  const entry = { issue: session.issue, package: session.id, path: file, recognized: null, text: null };
  const real = realOf(file);
  if (real === null) return null;   // removed since it was found
  if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) return entry;
  const text = fs.readFileSync(real, 'utf8');
  const blocker = blockerFor(session);
  if (!blocker || blocker.path !== file) throw new Error(`BLOCKER.md of #${session.issue} changed while it was read: ${file}`);
  entry.recognized = blocker.known;
  if (!blocker.known) entry.text = text.slice(0, TEXT_MAX);
  return entry;
}

module.exports = [
  {
    method: 'GET',
    path: '/api/fleets/:id/blockers',
    handler: ({ fleets, params }) => {
      const fleet = model.fleetById(fleets, params.id);
      const state = new Store(fleet.config.stateDir).load();
      return { blockers: Object.values(state.sessions).map(entryOf).filter(Boolean) };
    },
  },
];
