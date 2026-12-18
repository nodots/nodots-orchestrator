# BLOCKER: N3.4 — both dependencies (N3.0 #872, row actions #871) are unmerged; the branch was cut from main without them

**Bucket:** blocked on a merge
**Kind:** tracked-task
**Reference:** issue #876; N3.0 issue #872 / PR #878 (branch `feat/n3-0-label-types`, itself under BLOCKER); PR #871 (branch `feat/row-actions`)
**Owner:** coordinator (nodots)
**Un-blocks when:** `origin/feat/n3-0-label-types` and `origin/feat/row-actions` are merged to `main`, and this branch is re-cut (or rebased) on that `main`

## What was needed, and why

`SCOPE.json` declares `dependsOn: ["feat/n3-0-label-types", "feat/row-actions"]`, and the package issue
says "cut this branch after #871 merges". This branch is `main` (0ad1fa3c) plus the scope commit 308a255b;
neither dependency is in it, and neither is on `main`:

- **N3.0 (label types).** The rti.conditions Scope location needs the `legal-entity`, `business-unit` and
  `party` label types. `packages/contracts/src/labels/schemas.ts:11-32` (`LabelType`) has none of them;
  they arrive with `origin/feat/n3-0-label-types` (commit 23b7991a "N3.0: label types equipment-type,
  business-unit, legal-entity, party"). That branch carries
  `.agentic/cells/feat/n3-0-label-types/BLOCKER.md` (asks N3.0-c/d/e), whose cost-of-waiting line reads
  "N3.1 (#873), N3.3 (#875), N3.4 (#876) cannot start". `packages/contracts/**` is forbidden in this lane,
  so the types cannot be added here.
- **#871 (row actions).** `origin/feat/row-actions` (head 4239a098, a18881df "actionsColumn: one Actions
  column for every DataTable; Exceptions and Unmatched use it") rewrites
  `packages/web/src/features/board/pages/ExceptionsPage.tsx`. The assignment cell this package must change
  is at `ExceptionsPage.tsx:360-366` on this tree (`user: item.assignment.userId`). Editing it before #871
  lands guarantees a conflict in the file the issue says to touch only after the rewrite.

The acceptance criteria require all eight locations removed from `uuid-inventory.json` and the walk
passing, so a `[READY]` PR is not reachable from this base.

No code was changed.

## Alternatives searched

- Add `legal-entity`, `business-unit`, `party` to `LabelType` and the API resolver here — `packages/contracts/**` and `packages/api/**` are in `forbiddenPaths`.
- Merge `origin/feat/n3-0-label-types` into this branch — it is unreviewed, carries its own open BLOCKER (visual baselines, program-k red), and would put N3.0's diff into N3.4's PR outside this lane.
- Merge `origin/feat/row-actions` into this branch — same objection: an unmerged PR's diff (including `package.json`, forbidden here, per commit 4239a098) would ship in N3.4's PR.
- Ship the six locations that need neither dependency (documents, confirmation queue, intake draft heading and paragraphs, grants, parameter Value renderer) now and leave exceptions and rti.conditions — diverges from the package (acceptance needs all eight; the issue says to cut after #871), so it is a coordinator decision, offered below.

## The ask

N3.4-a: How does N3.4 proceed? (options: wait for #878 and #871 to merge, then re-cut this branch from `main` and relaunch | split N3.4 now into N3.4a — the six independent locations, launchable today — and N3.4b — exceptions assignment and rti.conditions scope, after #871 and N3.0 merge | relaunch on a branch based on both dependency branches, accepting a stacked PR) : split into N3.4a/N3.4b, since six of eight locations need neither dependency and N3.0 is itself blocked on a capability decision : decide-by the next N3.4 dispatch : cost-of-waiting all eight walk locations stay `pending` in `uuid-inventory.json`, and VN3 (#877) cannot start.
