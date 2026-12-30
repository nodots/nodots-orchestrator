# HANDOFF: J0.1 — journal module

Package issue: #546. Branch: `feat/j0-1-journal`.

## Done

- `plugins/fleet/src/journal.js`: `append`, `read`, `TYPES` (also exports
  `FIELDS`, `MAX_LINE_BYTES`, `FILE_NAME`). CommonJS, `fs` and `path` only.
  The header documents the event shape and the append-only rule.
- `plugins/fleet/tests/journal.test.sh`: 51 checks. Committed first and red
  (49 of 51 failed with the module absent), then green with the module.
- No caller is written. `cycle.js`, `unblock.js` and the routes are untouched.

## Choices the issue left open

Each is in the module header or the function comment, and has a test.

- The 8192-byte limit counts the JSON text of the line, without its newline.
  A line of exactly 8192 bytes is written; 8193 is refused.
- A field outside the shape is refused (`EUSAGE`), not dropped.
- An `at` the caller sets is kept as given; one that is not a date is refused.
- All refusals carry `code: 'EUSAGE'` and happen before the directory or the
  file is made.
- An append to a file that does not end in a newline writes `\n` before its
  line, in the same single write. Two writers that both see the torn end
  leave one blank line; `read` ignores blank lines and does not count them.
- `read`: `since` is inclusive and takes an ISO string or a `Date`; `issue`
  compares as a string, so `7` and `'7'` match; `limit` applies after the
  other filters; `limit: 0` returns none. A `since` that is no date and a
  `limit` that is no non-negative integer throw `EUSAGE`.
- A line that parses as JSON but is not an object (`7`, `[1]`, `null`) is
  counted in `skipped`, as a line that is not JSON is.
- The file is set to 0600 on each append, also when it was found wider (the
  precedent is `src/ui/actions.js:48-55`).

## Next

- J0.7 writes to the journal; J0.8 and J0.9 read it. They call
  `append(stateDir, event)` and `read(stateDir, opts)` as exported here.
- A caller clips its `note` and `detail` before `append`: an oversize event
  throws.

## Plan check

Package issue still matches: yes
