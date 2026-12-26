# BLOCKER: G0.1 — the U0 gate's golden packages file is outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** scope
**Reference:** #510; `plugins/fleet/tests/gate-u0-server.test.sh:24,136`; `plugins/fleet/tests/fixtures/uv0/packages.expected.json`
**Owner:** the coordinator (the package's lane, SCOPE.json and issue #510)
**Un-blocks when:** `plugins/fleet/tests/fixtures/uv0/packages.expected.json` is added to the package's `allowedPaths` (issue and SCOPE.json), or the coordinator decides another way to handle the golden file

## What was needed, and why

The package adds `lastActivity` to every row of `GET /api/fleets/:id/packages`, as #510 asks.
`gate-u0-server.test.sh` check 3 requires that answer, on the ui fixture, to be byte-equal to
`tests/fixtures/uv0/packages.expected.json`. Any new row field changes that answer, even
`lastActivity: null`, so the check fails. `bash scripts/test.sh --changed` on this branch:

```
FAIL  plugins/fleet/tests/gate-u0-server.test.sh  --- 34 checks, 1 failed
        FAIL  3: /api/fleets/fleet/packages is byte-equal to fixtures/uv0/packages.expected.json
              30a31,35
      >    "lastActivity": {
      >     "kind": "pr",
      >     "text": "PR #101 merged",
      >     "at": "2026-11-21T12:00:00Z"
      >    },
      ...
FAILED
```

Every other selected suite passes, among them `ui-last-activity` (20 checks), `gitea` (51),
`ui-read-api` (89), `ui-peers` (96) and `ui-drop` (93). The diff adds only the
`lastActivity` lines.

The fix is to regenerate the golden file with the new field (the fixture's answer, which
the new test already pins). That file is not in `allowedPaths`.

## Alternatives searched

- Leave `lastActivity` off the ui fixture (no `activity.json`). This fails too: rows still gain
  `"lastActivity": null`, and #510 asks for the ui fixture to carry `lastActivity` on its open packages.
- Leave the field off the row when it is null. The golden still differs for rows that have activity,
  and #510 asks for `null`, not an absent key.
- Change `gate-u0-server.test.sh` to ignore the field. The file is outside `allowedPaths`, and
  weakening a gate check is worse than the red.

## The ask

G0.1-golden: May G0.1 update `plugins/fleet/tests/fixtures/uv0/packages.expected.json` with the new
`lastActivity` field? Options: (a) add that path to the lane (issue #510 and SCOPE.json) so the worker
regenerates it in this PR; (b) the coordinator updates the golden in a follow-up commit on this branch;
(c) split the golden update into its own package. : recommend (a), a regenerated golden
with only the `lastActivity` lines added : decide-by the next coordinator cycle : cost-of-waiting
G0.1 cannot go [READY], and the wave-2 Board packages that read `lastActivity` wait on it.
