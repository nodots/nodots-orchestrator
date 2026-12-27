# HANDOFF: G0.5 — fleet color outside the UI (issue #514)

## Done

- **tmux.** `spawnTmux` takes `color` (`plugins/fleet/src/exec.js:88`). After
  the window is made it runs `set-window-option -t =<session>:<index>` for
  `window-status-style` and `window-status-current-style` with `fg=<hex>`
  (`exec.js:105-114`). A color that is not `#` and six lowercase hex digits is
  not sent, because tmux reads `#D` and `#F` in a style as formats. A failure
  returns `styleError` and never throws: the worker is already running.
- **launch.** `spawnInTmux` passes `fleetHex(cfg)` (`src/launch.js:585`).
  `launch` writes a `styleError` to stderr and to the worker log as
  `fleet: tmux -L … set-window-option … failed: …; the window keeps the default
  style` (`launch.js:654-658`). The session record is unchanged.
- **The hex values.** `FLEET_HEX` in `src/launch.js:553-556` is the UI
  palette's dark value per name. `src/palette.js` holds names only and
  `ui/src/palette.js` is an ES module, and both are forbidden paths, so the
  table is in `launch.js` and `tests/fleet-color-outside.test.sh` section H
  pins it equal to `ui/src/palette.js`, name for name.
- **ntfy.** `sendNtfy` adds `Tags: <name>[,<emoji tag>]`
  (`src/notify.js:119`, `ntfyTags` at `notify.js:102-106`). Emoji tags:
  red `red_circle`, orange `orange_circle`, gold `yellow_circle`, green
  `green_circle`, blue `large_blue_circle`, purple `purple_circle`, brown
  `brown_circle`. Teal, pink and slate send the name alone.
- **The color** is `cfg.color || defaultColor(cfg.repo, cfg.epic)` in both.
- Desktop notices unchanged. `CONFIG.md`: an "Outside the UI" paragraph in
  the Fleet color section.
- Tests: `tests/fleet-color-outside.test.sh` (new, 43 checks; 18 failed
  against the tree before the change), one `Tags` assertion added to
  `tests/notify.test.sh`.

## Not verified

- The ntfy emoji tag names are from memory of ntfy's emoji list, except
  `green_circle`, which the package issue names. This session could not
  fetch <https://docs.ntfy.sh/emojis/> (no network permission). A name ntfy
  does not know is shown as a text tag, so a wrong one costs an emoji, not a
  notice. Check `large_blue_circle` and `yellow_circle` against that page.
- How the color looks in a real status line was not viewed. The test reads
  the option back with `show-window-options`.

## Next

- Nothing in this package. The tmux style needs a terminal with RGB or 256
  colors; tmux maps the hex to the nearest color otherwise.

## To resume cold

- Run `bash plugins/fleet/tests/fleet-color-outside.test.sh` (section L needs
  tmux), then `bash scripts/test.sh --changed`.

## Plan check

Package issue still matches: no

Issue #514 is **not** updated: this session was refused both `gh issue edit`
(no body file could be written outside the worktree) and `gh issue comment`.
The coordinator needs to make this edit. The scope line says the tmux hex
value comes from `src/palette.js`. That file holds names only. The line should
say the hex is the UI palette's dark value, kept as a table in
`src/launch.js` and pinned to `ui/src/palette.js` by the test. Behavior and
acceptance criteria are unchanged.
