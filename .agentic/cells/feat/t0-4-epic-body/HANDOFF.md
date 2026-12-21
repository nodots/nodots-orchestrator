# HANDOFF: T0.4 — epic-body.js (#464)

## Done

- `plugins/fleet/tests/epic-body.test.sh` (89 checks), committed before the module. Fixtures in
  `plugins/fleet/tests/fixtures/epic-body/`: `epic-445.md` (#445 at close, no markers),
  `epic-460.md` (#460, inline marker mentions plus both regions), `edge.md` (checklist
  look-alikes, markers with trailing whitespace, inline and indented markers), `config.json`
  (sentinel ntfy server, topic, uiUrl, tokenEnv). The CRLF case is generated in the test from
  `epic-460.md`, so git line-ending settings cannot change it.
- `plugins/fleet/src/epic-body.js`: `checkMerged`, `appendProgress`, `renderSettings`,
  `replaceSettings`, `apply`. Pure: no I/O, no clock.

## For T0.5 (the caller)

- `apply(body, { merged, progress, config })` returns `{ body, changes, notes }`. A fact left
  `undefined` is skipped, and its region is not checked or noted.
- `changes` entries: `{type:'check', issue}`, `{type:'progress', key}`,
  `{type:'progress-summary', dropped}`, `{type:'settings'}`. An empty list means no edit call.
- `notes`: `epic-region-missing:<name>`, `epic-region-invalid:<name>`.
- Throws (no fallback) on an `at` that is not a time, an empty key or one holding `·`, a
  merged entry that is not a positive integer, or settings text holding a marker line.
- If more than 199 new lines arrive in one call, the oldest new ones are folded into the summary
  and a re-apply with the same facts would append them again. `state.epicPending` is cleared
  after a successful edit (T-D5), so this does not arise in the cycle.

## Next

T0.5 wires `apply` into the cycle. This file is frozen after T0.4 (#460, Execution model).

## Plan check

Package issue still matches: yes
