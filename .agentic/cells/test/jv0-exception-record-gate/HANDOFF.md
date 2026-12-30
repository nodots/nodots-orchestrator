# HANDOFF: JV0 — the exception-record gate (#556)

## What is done

- `plugins/fleet/tests/gate-jv0.test.sh`: the gate, 114 checks, each named for
  its criterion (`1:` to `5:`, `N:`).
- `plugins/fleet/tests/fixtures/jv0/`: `setup.sh` builds the fixture fleet at
  test time, outside the repo; `ask.md`, `ask-unparsed.md` and `refused.md`
  are the three seeded `BLOCKER.md` files.
- No implementation file is changed.

The gate builds the fixture fleet four times and reads all four, and a drop
fleet, through one UI server:

| Fleet | What it proves |
| --- | --- |
| `open` (fixture A) | criteria 1 to 4, the dry-run, preview and drop-fleet negatives |
| `latched` (fixture B) | criterion 5 |
| `policy` | `decisionPolicy: "recommended"` applies no catalog alarm item |
| `cap` | `wip-cap` and `no-movement` are in neither the inbox nor the journal |

## What the gate found

No defect in the phase's parts: every criterion holds. Three things a reader
of the package issue should know:

1. **The inbox has eight items, not seven.** A parked package with a refused
   command is two items: `refused:J1.3` and the ask of its own `BLOCKER.md`
   (`ask:J1.3-a`). A refusal is an item only beside a `BLOCKER.md`
   (`plugins/fleet/src/unblock.js:415`), and that file is always an ask item
   or an `unpark:` item (`unblock.js:437-478`). The gate asserts the seven by
   name, and the whole list of eight.
2. **No cycle raises `no-movement`.** `plugins/fleet/src/cycle.js:919` adds it
   only when the outcome is `alarm` and the alarm list is empty, and every
   dispatchable package that is not launched raises an alarm of its own
   (`wip-cap` at `cycle.js:866`, `launch-<stage>` at `cycle.js:876`,
   `escalation-cap` at `cycle.js:837` and `:844`). The gate raises `wip-cap`
   with a real cycle; for `no-movement` it adds the alarm to the newest cycle
   record (the inbox read) and calls `exceptionsOf` (the journal's key rule).
   Whether the code is dead is a question for a new package, not this gate.
3. **The hold is answered before the second cycle**, beside the ask. The
   queued alarm the catalog holds is `launch-trust`, which is raised while the
   workspace is untrusted, and the relaunch of criterion 2 needs it trusted.
   So the gate answers `hold`, trusts the workspace, and the second cycle is
   the "further cycle": it relaunches J1.1 and does not launch J1.5, which
   nothing but the hold keeps back.

A fixture detail worth keeping: `setup.sh` commits each lane's `SCOPE.json`
exactly as a launch writes it (`plugins/fleet/src/launch.js:462`). A copy that
differs is re-cut by the relaunch in a commit that moves the branch head, and
criterion 4 needs a head that does not move.

## What is next

- Review and merge this PR. The Inbox program (a later epic) waits on it.
- Items 1 and 2 above are for the coordinator to file or dismiss.

## To resume cold

```
bash plugins/fleet/tests/gate-jv0.test.sh     # ends "--- 114 checks, 0 failed"
bash scripts/test.sh --changed                # the PR check
```

The gate needs no tmux. It unsets `GH_BIN`: each fixture fleet's config names
its own `gh` in `bins.gh`, and `GH_BIN` would go before it.

## Plan check

Package issue still matches: yes
