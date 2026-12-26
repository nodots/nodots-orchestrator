# BLOCKER: G0.4 — gate-lv0-drop also counts eleven action routes; the trust action is the twelfth

**Bucket:** blocked on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** #511; PR #522; `plugins/fleet/tests/gate-lv0-drop.test.sh:176`; CI run https://github.com/nodots/nodots-orchestrator/actions/runs/51999295323
**Owner:** coordinator (owner of epic #509)
**Un-blocks when:** `plugins/fleet/tests/gate-lv0-drop.test.sh` is added to this package's `allowedPaths` (issue #511 and `SCOPE.json`), or the line is changed on `development`, and this branch is redispatched.

## What was needed, and why

G0.4-1 let this package change `gate-u3-fleets.test.sh:124` from 11 to 12 action routes; that is
done at head `7985734` and passes (39 checks). A second gate counts the same routes the same way:
`gate-lv0-drop.test.sh:173-176` loads every non-GET route under `/api/fleets/:id/` and asserts 11.
CI's `standards` job on PR #522 fails there, and only there:

```
FAIL  plugins/fleet/tests/gate-lv0-drop.test.sh  --- 93 checks, 1 failed
      FAIL  the server has eleven action routes under /api/fleets/:id/
            expected [11], got [12]
```

Every other per-route check in that gate (the drop fleet's 403 for each action, the new trust
route included) is a loop over the same list, and it passes. The fix is one line: `11` → `12`,
"eleven" → "twelve". The file is outside `allowedPaths`.

A search for every other count (`grep -rn 'action routes' plugins/fleet/tests plugins/fleet/ui`)
finds only these two gates; `ui-drop.test.sh:133` asserts non-empty only. So this is the last one.

## Alternatives searched

- Serve the write as a GET so it is not counted — a GET with a side effect skips the CSRF check
  (`src/ui/server.js:232`); unsafe, and contrary to the issue.
- Move the action outside `/api/fleets/:id/` — the issue fixes the path, and the gate exists to
  prove every per-fleet action is refused for a drop fleet.
- Edit the gate by a shell write — forbidden by the worker contract §1.

## The ask

G0.4-2: May this package change `plugins/fleet/tests/gate-lv0-drop.test.sh:176` from 11 to 12
action routes? Options: (a) add the file to #511's `allowedPaths` and redispatch; (b) a
coordinator commit on this branch making the one-line change. : recommend (a), the same as
G0.4-1 : decide-by next coordinator cycle : cost-of-waiting PR #522 cannot pass CI; the Trust
view waits on these routes.
