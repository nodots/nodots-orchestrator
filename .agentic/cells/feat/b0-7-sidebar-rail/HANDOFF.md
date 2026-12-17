# HANDOFF: B0.7 — collapsible left sidebar: icon rail (#392)

## Done

- `plugins/fleet/ui/src/App.jsx`: a toggle `IconButton` at the head of the
  sidebar column, above and outside the `nav` landmark (`aria-label` "Collapse
  navigation" / "Expand navigation", `aria-expanded`, `aria-controls="views-nav"`).
  Not in the `AppBar`, which the issue offered as an example: three existing
  tests assert the banner holds no button for a peer or All fleets
  (`test/fleet-of-fleets.test.jsx:113-115`, `e2e/fleet-of-fleets.spec.js:227`,
  `e2e/gate-u3-fleets.spec.js:156`), and they failed with the toggle there. State is
  `navCollapsed` in `App`, default `false`, no localStorage. Collapsed, the nav is
  `RAIL_WIDTH` 56 px: one `ListItemButton` per view with `aria-label` = label, a
  right-placed `Tooltip` with the label, and the view's icon. Expanded markup is
  unchanged (text-only buttons), so the existing suites that assert the nav's
  six buttons by `textContent` hold. The nav carries `data-collapsed`.
- `plugins/fleet/ui/src/components/ViewIcon.jsx`: `SvgIcon` with inline 24x24
  path data for the six views plus `menu` (the toggle). An unknown name throws.
- `plugins/fleet/ui/src/views/index.js`: an `icon` key per view.
- Tests: `test/nav-rail.test.jsx` (unit; failed 3/3 against the pre-change
  tree) and `e2e/nav-rail.spec.js` (1920x1080: nav ≤ 64 px collapsed, main
  gains ≥ 130 px, each view reachable by name, tooltip shows).

## Next

- B0.8 moves `navCollapsed` into the URL.

## Resume

Branch `feat/b0-7-sidebar-rail`; PR against `development`. Run
`bash scripts/test.sh` from the worktree root.

## Plan check

Package issue still matches: yes

The issue places the toggle "for example in the AppBar"; the sidebar head is
within that wording and keeps the issue's hard constraints (outside the nav,
existing suites unchanged).
