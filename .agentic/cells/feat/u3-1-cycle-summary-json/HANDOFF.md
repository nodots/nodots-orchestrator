# HANDOFF: U3.1 — each cycle's epic comment carries a machine-readable summary

## Done

- `plugins/fleet/src/report.js`: `post()` now sends `render(report)` followed by one
  `<!-- fleet-cycle-summary: {json} -->` line. `summaryBlock()` builds it from
  `cycleId`, `at`, `outcome`, `counts`, `streak`, `latched` (null when unlatched),
  `alarms` as `{code, issue}` (issue null when absent; the detail text is left out),
  and `launched` rows as the report carries them.
- Cap: if the comment is over 8192 bytes, `launched` is dropped and `truncated: true`
  is set.
- `<` and `>` in the JSON are escaped as `<` / `>`, so a value holding `-->`
  cannot close the HTML comment early. `JSON.parse` reads the escapes back as the
  original characters.
- `render()` is untouched, so `verify-stage.test.sh`'s byte pin holds. The repost marker
  check is unchanged, and the summary prefix `fleet-cycle-summary:` does not match
  `fleet-cycle:<id>`.
- `plugins/fleet/tests/report-summary.test.sh`: 11 checks. It failed 8 of 11 against the
  pre-change tree and passes 11 of 11 after the change.

## Open

- Once `launched` is dropped, the summary is bounded only by the number of alarms. A
  cycle with hundreds of alarms could still pass 8 KB. The package names no rule for
  that case, so none was invented.
- The new test file is mode 100644, the same as `report.test.sh`. `scripts/test.sh` runs
  it through `bash`.

## Plan check

Package issue still matches: yes
