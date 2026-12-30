# HANDOFF: J0.4 — a failed dispatch names its reason (#549, closes #540 on the server and CLI)

## Done

- `plugins/fleet/bin/fleet.js:252-264` (`fleet launch`):
  - `alarms` is the alarms for issue `n` plus every alarm with no issue (`latched`, `locked`, `pulls-failed`, ...).
  - Without `--apply`, when `state.latched` is set and the report has no `latched` alarm, one is added with the
    detail text of `src/cycle.js:368`. The state is read through `Store` after the cycle; a dry run does not save it.
  - Exit: a launch: 0; else an alarm for issue `n`: `EXIT.internal`; else the cycle's own exit (78, 79).
- `plugins/fleet/src/ui/routes/launch.js`: a run with no launch answers `reason`: the detail of the first alarm
  with no issue, else of the first alarm for the issue, else null. A run that launched has no `reason` key. The
  rest of the result, and the `ui-actions.jsonl` line, are unchanged.
- `plugins/fleet/tests/launch-latched.test.sh` (new, 21 checks): latched with and without `--apply`, a live cycle
  lock (79), an issue alarm with and without a fleet-wide alarm beside it (70), a launch beside `pulls-failed` (0).
- `plugins/fleet/tests/ui-launch.test.sh` (55 checks): the `reason` order through the stub fleet command, and the
  latched fixture fleet through the real `bin/fleet.js` (exit 78, `reason` is the latch detail).

## Tests first

- `launch-latched.test.sh` against the unchanged `fleet.js`: 9 of 21 checks failed (no `latched`, `locked` or
  `pulls-failed` alarm in the output). After the change: 0 failed.
- `ui-launch.test.sh` with the route answering the result as before: 5 of 55 failed (every `reason` check).
  After the change: 0 failed. The route change was written before its test, then taken out to see the test fail.

## Choices the issue leaves open

- A run that launched answers no `reason` key, not `reason: null`: the issue asks for it on a run with no launch.
- A run with no parsable report (the child crashed) answers `reason: null`; its exit and output tails say why.
- The dry run's exit on a latched fleet is not pinned by a test: the issue sets the dry run's alarm, not its exit.
  It is 0 when the dry run plans the launch, as before.
- The dry-run detail text is written a second time in `fleet.js`, since `cycle.js` is outside the lane. A change
  to the text in `src/cycle.js:368` must be made in `bin/fleet.js` too; `launch-latched.test.sh` section A fails
  if they differ.

## Next

- Showing `reason` in the Board is the Inbox program's; no UI file was edited.
- J0.10 follows on `bin/fleet.js`.

## Plan check

Package issue still matches: yes
