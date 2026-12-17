# HANDOFF: L0.4 — UI: a drop fleet's host, age and staleness; read-only views

Package: #422. Branch: `feat/l0-4-ui-drop-fleet`.

## Done

- `plugins/fleet/ui/src/components/FleetGroup.jsx`: `fleetLabel` gives
  `<id> · <repo> #<epic> · drop <host>` for `f.drop`, GitHub peers unchanged.
  `ageText(seconds)` ("5 min", "2 h", "2 h 7 min"). `DropBadge`: a `Chip`
  "snapshot <age>", `warning` with " · stale" when `snapshot.stale`; a snapshot
  with no numeric `ageSeconds` reads "snapshot age unknown" in `warning`, never
  a guessed age. `DROP_NOTE`, and `PeerNote drop`. A drop fleet's All-fleets
  group heading carries the badge.
- `App.jsx`: the badge in the app bar beside the picker when the shown fleet is
  a drop fleet. The action-hiding condition for `fleet.peer` is unchanged.
- `views/Board.jsx` `useDispatches`: a drop fleet reads `/sessions`; a GitHub
  peer (`peer && !drop`) is unchanged.
- `views/Cycles.jsx`, `views/Alarms.jsx`, `views/Workers.jsx`: a drop fleet
  renders `FleetCycles`, `FleetAlarms`, `FleetWorkers` with `readOnly`, headed
  by the drop note. `readOnly` removes Resume, Stop and "Show log and
  worktree". `FleetWorkers` with `readOnly` builds each card from `/sessions`
  (`sessionOfWorker`, the same rule as `src/ui/routes/worker-detail.js`
  `sessionOf`) and makes no `/workers/:worker` request. `elapsedText` with no
  timeout (a drop session carries none) gives the elapsed time alone.
- `views/Config.jsx`: a drop fleet shows the drop note and Repo, Epic, Host,
  Snapshot at, `--drop <dir>`.
- `plugins/fleet/ui/test/drop.test.jsx`: 11 tests on constructed fixtures in
  L0.3's shapes (#421). They failed 11/11 against the pre-change tree
  (`bash scripts/test.sh`: `Test Files 1 failed | 27 passed`, `Tests 11 failed
  | 216 passed`).

## Next

- L0.4b (#426): the browser E2E against a real drop fleet, after L0.3 (#421).
- If L0.3's `/sessions` for a drop fleet computes `alive` locally (a pid on
  this machine), a running session would show "process not alive". That is the
  server's shape to settle in L0.3; the UI shows what `/sessions` says.

## Resume notes

Targeted `npx vitest` runs are refused by the worker permission rules; only
`bash scripts/test.sh` runs. CI (Standards checks workflow) runs it on the PR.

## Plan check

Package issue still matches: yes
