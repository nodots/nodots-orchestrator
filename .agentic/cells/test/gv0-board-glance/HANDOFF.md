# HANDOFF: GV0 — the Board reads at a glance across two fleets (#521)

## Done

- `plugins/fleet/tests/fixtures/ui-g/setup.sh`: the two-fleet fixture. It runs
  `fixtures/ui/setup.sh`, adds 30 Backlog packages (P2.1–P2.30, #101–#130) to
  the copy of fleet `fleet`, and adds fleet `ops` (acme/ops #7, color purple;
  `fleet`'s default color is teal). `ops` has one target, acme/tools, a real
  bare remote and clone with a commit identity and `.claude/standards.json`,
  and three Blocked packages: O1.1 (launch-trust alarm in the seeded cycle
  record), O1.2 (cell:blocked) and O1.3 (cell:paused, a fault). The temp
  `CLAUDE_CONFIG_FILE` (`<dest>/claude.json`, `{}`), `FLEET_USER_CONFIG`, and
  the claude stub (`tests/stubs/claude.sh`) are in `<dest>`.
  `setup.sh --env <dest>` prints the server env.
- `plugins/fleet/ui/e2e/gate-gv0.spec.js`: six serial tests on one fleet-ui
  started with `--config fleet --config ops`, as `fleet-of-fleets.spec.js`
  does it:
  1. Columns and data: in All fleets, Blocked holds 7 cards: P1.5 (trust),
     P1.8 (unlaunchable alarm), P1.9 (SCOPE fault) and P1.12 (cell:blocked)
     from `fleet`; O1.1, O1.2 and O1.3 from `ops`. Each card has its pinned
     decision kind and text, and a last-activity line with a `<time>`.
  2. Color: the API colors differ. Each card's stripe equals its fleet's
     picker dot, which equals `PALETTE[color].light`. With one fleet picked,
     the band is the color the API gives.
  3. Layout at 1280×720: Backlog (30) scrolls inside the column while the
     page and the header stay put. `cards=compact` survives a reload. The
     Merged tile opens Merged with P1.1 in view.
  4. Light and dark: each card stripe is its palette value for the mode and
     has at least 3:1 contrast against the card background.
  5. Trust: the O1.1 card's Fix link opens Trust for `ops`. Accepting trust
     writes the flag to the temp file. A real `fleet cycle --apply` from the
     app bar (gh and claude stubs) launches O1.1. The alarm then moves to
     resolved, and O1.1 leaves Blocked for Queued as `worker c · attempt 1`.
  6. Negative: the server env (and `/proc/<pid>/environ` where present) names
     the temp `CLAUDE_CONFIG_FILE`. Both fleets' `/trust` read that file, and
     the cycle launched the claude stub.
- Run: `npm --prefix plugins/fleet/ui run e2e -- e2e/gate-gv0.spec.js` →
  6 passed. `npm --prefix plugins/fleet/ui run lint` → clean.
- No implementation file was changed, and none needed changing: no seam
  failed.

## Notes for a cold session

- The real `~/.claude.json` is not stat-compared: live Claude sessions write
  it, so a check on its mtime would be flaky. The negative check is the
  server env and the file the trust route answers.
- The fixture `fleet` is latched, so a cycle on it writes no record. That is
  why the trust seam is proved on `ops`.

## Next

- The coordinator merges after CI is green at the head.

## Plan check

Package issue still matches: yes
