# BLOCKER: U0.2 — `bash scripts/test.sh` cannot pass on this host: the pinned gitleaks binary is linux_x64

**Bucket:** on a missing capability
**Kind:** human-decision
**Reference:** `scripts/check-secrets.sh:31` (`PINNED_ARCHIVE="gitleaks_${PINNED_VERSION}_linux_x64.tar.gz"`); PR for #272
**Owner:** coordinator
**Un-blocks when:** `bash scripts/test.sh` ends `ALL PASS` at the PR head on a host that can execute the pinned binary (Linux x64, for example CI), or the coordinator accepts the two environmental reds below for this package.

## What was needed, and why

The worker contract §6.2 requires every `checks[]` command to pass in the worktree before `[READY]`. The work is done: `plugins/fleet/tests/ui-server.test.sh` passes 57 of 57 checks at the head, and so does every other fleet test. `bash scripts/test.sh` on this host (Darwin arm64) has two red files, and both come from one cause outside this package:

```
FAIL  scripts/tests/check-secrets.test.sh  --- 20 checks, 4 failed
FAIL  scripts/tests/gate-h-hardening.test.sh  --- 27 checks, 3 failed
  ... scripts/check-secrets.sh: line 93: .../gitleaks: cannot execute binary file: Exec format error
```

`scripts/check-secrets.sh` pins a `linux_x64` archive, which cannot execute on macOS. The red is deterministic, so it gets no re-run (§5), and it does not depend on the tree under test. The fix would go under `scripts/**`, and `SCOPE.json` forbids that path for this package.

## Alternatives searched
- Fix `scripts/check-secrets.sh` to pick a per-host archive — `scripts/**` is in `forbiddenPaths`; widening the lane is a coordinator decision.
- Set `GITLEAKS_ARCHIVE` to a darwin archive — the script verifies the pinned linux_x64 SHA-256, so any other archive is a checksum mismatch by design.
- Run on a Linux host — none is reachable from this session. The repo's CI runs on Linux, so its run of `bash scripts/test.sh` on the PR is the nearest substitute.
- Stamp `[READY]` anyway — that would claim a green check that this host never produced (§4: "should now work" is not a status).

## The ask
U0.2-1: accept the PR for #272 with these two reds? Options: (a) accept the CI (Linux) run of `bash scripts/test.sh` at the head as the check, and retitle the PR `[READY]`; (b) open a package that makes `scripts/check-secrets.sh` work on darwin-arm64, then re-run here. : recommend (a) now, and (b) as a follow-up. : decide-by the CI run on the PR head finishing : cost-of-waiting U0.2 is unmerged, which holds every later fleet-ui package that adds routes to this server.
