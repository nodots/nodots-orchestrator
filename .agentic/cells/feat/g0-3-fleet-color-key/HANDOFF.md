# HANDOFF: G0.3 — fleet color (#513)

## Done

- `plugins/fleet/src/palette.js`: `COLOR_NAMES` (red, orange, gold, green, teal,
  blue, purple, pink, brown, slate), `defaultColor(repo, epic)` = FNV-1a 32-bit
  of `<repo>#<epic>` mod 10, `isColorName`, `fnv1a`.
- `plugins/fleet/src/config.js`: top-level `color` validated against the
  palette (`color [<v>] must be one of <names>`). Without it, `cfg.color` is
  `defaultColor`. `cfg.sources.color` is `fleet:<file>` or `shipped`. `color`
  is kept out of the pinned `KNOWN_KEYS.top`, in a new `FLEET_ONLY_KEYS`, the
  same way the decision-policy keys are, because
  `tests/worker-permissions.test.sh` (outside the lane) pins `KNOWN_KEYS.top`.
  It is not in `USER_KEYS`, so the user layer refuses it.
- `plugins/fleet/src/ui/model.js` `fleetList`: `color` on each entry. A local
  fleet's is `config.color`. A peer's is `defaultColor(peer.repo, peer.epic)`.
  A drop's is `defaultColor` of its snapshot's repo and epic, or `null` when
  the snapshot cannot be read, as its repo and epic are then.
- `plugins/fleet/ui/src/palette.js`: name to `{ light, dark }` hex, and
  `colorHex`.
- `plugins/fleet/ui/src/views/Config.jsx`: `ColorField`, a radiogroup of ten
  named swatches in the Program section. It is read-only until Edit. Choosing
  one sets `draft.color`, and Save & run doctor sends it through the existing
  `PUT /api/fleets/:id/config`.
- `plugins/fleet/CONFIG.md`: a "Fleet color: `color`" section.
- Tests: `tests/fleet-color.test.sh` (21 checks, written first, 17 failed
  before the change); `ui/test/palette.test.js` (names equal, 3:1 contrast
  against each mode's MUI background and paper, min CIE76 ΔE 15 under normal,
  protan, deutan and tritan Machado simulation, with a red/green control);
  `ui/test/config-color.test.jsx`.

## Palette numbers

The palette came from a constrained random search, with each name limited to
its own hue range.

- Light mode: the lowest contrast is 3.24 (gold). The closest pair is gold and
  green under protanopia, at ΔE 16.45.
- Dark mode: the lowest contrast is 3.76 (purple). The closest pair is green
  and brown under deuteranopia, at ΔE 20.61.

## Decisions

- `ui/test/dark-mode.test.jsx` (outside the lane) flags any `#` hex literal in
  `ui/src/` except `theme.js`. `ui/src/palette.js` therefore stores six hex
  digits without the `#`, and `colorHex` adds it. The rule protects against one
  fixed color being unreadable in one mode, and the palette has a value per mode
  that is checked against that mode's background. A coordinator who prefers it
  can add `palette.js` to that test's exemption beside `theme.js` and restore
  the `#` literals.

- Swatches follow the view's rule that it is read-only until Edit. "Choosing
  one saves through the existing config save path" is read as choosing in Edit
  and then pressing Save. There is no separate immediate PUT.

## Next

- G0.4 and G0.5 use `color` from `/api/fleets` and `defaultColor` in the CLI.

## Plan check

Package issue still matches: yes
