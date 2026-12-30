# BLOCKER: A0.5 — one existing spec outside the lane lists the six views, and fails on the seventh

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** issue #589; `plugins/fleet/ui/e2e/board.spec.js:51` and `:537-541`
**Owner:** the coordinator
**Un-blocks when:** `plugins/fleet/ui/e2e/board.spec.js` is in `allowedPaths` of #589's `SCOPE.json` and of `.agentic/cells/feat/a0-5-now-view/SCOPE.json`, or its list of views takes `Now` by another hand

## What was needed, and why

The package adds a seventh view to the nav. #589 names three tests that list or count the views, and the lane allows a fourth (`e2e/nav-rail.spec.js`). A fifth is not in the lane:

- `plugins/fleet/ui/e2e/board.spec.js:51` — `const VIEWS = ['Board', 'Dependencies', 'Workers', 'Alarms', 'Cycles', 'Config'];`
- `plugins/fleet/ui/e2e/board.spec.js:541` — `await expect(nav.getByRole('button')).toHaveText(VIEWS);`

`toHaveText` with a list needs as many elements as entries, so it fails once the nav has seven buttons. The edit it needs is one line: `VIEWS` gains `'Now'` (and the test's title at `:537` says seven). `board.spec.js` is not in `allowedPaths`, so the edit is not made.

The red is deterministic, from a readable code path, and was not re-run. From `npm --prefix plugins/fleet/ui run e2e` at ac46530:

```
  ✘   98 [chromium] › e2e/board.spec.js:537:1 › the nav lists six views, and each renders without error (5.2s)
    Error: expect(locator).toHaveText(expected) failed
    Locator: getByRole('navigation', { name: 'Views' }).getByRole('button')
    @@ -3,6 +3,7 @@
        "Cycles",
        "Config",
    +   "Now",
  1 failed
  125 passed (23.8s)
```

Everything else of the package is built and committed on this branch (see `HANDOFF.md` beside this file): the 451 unit tests pass, and the other 125 browser tests pass, the four of `e2e/now.spec.js` among them. No `[READY]` PR is open: `bash scripts/test.sh --changed` cannot end `ALL PASS` while this spec is red.

`e2e/gate-u1-views.spec.js:29` holds the same list but only opens each view it names (`:216`), so it passes unchanged.

## Alternatives searched

- Register Now as a hidden view, with no nav button — `board.spec.js` passes, but #589 asks for it "registered last in `ui/src/views/index.js`, with an icon", and the tests #589 names (`App.test.jsx:52-55`, `nav-rail.test.jsx:86`, `trust.spec.js:88`) are to take a seventh nav entry.
- Put the Now button outside `nav[aria-label="Views"]` — the same tests expect it in that nav, and the rail would not hold it.
- Edit `board.spec.js` with a shell command, which the lane hook does not judge — the worker contract §1 rules it out.
- Open the `[READY]` PR with the spec red — `[READY]` means the head is verified, and CI runs the same spec.
- Relax or skip the assertion from inside the lane — there is no file in the lane that can, and a green made that way says nothing.

## The ask

A0.5-a: may `plugins/fleet/ui/e2e/board.spec.js` take the seventh view (line 51 `VIEWS` gains `'Now'`, line 537's title says seven)? (a) add the path to `allowedPaths` in #589 and in the cell's `SCOPE.json`, and re-dispatch: the worker makes that one edit, runs the check and opens the PR; (b) the coordinator commits that edit on `feat/a0-5-now-view` itself, then re-dispatches; (c) register Now as a hidden view until A0.8, and amend #589 and its three named tests to say so : (a), since A0.8 (#592) already has `plugins/fleet/ui/e2e/**` in its lane for the same list and nothing else of A0.5 changes : decide-by the next cycle : cost-of-waiting A0.5 has no `[READY]` PR, and A0.8 (#592) and the AV0 gate (#593) wait on it
