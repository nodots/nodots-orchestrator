import { createTheme } from '@mui/material/styles';

// The UI's light and dark themes. The chosen mode is kept in localStorage, so
// it outlives the session token; with no choice kept, the OS preference picks.

export const MODE_KEY = 'fleet-ui.colorMode';

const PRIMARY = { light: '#1f4e79', dark: '#7fb2e5' };

// The header's buttons are outlined in the app bar's own text color. Disabled,
// MUI greys a button with action.disabled, which is near unreadable on the bar:
// dark on the light-mode blue, dim on the dark-mode paper. This color, per
// mode, keeps a disabled header button's text at least 3:1 on the bar
// (test/header-buttons.test.jsx).
const APP_BAR_DISABLED = { light: '#b0c4d8', dark: '#8a8a8a' };

export function makeTheme(mode) {
  const disabledText = APP_BAR_DISABLED[mode];
  return createTheme({
    palette: { mode, primary: { main: PRIMARY[mode] }, appBar: { disabledText } },
    components: {
      MuiAppBar: {
        styleOverrides: {
          root: { '& .MuiButton-root.Mui-disabled': { color: disabledText, borderColor: disabledText } },
        },
      },
    },
  });
}

export function initialMode() {
  const kept = localStorage.getItem(MODE_KEY);
  if (kept === 'light' || kept === 'dark') return kept;
  const dark = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? 'dark' : 'light';
}

export function keepMode(mode) {
  localStorage.setItem(MODE_KEY, mode);
}
