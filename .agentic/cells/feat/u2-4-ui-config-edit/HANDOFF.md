# HANDOFF: U2.4 config edit (#285)

## Done
- `plugins/fleet/tests/ui-config-save.test.sh`: written first. Against the tree without the route it failed 32 of 42 checks (405, no route). It now passes 45 of 45.
- `plugins/fleet/src/ui/routes/config-save.js`: `PUT /api/fleets/:id/config`. It runs these steps in order:
  1. A body that is not an object is a 400.
  2. A change to `bins` or `pluginRoot`, compared with `util.isDeepStrictEqual` against the file, is a 422.
  3. `config.validate(body, dirname(file))` runs, and an ECONFIG error is a 422 with the validator's message (prefixed `fleet config: `).
  4. Inside `runExclusive(fleet, 'config-save', ...)`, the file is copied to `<file>.bak-<ISO timestamp>` with COPYFILE_EXCL.
  5. The body is written with `store.atomicWrite`, keeping the old file's mode.
  6. The server's `fleets` entry gets `loadConfig(file)`, and `model.drop()` clears the read model's cache.
  7. Doctor runs through `createDoctorRunner({ windowMs: 0 })` from `routes/config.js`.

  The response is `{ file, backup, args, exit, stdoutTail, doctor }`, or `doctorError` when doctor could not start. The file is already saved in that case.
- `plugins/fleet/ui/src/views/Config.jsx`: read-only until **Edit**. This is because `ui/test/config.test.jsx` and `ui/e2e/config.spec.js` are outside this lane and assert disabled fields on first view.
  - Editing works on a draft of `raw`. A key the file has shows the file's value, and a key it lacks shows the default.
  - Derived keys, `bins` and `pluginRoot` stay disabled.
  - The Coordinators section has New coordinator and Add coordinator.
  - The JSON tab becomes a textarea. JSON that does not parse is never sent.
  - Discard drops the draft. Save & run doctor shows the doctor lines from the PUT response and reloads the config.
- `plugins/fleet/ui/test/config-edit.test.jsx`: 6 tests, all failing before the view change.
- `plugins/fleet/ui/e2e/config-edit.spec.js`: 2 tests.
  - An invalid edit is a 422, and the file and its backups are unchanged.
  - Adding a coordinator in the form and saving clears the doctor WARN and the warning alert, and the file on disk is the old file plus `coordinators`.
- The review pass found an Important issue: the server kept running on the config it started with. It was fixed with a regression check in the route test (seen failing first).

## Open, for the coordinator (review findings not fixed here)
- **Stale GET doctor (outside lane).** `GET /api/fleets/:id/doctor` keeps its 60 s window (`routes/config.js:106`, the module's `doctor` is not exported). A page reload within 60 s of a save shows the pre-save doctor run. The fix is in `routes/config.js`: export the runner or let a save invalidate it.
- **Other keys that run code (decision).** The issue locks only `bins` and `pluginRoot`. A UI save can still set `reviewers[].argv` (a command the review stage runs), `permissionMode` and `isolateWorkers`. It is a decision whether to lock these too.
- Nits left: the mode passed to `atomicWrite` is subject to the umask. A file on disk that is not JSON cannot be repaired from the UI (422). The form cannot remove a list item (the JSON tab can). `parseField` reads `true` or a number typed over a `null` default as JSON.

## Plan check

Package issue still matches: yes
