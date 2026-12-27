'use strict';

/*
 * The fleet palette (G0.3): the names a fleet's `color` may take. The hex
 * values, light and dark, are the UI's (ui/src/palette.js), whose test pins
 * the two name lists equal.
 *
 * defaultColor(repo, epic): the color of a fleet whose config sets none, and
 * of a peer or drop fleet, a stable hash of "<repo>#<epic>" into the palette,
 * so the CLI and the UI give one fleet the same color. Changing the names,
 * their order or the hash recolors every fleet that sets no color.
 */

const COLOR_NAMES = Object.freeze(['red', 'orange', 'gold', 'green', 'teal', 'blue', 'purple', 'pink', 'brown', 'slate']);

// FNV-1a, 32 bits, over the string's UTF-8 bytes.
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (const b of Buffer.from(String(text), 'utf8')) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function defaultColor(repo, epic) {
  return COLOR_NAMES[fnv1a(`${repo}#${epic}`) % COLOR_NAMES.length];
}

const isColorName = v => typeof v === 'string' && COLOR_NAMES.includes(v);

module.exports = { COLOR_NAMES, defaultColor, isColorName, fnv1a };
