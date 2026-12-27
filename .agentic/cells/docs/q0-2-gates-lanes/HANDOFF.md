# HANDOFF: Q0.2 — gates and lanes (#529)

## Done

- `references/gate.md`: new §What a gate adds to the suite with three rules:
  extend the existing suite that covers the seam before adding one; assert the
  phase's behaviors, not a golden of shared output; a golden only for output no
  later package changes, with the gate naming the output, the reason and the
  readers. The template's "Scope of work" line (was `gate.md:48`, "the test to
  write") now asks for the suite to extend and the behaviors asserted.
- `references/scope-design.md`: §Design check gains the pinned-output step with
  the `grep` it runs; §Failure patterns gains "A test that pins the output
  outside the lane", citing #510, #511 and #512 by issue number only.

Evidence checked at the source: `plugins/fleet/tests/gate-u0-server.test.sh:134-139`
(byte-equal `cmp` against `fixtures/uv0/packages.expected.json`) and
`plugins/fleet/tests/ui-read-api.test.sh:184-189` (exact joined alarm sets). The
issue's `tests/ui-read-api.test.sh` path is under `plugins/fleet/`.

## Checks

`bash scripts/test.sh --changed` ended `ALL PASS` locally (docs only, no test
maps to the changed files). CI on the PR is the evidence for the stamp.

## Next

Wait for CI on the PR, then stamp `VERIFIED:` against the run.

## Plan check

Package issue still matches: yes
