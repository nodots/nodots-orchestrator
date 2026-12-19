# HANDOFF: UW — Fleet UI unblock wizard (nodots/nodots-orchestrator#431)

Branch `feat/ui-unblock-wizard`, cut from origin/development dad4376. Not pushed
(no SSH key in the session); no PR opened, nothing posted to GitHub.

## Done

- `plugins/fleet/src/blocker-parse.js`: BLOCKER.md header fields and `## The ask`
  asks, in the forms the five real nodots-tms blockers use. Options not parsed
  give `options: null`; a malformed ask gives `parsed: false` with its raw text.
- `plugins/fleet/src/unblock.js` and `bin/fleet.js`: `fleet unblock list [--json]`
  and `fleet unblock apply --item <id> --option <key> [--note <text>] [--apply]`.
  Sources: parked asks, decision alarms of the newest cycle record, held
  packages. Steps: record, unpark, rework, label, config, resume. `--apply`
  runs under the cycle lock and stops at the first failed step.
- `src/config.js`: `checkConfigChange`, `writeConfigFile`, `saveConfigFile`,
  shared by the UI's config save (`src/ui/routes/config-save.js`) and the
  `config` step. `src/store.js`: `resumeLatch`, used by `fleet resume` and the
  `resume` step. `src/reap.js`: `blockerCandidates` exported.
- `src/ui/routes/unblock.js`: `GET /api/fleets/:id/unblock` (read in a worker
  thread, `read-worker.js` kind `unblock`); `POST .../unblock/preview` and
  `.../unblock/apply` run `fleet unblock apply` through the action runner.
  Peers: GET answers read-only with the reason (a drop fleet's decision alarms
  as a guide); the POSTs get 403 from `peers.guardRoutes`.
- UI: `ui/src/components/unblock/UnblockButton.jsx` (app-bar entry with a count
  badge), `UnblockWizard.jsx` (MUI Stepper, one step per item, then Run cycle).
- Docs: `plugins/fleet/README.md` (## Unblock, Actions, Layout) and
  `plugins/fleet/skills/fleet/SKILL.md` (Parked section).
- Tests: `tests/unblock-parse.test.sh` (37 checks), `tests/unblock.test.sh`
  (92 checks), `ui/test/unblock-wizard.test.jsx` (12 tests),
  `ui/e2e/unblock.spec.js` (1 test). Fixtures: `tests/fixtures/blockers/*.md`
  (verbatim copies), `tests/fixtures/ui-unblock/setup.sh`,
  `ui/test/fixtures/unblock-items.json` (real `fleet unblock list --json`
  output on that fixture, temp paths replaced by /fixture).
- Existing tests changed: `tests/gate-u3-fleets.test.sh` (action route count
  9 -> 11, bodies for the two new routes); `ui/test/drop.test.jsx` (its fetch
  mock answers the new GET unblock route).

## Commands run (final)

See the end of this file.

## Not done / open

- Nothing from #431's acceptance list is left open, as far as these runs show.
- The full `bash scripts/test.sh` was not run with its UI stage: that stage
  runs vitest and Playwright with no worker cap, against the shared machine's
  limit. The UI stage was run by hand with caps (below), and test.sh with
  `FLEET_TEST_SH_NESTED=1`, which skips only the UI stage.

## Decisions the issue did not settle

- Recommendations of the fixed alarm options: escalation-cap -> re-cut;
  no-progress -> re-add agent-ready; label-foreign-actor -> remove; latched ->
  resume; held -> add agent-ready when every dependsOn branch merged, else hold.
- A pipe-form ask's recommendation names an option when exactly one option
  starts with the recommendation's first word (N3.4-a: "split" -> b); otherwise
  none is preselected.
- A blocker with several open asks: only its last open ask's options carry
  unpark (and rework); earlier asks only record. An ask counts as decided when
  the epic holds its record line with a non-hold option, posted after the
  session parked.
- The list is a server-side read (worker thread), not a `fleet` child, so a
  page load does not run a fleet command (existing e2e specs assert the exact
  fleet commands run). Preview and Apply are `fleet` children.
- Apply is enabled only after a successful Preview of the same option and note.
- raise = maxEscalations + 1; the config step refuses if the file's value
  changed since the plan was made.
- `fleet unblock apply` takes the cycle lock (exit 79 when held), like `fleet stop`.

## Command results (at 2b6815762677c2bd49ce37ae493465533106d630, before this HANDOFF commit; no code changed after)

```
$ FLEET_TEST_SH_NESTED=1 bash scripts/test.sh          # from the worktree root
PASS  plugins/fleet/tests/unblock-parse.test.sh  --- 37 checks, 0 failed
PASS  plugins/fleet/tests/unblock.test.sh  --- 92 checks, 0 failed
SKIP  ui: nested scripts/test.sh run; the outer run covers plugins/fleet/ui
ALL PASS                                                   (exit 0)

$ cd plugins/fleet/ui && npx eslint .                      # exit 0, no output
$ npx vitest run --maxWorkers=4
 Test Files  29 passed (29)
      Tests  239 passed (239)
$ FLEET_UI_OUT=<tmp> npm run build
✓ built in 237ms
$ npx playwright test --workers=2
  91 passed (45.5s)                                        (includes e2e/unblock.spec.js)
```
