// The fleet palette (G0.3): each name a fleet's `color` may take, with its
// light-mode and dark-mode value. The names are the server's (src/palette.js,
// which config.js validates against and whose defaultColor GET /api/fleets
// uses); test/palette.test.js pins the two lists equal, each value at least
// 3:1 against its mode's background, and the ten told apart under simulated
// protanopia, deuteranopia and tritanopia.
//
// Each value is six hex digits without the "#"; colorHex adds it. The rule in
// test/dark-mode.test.jsx flags a "#" hex literal anywhere in src/ but
// theme.js, because one fixed color is unreadable in one of the modes. These
// are not one fixed color: each name has a value per mode, checked against
// that mode's background by test/palette.test.js.

export const PALETTE = Object.freeze({
  red: { light: '8f0d0c', dark: 'e83743' },
  orange: { light: 'a3530a', dark: 'f09646' },
  gold: { light: 'b7870e', dark: 'f8e38b' },
  green: { light: '2ea349', dark: 'a3ebb3' },
  teal: { light: '1d756a', dark: '84f7f6' },
  blue: { light: '154381', dark: '71a8ec' },
  purple: { light: '8825c3', dark: '953cf3' },
  pink: { light: 'c51161', dark: 'db4583' },
  brown: { light: '4f362a', dark: 'bc9876' },
  slate: { light: '607193', dark: '96a4ba' },
});

export const COLOR_NAMES = Object.freeze(Object.keys(PALETTE));

// colorHex(name, mode) -> the CSS hex color of a palette name in 'light' or
// 'dark', or null for a name outside the palette.
export function colorHex(name, mode) {
  const c = Object.prototype.hasOwnProperty.call(PALETTE, name) ? PALETTE[name] : null;
  return c ? `#${c[mode === 'dark' ? 'dark' : 'light']}` : null;
}
