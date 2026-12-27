import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import { COLOR_NAMES, PALETTE, colorHex } from '../src/palette.js';
import { makeTheme } from '../src/theme.js';

// The fleet palette (G0.3): the UI's names are the server's; each color is at
// least 3:1 against its mode's backgrounds; and the ten stay apart for the
// common color-vision deficiencies.

const server = createRequire(import.meta.url)('../../src/palette.js');

test('the UI and the server name the same ten colors, in the same order', () => {
  expect([...COLOR_NAMES]).toEqual([...server.COLOR_NAMES]);
  expect(COLOR_NAMES).toHaveLength(10);
  expect(COLOR_NAMES).toContain('teal');
});

test('every color has a light and a dark six-digit hex value', () => {
  for (const name of COLOR_NAMES) {
    expect(PALETTE[name].light).toMatch(/^[0-9a-f]{6}$/);
    expect(PALETTE[name].dark).toMatch(/^[0-9a-f]{6}$/);
    expect(colorHex(name, 'light')).toBe(`#${PALETTE[name].light}`);
    expect(colorHex(name, 'dark')).toBe(`#${PALETTE[name].dark}`);
  }
  expect(colorHex('chartreuse', 'light')).toBeNull();
  expect(colorHex('toString', 'light')).toBeNull();
});

// WCAG 2 relative luminance and contrast ratio, of "#rgb" or "#rrggbb" (MUI's
// light background is "#fff").
const channels = hex => {
  const six = /^#[0-9a-f]{3}$/i.test(hex) ? `#${[...hex.slice(1)].map(d => d + d).join('')}` : hex;
  if (!/^#[0-9a-f]{6}$/i.test(six)) throw new Error(`not a hex color: ${hex}`);
  return [1, 3, 5].map(i => parseInt(six.slice(i, i + 2), 16) / 255);
};
const linear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = hex => { const [r, g, b] = channels(hex).map(linear); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test('the contrast helper gives the published WCAG ratios', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
});

test.each(['light', 'dark'])('every %s color is at least 3:1 against the background and paper of that mode', mode => {
  const { background } = makeTheme(mode).palette;
  const low = [];
  for (const bg of [background.default, background.paper]) {
    for (const name of COLOR_NAMES) {
      const ratio = contrast(colorHex(name, mode), bg);
      if (!(ratio >= 3)) low.push(`${name} on ${bg}: ${ratio.toFixed(2)}`);
    }
  }
  expect(low).toEqual([]);
});

// Color-vision deficiency: each color simulated for full protanopia,
// deuteranopia and tritanopia (Machado, Oliveira and Fernandes 2009, severity
// 1.0, applied to linear RGB), then compared in CIELAB (CIE76 delta E). Every
// pair of colors stays at least MIN_DELTA_E apart, with normal vision and with
// each deficiency. The palette's closest pairs are 16.5 (light, protanopia,
// gold/green) and 20.6 (dark, deuteranopia, green/brown).
const MIN_DELTA_E = 15;
const VISION = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
function lab(rgb) {
  const [r, g, b] = rgb.map(v => Math.min(1, Math.max(0, v)));
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}
const seen = (hex, m) => { const v = channels(hex).map(linear); return lab(m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])); };
const deltaE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('a control: red and green far apart with normal vision fall within the limit under deuteranopia', () => {
  expect(deltaE(seen('#d00000', VISION.normal), seen('#008a00', VISION.normal))).toBeGreaterThan(MIN_DELTA_E);
  expect(deltaE(seen('#d00000', VISION.deuteranopia), seen('#008a00', VISION.deuteranopia))).toBeLessThan(MIN_DELTA_E);
});

test.each(['light', 'dark'])('the %s colors stay apart with normal vision and each color-vision deficiency', mode => {
  const close = [];
  for (const [vision, m] of Object.entries(VISION)) {
    for (let i = 0; i < COLOR_NAMES.length; i++) {
      for (let j = i + 1; j < COLOR_NAMES.length; j++) {
        const a = COLOR_NAMES[i], b = COLOR_NAMES[j];
        const d = deltaE(seen(colorHex(a, mode), m), seen(colorHex(b, mode), m));
        if (d < MIN_DELTA_E) close.push(`${vision}: ${a}/${b} ${d.toFixed(1)}`);
      }
    }
  }
  expect(close).toEqual([]);
});
