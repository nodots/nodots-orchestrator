# BLOCKER: N3.0 — `npm test` red on web-test timeouts, and visual red on customer invoices; neither in files this diff touches

**Bucket:** on a decision
**Kind:** human-decision
**Reference:** PR #878 at 6ba5710b; CI run 47696585261 (job `check`, 146230834569); green `check` at c6e5badc in run 47690694109
**Owner:** coordinator (nodots)
**Un-blocks when:** the coordinator records N3.0-h on #872 (re-run `check` on an idle runner, accept run 47690694109's `check` as the test evidence, or fix the web-test timeouts on main) and N3.0-i (the `portal-customer-invoices` visual red)

## What was needed, and why

Done this attempt: main merged (d95d58d6, conflict-free; it brought only `packages/integrations/src/carrier-monitoring/fake{,.test}.ts`), N3.0-g and N3.0-e closed, HANDOFF.md written (6ba5710b).

Checks at 6ba5710b, run in the worktree:

| check | command | result |
| --- | --- | --- |
| lint | `NODE_OPTIONS=--max-old-space-size=6144 npm run lint` | pass: eslint clean, `All matched files use Prettier code style!` |
| typecheck | `npm run typecheck` | pass |
| build | `npm run build` | pass, `✓ built in 43.95s` |
| test | `npm run test -- --maxWorkers=2` | **red**: `Test Files 6 failed \| 410 passed \| 164 skipped (580)`, `Tests 6 failed \| 3754 passed \| 2063 skipped (5823)` |

The earlier run at d95d58d6 (`--maxWorkers=4`) was red the same way: 3 failed. HoldChip, ChargesTab and WarningsPanel failed in both runs. Those three files re-run alone: `Tests 14 passed (14)`. Load average during the runs was 17–24.

CI run 47696585261 at 6ba5710b: build, gates program-k/l/n/w, portals-misc, v3, v4, v5 and theme are green (program-k is fixed by #884). `check` is **red** in "Unit tests, full": 5 s timeouts in PreferenceMatrix, Invoices, ExceptionsPage (×2), BoardPage, BookingPage (×3, plus one `Unable to find role="option" … /Nina North/`) and the customer portal's webhooks. None of these is a file the local runs failed on. The run completed with v0-v2, program-u and landing green and **gates (visual) red**: `1 failed | 7 passed`. The four `booking-shipments-shipmentId` baselines from 418a9ec4 now pass. The one failure is `customer-portal/desktop-light/portal-customer-invoices-playwright-noble.png` at `visual.pw.ts:264`, `2847 pixels (ratio 0.01 of all image pixels) are different`.

That screen also failed in run 47690694109 (c6e5badc), alongside `compliance-evaluations-supplierId`, which now passes after the main merge. The diff has no invoice or customer-portal code: `git diff --stat origin/main...HEAD` lists only `modules/labels/{readers,registry}.ts`, `waterfall.ts`, `rank.ts` (one line each), the labels test, the label enum in `contracts/src/labels/schemas.ts` and its `openapi.snapshot.json` entry, and two `uuid-inventory.json` removals. Whether main is red on this screen too cannot be decided from what I have. The coordinator's PR run 47691184645 skipped the gates, no push-to-main visual run was in `gh run list`, and the diff image is in the run's artifact, which I did not fetch. A small diff on one variant fits date-dependent content (invoice due or aging dates relative to today, as with `fake.ts`). The baseline is outside `allowedPaths` (only the four booking-shipments PNGs are in the lane).

Why this is not the diff:

- `git diff --name-only c6e5badc 6ba5710b` lists only the cell files, three baseline PNGs and main's `fake.ts`/`fake.test.ts`. `check` was **green** at c6e5badc (run 47690694109). The code under test is the same apart from `fake.ts`, which no web test imports.
- No failing file is in the diff (`git diff --name-only origin/main...HEAD` has no `packages/web/` path).
- The failing set changes from run to run (3 files, then 6, then 9 in CI) and every failure is a timeout or a `findBy*` miss. Those are signs of CPU starvation, not a code path.

Two independent reds of the same shape retire the flake hypothesis (§5), so this is deterministic in class. Its cause is the web-test timeout budget under load, which is outside the lane (`packages/web/**` and `.github/**` are forbidden) and outside what this package should change.

## Alternatives searched

- Re-run `npm test` locally until green — §5 forbids it after two identical reds; it would prove nothing.
- Raise `testTimeout` or cap workers in the vitest/CI config — `packages/web/**`, `.github/**` and config files are outside `allowedPaths`.
- Re-run the CI `check` job — that is the same re-run-until-green move; left to the coordinator as option (a) below, since only they can tell whether the runner is shared with worker load.
- Find out which runner `check` ran on — `gh api …/actions/jobs/146230834569` was denied in this session, and the job log was not available yet (`run … is still in progress`).
- Stamp anyway, citing CI — the stamp must quote a green local `npm test`; it is not green.

## The ask

N3.0-h: How should the test evidence for N3.0's stamp be produced? Options: (a) the coordinator re-runs `check` on 6ba5710b when the runners and this host are idle, then relaunches with the result; (b) accept `check` from run 47690694109 (c6e5badc, the same code under test) and the targeted local re-run as the test evidence, and the worker stamps with that recorded; (c) the coordinator fixes the web-test timeout budget on main (for example `testTimeout` in the web vitest config, or fewer parallel jobs per host), then the worker merges main and re-runs. Recommendation: (a) now, then (c) as its own package, since every package's `check` is exposed to this. Decide-by: the next coordinator cycle. Cost-of-waiting: N3.1 (#873), N3.3 (#875) and N3.4 (#876) stay unstarted.

N3.0-i: `gates (visual)` is red on `portal-customer-invoices` desktop-light (1% of pixels), a screen the diff does not reach, and it is outside the lane. Options: (a) the coordinator runs the visual gate on main; if it is red there, the baseline (or a date-dependent fixture) is fixed on main and this branch merges it; (b) widen the lane to that one PNG and the coordinator supplies it from a CI run, as with N3.0-f; (c) accept it as a pre-existing red for N3.0. Recommendation: (a), because a date-dependent screen will turn other branches red the same way. Decide-by: the next coordinator cycle. Cost-of-waiting: the same packages; PR #878 cannot be stamped until N3.0-h and N3.0-i are both decided.
