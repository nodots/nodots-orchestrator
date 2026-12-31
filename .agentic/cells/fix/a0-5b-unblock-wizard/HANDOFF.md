# HANDOFF: A0.5b (#606) — the unblock wizard applies during a cycle; a refused command does not restart a worker whose question is open

## Done

**Apply waits by itself** (`plugins/fleet/ui/src/components/unblock/UnblockWizard.jsx`)
- Apply is enabled once previewed, lock or no lock. While the polled lock is
  held the step says `<lock reason>. Apply waits for it to end.`
- `holderOf` reads an answer: exit 79 with `report.locked`, or a 409 whose
  message names a running action (`src/ui/actions.js` `runExclusive`). For
  those the step says `Waiting for <holder> to end`, with the time waited and
  **Cancel**, and the same request is sent again every `WAIT_MS` (5 s).
- It stops at the first other answer, on Cancel, when the wizard closes
  (unmount, or `open` false), or after `WAIT_MAX_MS` (15 min): `Not applied:
  <holder> did not end in 15 minutes; nothing written.` with **Retry**.
- A 409 that names no running action, and every other error, is sent once.
- While a step waits its choice and note are held. A wait goes on while another
  step is shown.
- `ui/src/api.js` is not edited.

**The refused item** (`plugins/fleet/src/unblock.js` `list`)
- About the block = `Class: allow-rule`, or no ask (the test of
  `src/cycle.js` `refusalStage`, line 295). Then as before: `package`
  recommended, and it unparks.
- Not about the block, and an ask open: `package` is record + package-allow,
  no unpark; `deny` is recommended.
- New option `deny` (`Do not allow: the worker does without`): record only,
  not a hold, so the item leaves the list. It carries `person: true`, and
  `policyVerdict` answers `stay (option deny is for a person)`.
- `writesFiles(rule)`: `tee`, `cp`, `mv`, `rm`, `dd`, `truncate`, `install`,
  `ln`, `patch`, and `sed` with `-i`/`--in-place`. With such a rule `deny` is
  recommended and the question ends `<rule> lets the worker write outside its
  lane.`
- Question: `<id> was refused <n> command(s) that no rule allows. Allow
  <rules>?` The commands stay in `item.refused`; the wizard shows them under
  **Show the commands**, closed at first.
- A package's asks (and its `unpark:` item) are listed before its `refused:`
  item.

## Tests

- `plugins/fleet/ui/test/unblock-wizard.test.jsx`: 79, 79, 0 is sent three
  times 5 s apart and ends applied; Cancel; exit 1 sent once; 409 running
  waits; other 409 and 500 sent once; the 15-minute limit and Retry; closing
  stops the wait; the refused item and Show the commands.
- `plugins/fleet/ui/e2e/unblock-lock.spec.js`: a real lock file, Apply clicked
  once, recorded once after the lock is freed.
- `plugins/fleet/tests/refused-commands.test.sh`: W (write rules), D
  (`package` beside an open ask), E (`target`), F (`deny`, `sed -i`, the
  policy), G (the UI fixture equals the list).
- `gate-fv0.test.sh` and `gate-jv0.test.sh` pass with no `expect` changed.
- In `refused-commands.test.sh` B, the options are now
  `["package","target","deny","keep"]`.

## Not done, and why

- The ten commands of `fixtures/refused-commands/ten-commands.txt` are written
  for the test, not recorded: this session could not read the state of the
  fleet that showed the fault.
- `unblock-lock.spec.js` was rewritten after the wizard change, so it was not
  seen to fail first. The unit tests and `refused-commands.test.sh` were.
- `plugins/fleet/README.md` and the skills are outside the lane. If they
  describe Apply as disabled while a cycle holds the lock, or the refused
  item's three options, they are out of date.
- `writesFiles` reads the derived rule only. A command that writes through
  another program (`bash -c`, `xargs rm`, a redirect) is not seen.

## To resume

- Unit: `npm --prefix plugins/fleet/ui test -- test/unblock-wizard.test.jsx`
- E2E: `npm --prefix plugins/fleet/ui run e2e -- unblock-lock.spec.js`
- Fleet: `bash plugins/fleet/tests/refused-commands.test.sh`
- All: `bash scripts/test.sh --changed`

## Plan check

Package issue still matches: yes
