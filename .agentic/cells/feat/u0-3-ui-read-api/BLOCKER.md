# BLOCKER: U0.3 — `bash scripts/test.sh` cannot pass on this darwin host; the red is in `scripts/**`, outside the lane

**Bucket:** blocked on a decision
**Kind:** human-decision
**Reference:** #273 (U0.3); `scripts/check-secrets.sh:31,60-68`; `scripts/tests/check-secrets.test.sh`, `scripts/tests/gate-h-hardening.test.sh`, `scripts/tests/v0-gate.test.sh`
**Owner:** the coordinator
**Un-blocks when:** the coordinator records on #273 which host's `bash scripts/test.sh` run may stand as U0.3's VERIFIED stamp (option A), or a change merged on `development` makes those three tests pass on darwin (option B).

## What was needed, and why

The package work is done and committed on `feat/u0-3-ui-read-api`. Contract §6 requires every `checks[]` command to pass before `[READY]`. The check here is `test: bash scripts/test.sh`. On this host (Darwin arm64) the full run ends `FAILED`, with three reds:

```
FAIL  scripts/tests/check-secrets.test.sh  --- 20 checks, 4 failed
FAIL  scripts/tests/gate-h-hardening.test.sh  --- 27 checks, 3 failed
FAIL  scripts/tests/v0-gate.test.sh  --- 11 checks, 2 failed
```

Every other step passes. That includes `ui-read-api.test.sh` (69 checks, 0 failed), `ui-server.test.sh` (105 checks, 0 failed), every other fixture test, ui ci/browsers/lint/test/build/e2e (the e2e runs on the new fixture server), and all four eval tests.

The three reds share one cause, and it is deterministic. The tests hand `scripts/check-secrets.sh` the pinned `gitleaks_8.30.1_linux_x64.tar.gz` through `GITLEAKS_ARCHIVE`. That path skips the script's host check at `check-secrets.sh:67-68`, so the script runs a Linux x86-64 binary:

```
check-secrets.sh: line 93: .../gitleaks: cannot execute binary file: Exec format error
FAIL  gitleaks exited 126
```

`v0-gate.test.sh` fails only because it runs `scripts/test.sh` nested in a clean copy, which hits the same two tests. This branch changes nothing under `scripts/` (`git diff --stat development...HEAD`), so the red does not come from U0.3. `scripts/**` is in this lane's `forbiddenPaths`.

## Alternatives searched

- **Fix the tests to skip or select a darwin archive.** That needs edits under `scripts/**`, which is forbidden here. It is also a change to the secret-scan gate, which is not this package's decision.
- **Run the check on a Linux host from this session.** No Linux host or container is available here. A CI run on the PR is a Linux run, but it is not a run I made in the worktree, and contract §6 says to run the checks, not infer them.
- **Stamp the run anyway, quoting the failures.** A `[READY]` with a failing check misstates the evidence, and the coordinator's sync parses the stamp as clearance.
- **Re-run.** This is a deterministic red (the same shape twice, in two full runs at this head). §5 allows zero re-runs.

## The ask

U0.3-B2: Which `bash scripts/test.sh` run clears U0.3? Options:
(A) Accept a Linux run at this head, such as the PR's CI or a coordinator run on Linux, as the VERIFIED stamp, with the darwin run's other results quoted as supporting evidence.
(B) Cut a package that makes `check-secrets.test.sh` and `gate-h-hardening.test.sh` choose or skip the gitleaks archive by host, and hold U0.3 until it merges.

: Recommend (A) now and (B) as a follow-up. The red is host-specific and outside U0.3. Every check that touches U0.3's paths passes here.

: decide-by the next coordinator cycle

: cost-of-waiting: U0.3 is not marked `[READY]`, and every Phase 1 UI package that depends on the read API and `fixtures/ui/` waits on it.
