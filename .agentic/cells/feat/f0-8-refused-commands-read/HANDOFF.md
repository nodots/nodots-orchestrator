# HANDOFF: F0.8 — Refused commands recorded at reap (#494)

## Done

- `plugins/fleet/src/reap.js`
  - `ruleMatches(rule, tool, command)`: bare tool name, `Bash(<prefix> *)`,
    `Bash(<prefix>:*)` (both match the prefix alone or the prefix plus a space
    and more, so `Bash(ps *)` does not match `psql`), `Bash(<exact>)`.
  - `refusalRule(tool, command)`: `Bash(<two words> *)`, `Bash(<word>)`, or
    the bare tool name.
  - `readRefused(logPath, fromByte)`: reads the log from `fromByte`, takes the
    last line that parses as JSON with `type: "result"`, and maps its
    `permission_denials` to `[{ tool, command, rule }]`, a repeated refusal
    once. `null` when the run wrote no result line.
  - `reap()` sets `session.refused` for a dead session when the run wrote a
    result line. `fromByte` is the same offset `runBytes` uses: the log size
    at this attempt's last vanishing, so a same-attempt relaunch reads only its
    own bytes. No result line: `session.refused` stays unset, outcome as before.
- `plugins/fleet/tests/stubs/claude.sh`: `CLAUDE_STUB_DENY_<PACKAGE>` (Bash
  commands, one per line) adds `permission_denials` to the result; under
  `--output-format stream-json` each refusal is first streamed as its
  `tool_use` and error `tool_result`.
- `plugins/fleet/tests/refused-read.test.sh`: 34 checks; it failed 29 of 34
  before the change, passes all after.
- Existing suites pass unchanged: reap (35), vanished (37), parked-after-pr
  (30), relay-idle-exit (44).

## Deviation: the denial fixture is derived, not recorded

The package asks for one real refusal recorded from `claude -p` into
`tests/fixtures/refused-commands/real-denial.ndjson`. This worker session
could not run `claude` (its permission rules refused it), so
`derived-denial.ndjson` is the real `result` line from
`fixtures/worker-tty/real-2.1.353.ndjson` with one entry put into its empty
`permission_denials`, in the documented `{ tool_name, tool_use_id,
tool_input }` shape. `fixtures/refused-commands/README.md` says so and gives
the command to record the real one.

## Next

- Record a real denial (README has the command), save it as
  `real-denial.ndjson`, point test F at it, and check the stub's shape against
  it, including the stream-json `tool_result` text.
- F0.9 (#490) acts on `session.refused`, using `ruleMatches`.

## Plan check

Package issue still matches: no

#494 not yet updated: the worker session's `gh issue comment 494` was refused
by its permission rules. What changed, for the coordinator to put on #494: the
denial fixture is `derived-denial.ndjson`, derived from the recorded 2.1.353
result line, not `real-denial.ndjson` recorded from a real refusal; recording
it is outstanding. The PR body carries the same note.
