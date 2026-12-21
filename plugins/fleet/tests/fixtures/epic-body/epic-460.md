## Epic: program T — relays that end with their pane, and an epic that stays current (#457, #458)

> The agentic execution plan for #457 and #458. The rationale is in those two issues and in the Decisions log below.

**Program letter:** T · **Label:** `program:tracker-hygiene-t` · **Repo:** `nodots/nodots-orchestrator` (`plugins/fleet`, `plugins/agentic-work-packages`) · **Inherits:** #457, #458

## Context

The tracker is the source of truth (`CLAUDE.md`, "Where intent and spec live"). Both gaps were found while running program N (#445).

### Already works (do not rebuild)

- **Relay protocol (N-D3, #445).** `bin/fleet-worker-tty.js` covers:
  - the env file;
  - the prompt as the first message;
  - closing stdin on the first `result` after the last write (`:240-243`);
  - the exit file (`:81-93`);
  - Ctrl-C and Ctrl-Z notices (`:263-269`);
  - ending its own stdin without ending claude's (`:275-276`).
- **Cycle bookkeeping.** `sync-cells.sh` derives `cell:*` labels (`derive()`, `assets/scripts/sync-cells.sh:151-182`), and `report.post` writes one idempotent comment per cycle (`src/report.js`, `src/cycle.js:586`). `state.unposted` retries a failed post (`cycle.js:573-576`, `:587`).
- **Latch and resume.** `fleet resume` appends `{ at, reason, was }` to `state.resumes` (`src/store.js:137-141`).

### Gaps this epic closes

1. **Relays outlive their pane and their tests (#457).** Six `fleet-worker-tty.js` processes (PPID 1) were alive 18 minutes to 13.5 hours after the tests that started them. Two shapes:
   - **Under tmux.** The test's `trap cleanup EXIT` runs `tmux kill-server` (`tests/launch-tmux.test.sh:39`), and the pane's pty is hung up. The relay stays in state `Ss+` with stdio on the dead pty and **no child**. It installs SIGTERM and SIGHUP handlers that only forward the signal (`bin/fleet-worker-tty.js:253-257`), and exits through `child.on('close')` (`:246-251`). Why it did not exit is not known. → T0.1
   - **Without tmux** (`tests/worker-tty.test.sh`). One relay (stdin `/dev/null`) survived with its `tests/stubs/claude-stream.js` child alive. → T0.1, T0.2
   - **In production,** the same relay runs in a fleet tmux window. A killed tmux server or window would leave the relay, and possibly `claude`, running outside the session timeout and `fleet stop`.
   - **Sockets.** The tests leave tmux socket files (`fleet-test-*`, `fleet-attach-test-*`, `fleet-nv0-test-*`) in the shared tmux directory. → T0.2
2. **A stale label (#458 item 4).** #449 kept `cell:queued` while its worker ran and its `[READY]:` PR was open without a stamp. `derive()` has no rule for an open PR that has no current stamp and is not `[VERIFY]:`. It falls to "6. none of the above → unchanged" (`sync-cells.sh:19`). → T0.3
3. **The epic drifts from the fleet (#458 items 1–3, 5).** `fleet cycle --apply` writes labels and the report comment, and nothing else on the epic. On #445:
   - the package checklist stayed unchecked after three packages merged;
   - `## Progress log (live)` stayed `_(empty …)_` after 33 report comments;
   - the epic said "WIP cap 2" while the config ran 4.

   The fleet skill states that the runtime never edits an issue body (`skills/fleet/SKILL.md:509-510`, split across the line break). Program T changes that rule (T-D1). → T0.4, T0.5, T0.6

## Execution model

- **Package = one subissue** = one bounded change, one branch, one `SCOPE.json`, one worker, one `[READY]:` PR into `development`.
- **WIP cap 4.** Coordinator: `fleet cycle --apply` on an interval; workers are local.
- **Waves.**
  - Wave 1: T0.1, T0.3, T0.4 (disjoint lanes, no dependency).
  - Wave 2: T0.2 (after T0.1) and T0.5 (after T0.4).
  - Wave 3: T0.6 (after T0.3 and T0.5).
  - Then TV0.
- **Status lifecycle:** queued → active → awaiting-review → merged, derived by `sync-cells.sh`.
- **Frozen boundaries.**
  - `plugins/fleet/bin/fleet-worker-tty.js`: T0.1 only.
  - `plugins/fleet/tests/stubs/claude-stream.js`, `scripts/test.sh`, `scripts/tests/test-sh.test.sh`: T0.2 only.
  - `assets/scripts/sync-cells.sh`, `references/adapter-github.md`, `plugins/fleet/tests/close.test.sh`: T0.3 only.
  - `plugins/fleet/src/epic-body.js`: T0.4, then frozen; T0.5 calls it.
  - `plugins/fleet/src/cycle.js`, `src/tracker.js`, `src/report.js`, `src/forge/gitea.js`, `tests/stubs/gh.js`, `tests/stubs/gitea-server.js`, `tests/gitea.test.sh`, `ui/src/alarm-codes.js`: T0.5 only.
  - `plugins/fleet/skills/fleet/SKILL.md`, `plugins/fleet/README.md`, `references/epic.md`, `coordination.md`, `cheat-sheet.md`, `merge-procedure.md`, `coordinator-checklists.md`: T0.6 only.
  - Hook copies: no package.
- **Settings (fleet-owned, T-D5):**

<!-- fleet:settings -->
<!-- /fleet:settings -->

## Definition of done (every package)

- [ ] Acceptance criteria met, the failing test written before the change
- [ ] `bash scripts/test.sh` ends `ALL PASS`
- [ ] `SCOPE.json` respected
- [ ] `[READY]:` PR opened, linked to the package issue, with a current `VERIFIED` stamp

## Success criteria

- [ ] After a fleet tmux server or a worker's window is killed, no relay and no relay child is alive 10 seconds later.
- [ ] `bash scripts/test.sh` leaves no relay or stub process from its run and no tmux socket. It fails, naming each, if one is left.
- [ ] A package with an open PR and no BLOCKER is never `cell:queued`.
- [ ] After an `--apply` cycle, the epic matches the fleet:
  - every merged package's checklist line is checked;
  - the progress region holds one line per cycle with movement or a latch, and one per resume;
  - the settings region matches the config.
- [ ] No byte of the epic body outside the fleet-owned lines and regions changes, and no package issue body changes.
- [ ] A dry run edits nothing and prints what it would change.

## Out of scope

- The number of per-cycle report comments on the epic (owner, 2026-12-21).
- Checking the epic's Success criteria. That stays a person's act after the gate (T-D9).
- A separate epic comment when a gate merges (#458 item 5). The gate's merge appears as a progress line (T-D9).
- Linking discovered work to the epic. It stays a coordinator act (`references/coordination.md`).
- Editing package issue bodies or `SCOPE.json` blocks. The runtime still never does this.
- #385 and #363.

## Workstreams & packages

### Phase 0

- [ ] #461 · T0.1 The relay exits within 10 s of its pane, its signal or its child ending
- [ ] #462 · T0.2 Tests reap every relay, stub and tmux socket they start; the suite fails on a leak
- [ ] #463 · T0.3 `sync-cells`: an open PR without a current stamp derives `cell:active`
- [ ] #464 · T0.4 `epic-body.js`: the fleet-owned checklist lines and regions of an epic body, as a pure function
- [ ] #465 · T0.5 The cycle keeps the epic body current: read, render, guard, edit; the dry run prints the change
- [ ] #466 · T0.6 Docs: the body-edit rule, the markers, the new label rule
- [ ] #467 · **TV0 gate** — relays leave nothing behind; the epic is current after a cycle and nothing else changed

## References

- Pattern epic: #445 (program N), `plugins/fleet/tests/gate-nv0.test.sh`.
- Templates: `plugins/agentic-work-packages/skills/agentic-work-packages/references/{epic,cell,gate}.md`.

---

## Decisions log

- **2026-12-21 — T-D1: the runtime edits the epic body only in fleet-owned places (owner).** This replaces the rule that the runtime never edits an issue body (`SKILL.md:509-510`).
  - Allowed:
    - (a) a checklist line `- [ ] #<n> · …` → `- [x] #<n> · …`, when `<n>` is a package of this epic and is `cell:merged`;
    - (b) the lines between a line that is exactly the progress start marker and a line that is exactly the progress end marker;
    - (c) the same for the settings markers.
  - The markers are `<!-- fleet:progress -->`, `<!-- /fleet:progress -->`, `<!-- fleet:settings -->` and `<!-- /fleet:settings -->`. A marker counts only when it is the whole line, trailing whitespace and CR allowed. Inline mentions, like the ones here, are text.
  - Every other byte of the epic body is unchanged. Fleet never edits a package issue body.
- **2026-12-21 — T-D2: fleet checks lines and never unchecks them (coordinator; differs from #458).** #458 proposed unchecking a line that is not merged. Fleet only checks, for two reasons:
  - a person may check a line by hand, for a package dropped or folded into another, and fleet would fight that edit;
  - a reverted package is re-cut as a new package (`references/coordination.md`), with a new line.
- **2026-12-21 — T-D3: concurrency (coordinator; differs from #458's "no lost human edit").** GitHub has no conditional update for an issue body. The guard:
  - read the body;
  - render; if it is identical, make no call;
  - re-read immediately before `gh issue edit <epic> --body-file -`; if the two reads differ, skip with the note `epic-body-raced` and try again next cycle.

  A person's edit landing between the second read and the write is lost. The window is one gh round trip. It is documented in T0.6 and accepted.
- **2026-12-21 — T-D4: when (coordinator).**
  - Under `--apply`, on a full cycle only (the path that reaches `store.save`, `cycle.js:576`), after `store.save` and before `notices(true)` (`:581`). Its alarm and notes then reach the cycle file, the epic comment, the UI and the notices.
  - Early returns (`locked`, `latched`, sync or issue failures) skip it.
  - A failed read or edit raises the alarm `epic-edit-failed` (in `ui/src/alarm-codes.js`). Its code matches `FAULT` (`cycle.js:548`, `-failed$`), so with no movement the cycle is an alarm. This is intended: a person must look. The exit code is unchanged.
  - A dry run reads the body, edits nothing, and lists each would-be change in the text report.
- **2026-12-21 — T-D5: progress lines (coordinator).**
  - Format: `- <YYYY-MM-DD HH:MMZ> · <key> · <one-line text>`.
  - Lines:
    - a cycle with movement: key = the cycle id, text = `report.summarize(r)` (`src/report.js:18`);
    - a cycle that latched: key = the cycle id, text = the latch reason;
    - each resume: key = `resume@<resumes[].at>`, text = `resumed: <reason>`.
  - A gate package's merge is a movement line, so the gate merge is logged (T-D9).
  - No line for an alarm or exhaustion cycle.
  - Text is one line: CR and LF become spaces, and `<!--` and `-->` are escaped.
  - Pending lines live in state (`state.epicPending`), like `state.unposted`. They are removed only after a successful edit, so a race, a failed edit or an overwritten region is repaired next cycle. A line whose key is already in the region is not appended again.
  - A dry run never changes `state.epicPending`.
  - Existing lines are never rewritten. Cap: when the region exceeds 200 lines, the oldest lines are replaced by one line, `- … <k> earlier lines: see the fleet-cycle comments`.
  - A body over 65,536 characters is not sent; it raises `epic-edit-failed` with the size.
- **2026-12-21 — T-D6: settings region (coordinator).**
  - Rendered from the loaded config:
    - `wipCap`, `noMovementLimit`;
    - workers as `<id> (<mode>)`;
    - per target `integrationBranch` and `autoMerge`;
    - under `notify`, only the names of the configured channels; never a server, topic, URL or token.
  - The whole region is replaced when it differs.
- **2026-12-21 — T-D7: markers absent or invalid (coordinator).** A region with no start or end marker gets the note `epic-region-missing:<name>`. One with a duplicate whole-line marker, or with the end before the start, gets `epic-region-invalid:<name>`. That region is skipped; the checklist and the other region still apply. Fleet never inserts markers.
- **2026-12-21 — T-D8: relay lifecycle (coordinator, #457).** Outcome, not mechanism. The relay exits within 10 s, with the exit file written:
  - after its child closes;
  - after SIGTERM or SIGHUP, killing the child if it is still alive after a grace period;
  - after its controlling TTY hangs up (EIO on read or write, or SIGHUP).

  Ctrl-D (EOF on a TTY) does not end the worker (`fleet-worker-tty.js:275`). T0.1 names the cause of each observed shape, with evidence, before it picks the mechanism.
- **2026-12-21 — T-D9: gate and success criteria (coordinator, #458 item 5).** No separate comment when a gate merges. The merge appears as a progress line, and checking the Success criteria stays a person's act.
- **2026-12-21 — T-D10: an open PR without a current stamp (coordinator, #458 item 4).**
  - The new rule comes after rule 4 (BLOCKER → `cell:blocked`) and before rule 5: an open PR whose title is not `[VERIFY]:`, with no current `VERIFIED` stamp and no BLOCKER on its branch, derives `cell:active`.
  - Reason: `PR #<n> open, no current VERIFIED stamp`.
  - Consequence, intended: such a package counts as in progress. It holds a WIP slot in `assign-cells.sh` (`:130-134`), and `fleet close` refuses it as `cell:active` (`tests/close.test.sh:95`, `:212`).

---

## Progress log (live)

<!-- fleet:progress -->
<!-- /fleet:progress -->

