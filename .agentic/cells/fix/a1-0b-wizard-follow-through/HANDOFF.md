# HANDOFF: A1.0b (#613) — the wizard follows the fleet, answers carry their rules, Apply runs in the background

## Done

- `src/reap.js`: `refusalRule` gives `Edit(//<path>)` for a refused Write/Edit/NotebookEdit and `Read(//<path>)` for a Read; a refusal with no absolute path keeps the bare tool name. `ruleMatches` reads those rules and `/**`; `Edit(...)` covers Write and NotebookEdit.
- `src/unblock.js`: an ask item carries `allowable` (rules derived from the package's unapproved refusals) and `allowableWriters`. `plan`/`apply` take `allow`: an ask only, each rule one of `allowable`, else a usage error (exit 64) before anything is written. The plan gets a `package-allow` step after `record`; the record names the rules. `writesFiles` is true for a bare Write/Edit/NotebookEdit rule. The decision policy passes no `allow`.
- `bin/fleet.js`: `--allow <rule>`, repeatable, on `fleet unblock apply`.
- `src/ui/routes/unblock.js`: body `allow` (array of non-blank strings, checked, 400 otherwise). The preview route no longer takes the one-action-at-a-time slot (and is no longer logged); apply still does.
- `ui/src/components/actions/ActionButton.jsx`: Run cycle waits on exit 79 or a 409 naming a running action (every 5 s, at most 15 min, Cancel). Dry run and the others are sent once.
- `ui/src/components/unblock/UnblockWizard.jsx`: a per-fleet store outside the React tree holds the states and the apply queue. The list is read again after a successful apply and when a preview/apply says the item is not listed; gone steps say `no longer blocked`. Apply queues the step and moves to the next open step; the stepper captions each step; Cancel takes out a queued or waiting step; closing the wizard does not stop the queue; `beforeunload` warns while applies are pending; Run cycle is off with the count. Asks list their refused rules as check boxes and warn when an option that grants a permission has no rule selected.
- Tests: `tests/refused-commands.test.sh` (H, I), `tests/unblock.test.sh` (route `allow`, preview not logged), `ui/test/unblock-wizard.test.jsx`, `ui/test/actions.test.jsx`, e2e `unblock-queue.spec.js` (new) and the three existing unblock specs adapted to the wizard moving on after Apply. Fixture `ui/test/fixtures/unblock-items-refused.json` regenerated (ask item gained `allowable`, `allowableWriters`).

## Next

Nothing in the package. If CI is red, classify under contract §5 before any push.

## A cold session needs

- The wizard's store is `fleetStores` in `UnblockWizard.jsx`; tests reset it with `resetUnblockQueues()`.
- After Apply the wizard is on the next open step, not the applied one; tests click the applied step's tab to read its result.

## Plan check

Package issue still matches: yes
