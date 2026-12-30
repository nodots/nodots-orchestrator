# HANDOFF: J0.2 — alarm catalog on the server (#547)

## Done

- `plugins/fleet/src/alarm-catalog.js` (new, CommonJS): `entryOf(code)` ->
  `{ code, kind, meaning, action, queue, scope, recommended, known }`, and
  `CODES`. 81 entries: the 79 of `plugins/fleet/ui/src/alarm-codes.js` with the
  same kind, meaning and action, plus `launch-tmux` and
  `launch-contract-unreadable`, written from `src/launch.js:654` and `:702`.
- `plugins/fleet/tests/alarm-catalog.test.sh` (new, 34 checks), written first:
  it failed 29 of 34 with the catalog absent and passes with it.
- No other file is changed. `ui/src/alarm-codes.js` is read as text by the
  test and not edited.

## How each field is set

- `queue`: false for `locked`, `wip-cap`, `no-movement`, `notice-failed`
  (`NOT_NOTICED`, `src/notify.js:27`, without `latched`).
- `scope`: from the `alarm()` calls. The test parses every
  `alarm('<code>', ...)` call under `src/*.js` and compares: a third argument
  is `package`, none is `fleet`, both is `either` (`notice-failed`,
  `decision-policy-failed`). Every `launch-<stage>` code is `package`
  (`src/cycle.js:739`).
- `recommended`: null for the five `DECISION_CODES` (`src/unblock.js:84`; the
  test reads the export); `hold` for the set the issue names; `ack` otherwise.

## Decisions a reader should know

- **`launch-ci-check-failed` is `hold`.** The issue's two lists overlap on it:
  `*-failed` (ack) and `launch-ci-*` (hold). The narrower, named family won.
  If ack was meant, remove it from `HOLD` in `src/alarm-catalog.js` and from
  the `HOLD` list in the test.
- **Five codes carry `recommended: null`, not four.** The issue's scope text
  says "the four decision codes"; its acceptance criterion and
  `DECISION_CODES` both name five (`latched` included). The criterion governs.
- A name in one of the catalog's sets (`HOLD`, `FLEET_SCOPED`, ...) with no
  entry throws at load, so a typo there cannot pass silently.
- `entryOf` of a non-string, or of an `Object.prototype` name such as
  `toString`, answers the generic `known: false` entry.

## Next

- J0.6 and J0.7 read the catalog: `require('./alarm-catalog')`.
- A new alarm code or launch stage in `src/` fails section A of the test until
  it has an entry; a text change in the UI table fails section B.

## Evidence

- `bash tests/alarm-catalog.test.sh` (from `plugins/fleet`): `34 checks, 0 failed`.
- `bash scripts/test.sh --changed` from the worktree root, before the push;
  CI runs the same on the PR.

## Plan check

Package issue still matches: yes
