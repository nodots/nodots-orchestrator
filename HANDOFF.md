# HANDOFF: UW.2 — Unblock wizard: explain a locked apply; a hold option does not unpark (nodots/nodots-orchestrator#439)

Branch `fix/ui-unblock-wizard-lock-hold`, cut from development 5944f0f (contains #434).
Not pushed; no PR opened, nothing posted to GitHub.

## Done

- Hold options. `src/unblock.js` `HOLD_OPTION`: a parsed ask option whose text
  starts with `hold`, `wait` or `defer`, or starts with `keep` or `leave` and
  names the package `parked`, `blocked`, `held` or `on hold`, is a hold:
  `[record()]`, `hold: true`, no unpark, no rework, no manual step
  (`withManualSteps` skips holds). `decidedAfter`'s holds for an ask are Keep
  parked plus the ask's hold options, so a recorded hold leaves the ask listed.
  Hold labels are compared with trailing periods dropped, as `plan()` writes
  them. VN3-1 (a) "hold VN3 until the five merges land" is a hold; (b) unparks.
  N3.4-a (a) "wait for #878 and #871 to merge, then re-cut ..." is now a hold
  too (record only; it was record, manual, unpark, rework).
- The cycle lock. `src/store.js` `peekLock(maxAgeMs)`: what `lock()` would
  meet, read only (`{ held: false }` or `{ held: true, holder: { pid, host,
  startedAt }, reason }`); a lock `lock()` would take over as stale reads free.
  The staleness test is shared (`isStale`). `GET /api/fleets/:id/unblock`
  carries `lock` (null for a peer); `GET /api/fleets/:id/packages` (local
  fleets) carries it too, read on every call, outside the 30 s tracker cache.
- The wizard. `App.jsx` passes the packages poll's `lock` through
  `UnblockButton` to `UnblockWizard` (falls back to the list's `data.lock`).
  While held: Apply disabled, "Apply waits: <reason>. It is enabled again when
  the lock is free." An apply with exit 79 and `report.locked`: not counted as
  applied; "Not applied: <reason>; nothing written." with Retry (an Alert
  action); the lock counts as held until the next lock read arrives (a new
  `lock` object from the poll), then Apply and Retry are enabled.

## Tests

- `tests/unblock.test.sh`: section L (the VN3 BLOCKER.md,
  `tests/fixtures/blockers/test-vn3-gate.md`, identical to the live file):
  (a) record only, BLOCKER.md and the branch untouched, still listed; (b)
  unparks. Section A: N3.4-a (a) is a hold. Section G moved to option (c).
  Section H: the 79 report names the holder, the summary says "nothing
  written". Section I: `lock` on GET unblock and GET packages, free, held
  (named), free again; null on a peer. 127 checks.
- `tests/fixtures/uv0/packages.expected.json` (gate U0): `"lock":{"held":false}`
  appended; nothing else in it changed.
- `ui/test/unblock-wizard.test.jsx`: 3 tests (Apply disabled while held and
  enabled on a free read; the real VN3-1 79 refusal with Retry; App passes the
  packages lock). Fixtures re-recorded; `unblock-items-vn3.json` added.
- `ui/e2e/unblock-lock.spec.js`: the VN3 fleet; hold plan, 79 with Retry,
  Apply waits on the polled lock, Retry applies the hold. Uses
  `page.clock.fastForward` past the 30 s poll. `e2e/unblock-fleet.js` takes
  `{ blocker }`. Fails on 5944f0f (hold plan) and on a430d05 (no 79 text).

## Next

- Push, PR into `development`, stamp.
- Open questions: the lock reaches the wizard at the packages poll's pace
  (30 s); a 79 is shown at once, but "free again" waits for the next poll. If
  the packages read keeps failing, the refusal keeps Retry disabled until the
  wizard is closed and reopened. N3.4-a (a) changing to a hold is a behavior
  change for that real blocker; confirm it is wanted.

## Final runs (head before this commit)

- `FLEET_TEST_SH_NESTED=1 bash scripts/test.sh`: exit 0, ALL PASS, 106 test files, 0 FAIL lines.
- ui `npx eslint .`: exit 0. `npx vitest run --maxWorkers=4`: 29 files, 248 tests passed.
  `npx playwright test --workers=2`: 93 passed. `npx vite build`: built.
