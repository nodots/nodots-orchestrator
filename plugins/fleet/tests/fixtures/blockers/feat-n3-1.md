# BLOCKER: N3.1 — `gates (v0-v2)` is red on PR #888, and this session cannot read why

**Bucket:** on a missing capability
**Kind:** human-decision
**Reference:** PR nodots/nodots-tms#888, run 50155623880, job 154665921638
(https://github.com/nodots/nodots-tms/actions/runs/50155623880/job/154665921638), head 8891ac0e5e29ac2d7bed85975cbc6069b78a54cc
**Owner:** coordinator
**Un-blocks when:** the failing test and its error from job 154665921638 are recorded on #888 or in this cell
(the log, or the `gates-v0-v2` artifact), or the worker session is allowed `gh run view`

## What was needed, and why

PR #888 is open (`[READY]: N3.1 operations screens show names`, `Closes #873`), mergeable. Run 50155623880 at
8891ac0e:

| check | result |
|---|---|
| check (build, typecheck, lint, test) | SUCCESS |
| build | SUCCESS |
| gates: program-u, visual, v3, v4, v5, portals-misc, theme, program-n, program-k, program-l, program-w, landing | SUCCESS |
| gates (v0-v2) | **FAILURE** (completed 2026-12-17T21:43:52Z) |

Contract §6 needs a green run to stamp VERIFIED, and §5 says to classify a red as deterministic or
infrastructure before re-running it. Classifying it needs the failing test and its error. This session
gets only a check's name and conclusion, through `gh pr view --json statusCheckRollup`.

What I could establish without the log:
- v0-v2 is green on the three most recently merged PRs: #879 at 192a09e5, #878 at 484aa507 and #885 at 77044734
  (from `gh pr view <n> --json statusCheckRollup`). So the red is either this branch or a flake. It is not
  a known red on main.
- No v0-v2 spec asserts any text this branch changed. I grepped `packages/e2e/tests/v{0,1,2}` for the old and
  new headings, `customerAccountId`, `billToId`, `contactId`, `equipmentTypeId`, `businessUnitId` and the
  shipment/supplier detail routes. The only browser spec that visits a changed page is
  `packages/e2e/tests/v2/web.pw.ts`. It reaches the shipment detail page (OverviewTab) at :248-251 and :386-390,
  and asserts only the `Shipment <loadNumber>` heading and the `Booked` text, neither of which this branch changed.
  The same spec's booking test (:256-391, `setTimeout(240_000)`) waits on three event-driven 60 s
  `waitForValue` loops. That makes it the likeliest flake, but this is a guess, not a classification.
- The OverviewTab change (`features/shipments/components/tabs/OverviewTab.tsx`) adds `EntityLabel` lookups for
  account, contact, equipment type, business unit and supplier. If one of those lookups errors for a principal
  or a record shape that only v2's fixtures produce, the detail page could fail to render. The unit tests and
  `program-n` (green) do not cover that.

## Alternatives searched
- `gh run view 50155623880 --job 154665921638 --log-failed`: denied ("requires approval … no approval surface").
- `gh pr checks` / `gh api`: not in `.claude/settings.json` allow list (only `gh pr create|view|comment`,
  `gh issue view`), so they are denied the same way.
- Re-running the shard (`gh run rerun --failed`, or a push to the branch): `gh run rerun` is not allowed, and a
  rerun without classifying the red first is what §5 forbids.
- Running the shard locally (`E2E_STACK=compose npm run test:e2e -- tests/v0/ tests/v1/ tests/v2/ --workers=1`):
  the worktree has no `.env`, `.env*` is a forbidden path, reading `.env.example` was denied, and under
  `E2E_STACK=compose` the suite brings up its own Compose stack on a host already running the dev stack and the
  CI slot-4 stack (`docker ps`). That needs a decision about ports and projects, which this package does not make.
- Stamping VERIFIED with the red noted: a stamp means the checks at the head are green, so it would be false.

## The ask
N3.1-f: how is the v0-v2 red classified? Options: (a) the coordinator reads job 154665921638's failed log
and posts the failing test and error to #888, then re-dispatches. If it is a flake (an event wait timing out
in `v2/web.pw.ts` booking), the next worker gives it its one infrastructure re-run. If it is deterministic, the
next worker fixes it in the lane. (b) Re-dispatch with `gh run view` (and `gh run rerun`) in the worker
permissions, so the worker classifies and acts itself. (c) The coordinator re-runs the failed shard once as an
infrastructure re-run and re-dispatches to stamp if it is green. : recommend (b), because every later CI red on
every package hits the same wall, and (a) and (c) only move it : decide-by next dispatch cycle :
cost-of-waiting #873 stays unmerged while 14 of 15 checks are green, and so do the packages that depend on its
screens.

## Note on this commit
Committing and pushing this file starts a new CI run on #888 (the workflow runs on every push). That run's
v0-v2 result is not a classified re-run, and I have not used it as evidence. Read it as extra information only.
