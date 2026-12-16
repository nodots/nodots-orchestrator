# HANDOFF: B0.6 — Header buttons readable in light mode (#393)

## Done

- `plugins/fleet/ui/src/App.jsx`: one `HEADER_BUTTON` (`variant: 'outlined', color: 'inherit'`) for Dry run, Run cycle and Close fleet. Before, Dry run and Run cycle were `contained`/`inherit`. MUI's `color: 'inherit'` (`@mui/material/Button/Button.js:145-147`) overrides the contained text color, so the bar's white text sat on the grey[300] fill: 1.32:1 in light mode, 1.43:1 in dark (E2E against the old tree).
- `plugins/fleet/ui/src/theme.js`: `palette.appBar.disabledText` per mode (light `#b0c4d8`, dark `#8a8a8a`). A `MuiAppBar` root override, `& .MuiButton-root.Mui-disabled`, sets a disabled header button's color and border to that value. Without it, MUI's `action.disabled` (`Button.js:117-120`) is dark on the light-mode blue.
- `test/header-buttons.test.jsx`: the disabled color is at least 3:1 on the app bar color in both modes, and the three buttons share one variant.
- `e2e/header-buttons.spec.js`: in light and dark mode, each button's computed text color is at least 4.5:1 against its own background if opaque, otherwise against the app bar's `background-color`.
- Failing first: with the new tests and the old `src/`, `bash scripts/test.sh` failed (unit 3/3 failed, E2E Dry run 1.32:1 light and 1.43:1 dark). With the fix it ends `ALL PASS`.
- `ActionButton.jsx` and `CloseFleetButton.jsx` are unchanged; they already pass `buttonProps` through.

## Next

Review and merge the `[READY]: B0.6` PR.

## Plan check

Package issue still matches: yes
