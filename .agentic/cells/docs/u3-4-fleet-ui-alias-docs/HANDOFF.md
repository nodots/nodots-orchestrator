# HANDOFF: U3.4 — fleet ui alias; README, skill and developer guide (#290)

## Done

- `plugins/fleet/tests/ui-alias.test.sh` (new): 19 checks. Written first and run
  red against the pre-change tree (`fleet ui --help` fell through to fleet's
  usage, no `--peer`), then green after the change.
- `plugins/fleet/bin/fleet.js`: `fleet ui ...` spawns `bin/fleet-ui.js` with the
  arguments after `ui` unparsed, inheriting stdio, and exits with its status
  (`main()`, before `parse`). Header usage lists `fleet ui` (lines 25-26). The
  `usage()` slice now ends at line 27 so the exit-code block is printed whole
  and the stray trailing `/` is gone.
- `plugins/fleet/README.md`: new `## The fleet UI` section before `## Configuration`.
- `plugins/fleet/skills/fleet/SKILL.md`: new `## The fleet UI` section before `## Reading the report`.
- `docs/developer-guide.md`: `ui` row in the Commands table; new `### The UI`
  subsection under section 5 (npm ci, lint, unit tests, build, e2e, matching
  `scripts/test.sh` stage 6).

## Facts the docs rest on

- Alias: `plugins/fleet/bin/fleet.js` `main()`; usage block lines 4-27.
- UI binds 127.0.0.1, `--host` refused: `plugins/fleet/bin/fleet-ui.js` (`parse`).
- Token per start, bearer on `/api/`: `plugins/fleet/src/ui/server.js:211,236`.
- Actions `dry-run`, `cycle`, `resume`, `stop`: `plugins/fleet/src/ui/routes/actions.js:43`,
  `plugins/fleet/src/ui/routes/stop.js`.
- Peers read-only, actions 403: `plugins/fleet/src/ui/peers.js:221-230`, `plugins/fleet/src/ui/actions.js` header.
- Merge only for `autoMerge` targets: `plugins/fleet/src/cycle.js:370`.

## Plan check

Package issue still matches: no

Divergences from #290, to be settled by the coordinator:
1. The `--help` naming `--peer` check lives in the new `ui-alias.test.sh`, not
   "an existing usage test". The existing one, `ui-peers.test.sh`, is outside
   `allowedPaths`.
2. The issue's "never does: merge, unpark" is written as "never by itself". The
   UI's `cycle` action runs the ordinary cycle, which can merge an `autoMerge`
   target or unpark a session. A literal "never" would be false.
3. The issue body has not been edited. Edit it (or confirm the wording above) and
   record the change under this line.

## Not done / next

- `bash scripts/test.sh` full run: in progress at the time of writing. Stamp
  the PR with its real result; do not stamp from this note.
- PR: title `[READY]: U3.4 ...` against `u/integration`, body `Closes #290`.
- `VERIFIED:` stamp comment after the final push.
