'use strict';

// PUT /api/fleets/:id/config (U2.4), body the config file's own JSON, as
// GET /api/fleets/:id/config returns it in raw -> { file, backup, doctor }.
//
//   1. A body that is not a JSON object is a 400.
//   2. A change to bins or pluginRoot is a 422: they name the code fleet runs,
//      so they are edited in the file by hand, never from the UI.
//   3. config.validate(body, the file's directory): an ECONFIG error is a 422
//      with its message.
// None of these writes anything. A body that passes runs through the action
// runner (one action per fleet at a time, 409 naming the running one; one line
// in ui-actions.jsonl), and there:
//   4. the file is copied to <file>.bak-<timestamp>,
//   5. the body is written as sent (no default filled, no path resolved) with
//      store.atomicWrite, keeping the file's mode,
//   6. the server's fleet takes the saved config (loadConfig), and the read
//      model's tracker cache is dropped,
//   7. doctor runs on the saved file; doctor is its result, as GET
//      /api/fleets/:id/doctor answers it, or doctorError when it could not start.
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const { validate, loadConfig } = require('../../config');
const { atomicWrite } = require('../../store');
const { model, httpError } = require('../model');
const { runExclusive } = require('../actions');
const { createDoctorRunner } = require('./config');

const LOCKED = ['bins', 'pluginRoot'];
const TAIL = 4096;

// A save is a change, so doctor answers for the saved file: no window.
const doctor = createDoctorRunner({ windowMs: 0 });

const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function readRaw(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw httpError(422, `config ${file} cannot be read: ${e.message}`); }
}

function check(file, body) {
  if (!isMap(body)) throw httpError(400, 'the body must be the config as a JSON object, as GET /config returns it in raw');
  const current = readRaw(file);
  for (const k of LOCKED) {
    if (!isDeepStrictEqual(body[k], current[k])) {
      throw httpError(422, `${k} cannot be changed from the UI: it names the code fleet runs. Edit ${file} by hand to change it`);
    }
  }
  try { validate(body, path.dirname(file)); }
  catch (e) {
    if (e && e.code === 'ECONFIG') throw httpError(422, e.message);
    throw e;
  }
}

async function save(entry, body) {
  const { file } = entry;
  const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  // COPYFILE_EXCL: a backup is never overwritten, even by one of the same name.
  fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  atomicWrite(file, JSON.stringify(body, null, 2) + '\n', fs.statSync(backup).mode & 0o777);
  // The server runs on the saved config from here on, as a restart would load it.
  entry.config = loadConfig(file);
  model.drop();
  const args = ['doctor', '--config', file];
  let result;
  try { result = await doctor(file); }
  catch (e) { return { file, backup, args, exit: null, doctor: null, doctorError: e.message }; }
  const out = result.lines.map(l => l.text).join('\n');
  return { file, backup, args, exit: result.exitCode, stdoutTail: out.length > TAIL ? out.slice(-TAIL) : out, doctor: result };
}

module.exports = [
  {
    method: 'PUT',
    path: '/api/fleets/:id/config',
    handler: ({ fleets, params, json }) => {
      const fleet = model.fleetById(fleets, params.id);
      check(fleet.file, json);
      // fleetById answers a copy; the save updates the server's own entry.
      const entry = fleets.find(f => f.file === fleet.file);
      return runExclusive(fleet, 'config-save', () => save(entry, json));
    },
  },
];
// For another route that changes the config: the same checks and the same save.
module.exports.check = check;
module.exports.save = save;
module.exports.readRaw = readRaw;
