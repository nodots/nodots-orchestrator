# BLOCKER: VN3 — the gate runs against main after N3.0–N3.4 merge, and none of them has merged

**Bucket:** blocked on a merge
**Kind:** tracked-task
**Reference:** #872 (N3.0), #873 (N3.1), #874 (N3.2), #875 (N3.3), #876 (N3.4); branches `feat/n3-0-label-types` … `feat/n3-4-queues-admin-names`
**Owner:** coordinator (nodots); the N3.x workers
**Un-blocks when:** all five `feat/n3-*` branches are merged into `origin/main` and `grep -c '"pending"' packages/e2e/tests/program-n/uuid-inventory.json` on main prints `0`

## What was needed, and why

Issue #877 says the gate "proves both against `main` after N3.0 to N3.4 merge",
and its first acceptance criterion is that `uuid-inventory-empty.test.ts`
**passes on main**. State observed on 2026-12-06 (after `git fetch origin`):

- `origin/main` head is `0ad1fa3c` (Merge PR #883). `git branch -r --merged origin/main | grep n3-`
  prints nothing: none of the five dependency branches is merged.
- `origin/feat/n3-0-label-types` head is `db524d6c` "N3.0: blocker — baselines need a
  stack-capable session; program-k red is the fake.ts insurance time bomb". N3.0
  itself is stopped on its own `BLOCKER.md` (bucket: on a missing capability).
- `origin/feat/n3-1-operations-names` holds only `144cc843 N3.1: scope` beyond main.
- `packages/e2e/tests/program-n/uuid-inventory.json` on main has **35** entries with
  `"kind": "pending"` (first is `staff /accounts/:accountId › Details (link)`, line 2–7).

So the ratchet test would fail on main, and the two fresh-database walks would
report 35 locations, not 0. Neither acceptance criterion can be met yet, and
committing a test that is red on main would break `npm test` for every package.

## Alternatives searched

- Write the test now and commit it — it fails on main (35 pending entries), turning
  `npm test` red for everyone; relaxing it to pass would defeat the gate.
- Write the test now with an allow-list of the current 35 entries — that is a
  baseline, not the "no pending entry" gate #877 asks for; also a design change the
  package does not answer.
- Run the gate against a local merge of the five `feat/n3-*` branches — they hold
  no finished work yet (N3.0 blocked, N3.1 scope-only), so the result would be the
  same 35 locations and would not prove anything about main.
- Edit the inventory to drop pending entries — `packages/e2e/tests/program-n/**` is
  in `forbiddenPaths`, and the entries are real until the screens are fixed.
- The existing `packages/e2e/support/ui/uuid-inventory-gate.test.ts:11` covers
  new/stale-location negative controls for `compareInventory`, not the
  "no pending entry" condition, so it does not already satisfy the gate.

## The ask

VN3-1: Re-dispatch VN3 once N3.0–N3.4 are merged, or re-cut it? Options:
(a) hold VN3 until the five merges land; (b) land the ratchet test now as a
pending-count ceiling that only goes down (needs the issue rewritten) :
recommend (a) — the gate is defined as a post-merge check : decide-by N3.4 merge :
cost-of-waiting nothing stalls besides closing #721 and the epic #738, which are
already waiting on N3.x.

Note for the operator: this session could not run some read-only `gh` commands
(non-interactive permission denial), so dependency state was read from git
branches, not issue states.
