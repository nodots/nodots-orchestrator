# HANDOFF: A0.2 — one list of what needs the operator

Package issue: #586. Branch `feat/a0-2-attention-rules`.

## What is done

- `plugins/fleet/ui/src/attention.js`: `attention({ fleets, inbox, packages, sessions, configs, blockers, now })` -> `{ items, unread }`. Pure; its header comment is the contract.
- `plugins/fleet/ui/test/attention.test.js`: 30 cases, one per kind, the five rows of #559, the order, each negative of the issue, and the failed reads.
- `plugins/fleet/ui/test/fixtures/attention/five-cases.json`: the five rows of #559 on one fleet, in the shapes of `GET /api/inbox` (`src/ui/routes/inbox.js:1-33`) and of the rows of #585 (`src/ui/model.js:124-160`, plus `pr.base`, `pr.ci`, `pr.ready`).
- The tests were committed first (e6a3d35) and failed: the module did not exist.

## What the caller (A0.5) passes

- `fleets`: the list of `GET /api/fleets`. `fleet.workers` (`{ id: mode }`, `src/ui/model.js:346`) decides "its worker is local"; `fleet.peer` sets `readOnly` on an item made from a row.
- `inbox`: the answer of `GET /api/inbox`, or `{ error }` when the request failed.
- `packages`, `sessions`, `configs`, `blockers`: `{ <fleet id>: <the route's answer> }`. A failed read is `{ error: <message> }` in place of the answer.
- `sessions`, `configs`, `blockers`: `null` for a fleet (or for the whole input) means not known here. Pass `null` for a GitHub peer, whose routes answer 404.
- `now`: `Date.now()`. Anything else throws.

## Readings of the issue, where it left a choice

- **`level`** is not defined in #586. It is `error` for `latched`, `info` for `merge` and `checks-unknown`, `warning` for the rest: the three levels of the reverted view (b8a15e9 `ui/src/attention.js`).
- **A failed read** of any of the five inputs drops all of that fleet's items, the latch too, and gives one `unread` entry; several failed reads are joined in its `error`, each prefixed with the read's name (`packages: ...; sessions: ...`).
- **A missing answer** (no key for the fleet, or `undefined`) is `unread` with `<read>: not read`, never an empty fleet.
- **`sessions: null`** removes `ci-red`, `blocker-unread` and `stalled`, as the issue lists. `merge` and `checks-unknown` are not in that list: with sessions not known, no session is known to be live, so a peer's PR with `ci: null` in `cell:awaiting-review` is still a `checks-unknown` link (`readOnly: true`).
- **`configs: null`** gives no `merge`: the target's base branch is not known. The base is `integrationBranch`, else `defaultBranch` (`src/launch.js:84`).
- **A `held` item with no row** for its issue is kept: only a row whose `depsMerged` is false drops it.
- **`stalled` with no `lastActivity`** gives no item: its age is not known. **`merge` on `autoMerge` with no `lastActivity`** is listed: it is not known to be under 60 minutes old.
- **`blocker-unread`** carries no `item`; its `reason` ends with the file's path. The view reads the text from the blockers answer by issue.
- A `ci-red` needs `ci.fail > 0` only: a red check with others still running is red.

## What is next

- A0.5 (#589) renders the list; A0.6 (#590) depends on this package.
- Nothing here calls the module yet.

## To resume cold

- `npm --prefix plugins/fleet/ui ci`, then `npm --prefix plugins/fleet/ui test -- test/attention.test.js`.
- The full check: `bash scripts/test.sh --changed` from the worktree root.

## Plan check

Package issue still matches: yes
