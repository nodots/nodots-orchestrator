# HANDOFF: AV0 — the Now view is right about a real fleet state (gate)

## Done

- `plugins/fleet/tests/fixtures/av0/setup.sh` (+ `unreadable-blocker.md`): five fleets, one gh stub
  directory per repo (`fixtures/ui/gh`), nothing written into the tree.
  - alpha: latched; N3.4 parked on ask N3.4-a (PR #40); A2.1 with a live session.
  - bravo: B1.1 green `[READY]` PR #110; B1.2 red PR #120, no session; B1.3 held on a merged
    package; B1.4 held on an unmerged one; B1.5 with a `BLOCKER.md` that has no Kind.
  - calm: nothing open. broken: no gh stub directory, so every tracker read fails.
  - drop-lab: a drop fleet, one open `stale-pr` alarm.
- `plugins/fleet/ui/e2e/gate-av0.spec.js`, six serial tests on the real server and the real
  `fleet unblock apply`:
  1. Needs you: the seven items, their order, their links, the count (heading, title) equals the items;
     B1.4 gives no item; all five rows of #559 covered.
  2. Status of each fleet: headline, stuck lines, waiting line, and last line equals its item count.
  3. Drop fleet: its item has no button; POST unblock apply and preview are 403.
  4. A fleet whose tracker read fails shows its error while the others show their items.
  5. A fleet with nothing open: `Nothing needs you`, `Needs you (0)`.
  6. Answer of the parked ask on Now: on the epic (stub), in the journal, in Since you last looked;
     the item leaves with no reload.
- No implementation file changed; the gate found no defect.

## Next

Nothing for this package. Phase 1 (#594, #595, #596) is unblocked once this merges.

## Cold start

`npm --prefix plugins/fleet/ui ci`, then `npm --prefix plugins/fleet/ui run e2e -- e2e/gate-av0.spec.js`.

## Plan check

Package issue still matches: yes
