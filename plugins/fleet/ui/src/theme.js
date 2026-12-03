import { createTheme } from '@mui/material/styles';

// The UI's light and dark themes. The chosen mode is kept in localStorage, so
// it outlives the session token; with no choice kept, the OS preference picks.

export const MODE_KEY = 'fleet-ui.colorMode';

const PRIMARY = { light: '#1f4e79', dark: '#7fb2e5' };

export function makeTheme(mode) {
  return createTheme({
    palette: { mode, primary: { main: PRIMARY[mode] } },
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
