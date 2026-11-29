import { expect, test, vi } from 'vitest';
import { adoptedSheetClass, createStyleCache } from './styleCache.js';

// A stand-in for a document with constructable stylesheets: enough of
// CSSStyleSheet for the adapter, and an adoptedStyleSheets list.
function fakeDocument({ reject = () => false } = {}) {
  class FakeSheet {
    constructor() { this.cssRules = []; }
    insertRule(rule, index) {
      if (reject(rule)) throw new SyntaxError(`Failed to parse the rule '${rule}'`);
      this.cssRules.splice(index, 0, { cssText: rule });
      return index;
    }
    deleteRule(index) { this.cssRules.splice(index, 1); }
  }
  return { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: FakeSheet } };
}

test('a rule goes to an adopted stylesheet, never a <style> element', () => {
  const doc = fakeDocument();
  const Sheet = adoptedSheetClass(doc);
  const s = new Sheet({ key: 'fleet' });
  s.insert('.a{color:red;}');
  s.insert('.b{color:blue;}');
  expect(doc.adoptedStyleSheets).toEqual([s.sheet]);
  expect(s.sheet.cssRules.map(r => r.cssText)).toEqual(['.a{color:red;}', '.b{color:blue;}']);
});

test('a global sheet is adopted before the component sheet, as emotion orders them', () => {
  const doc = fakeDocument();
  const Sheet = adoptedSheetClass(doc);
  const main = new Sheet({ key: 'fleet' });
  const global = new main.constructor({ key: 'fleet-global' });
  expect(doc.adoptedStyleSheets).toEqual([global.sheet, main.sheet]);
});

test('flush empties the sheet; tags is non-empty only while it holds rules', () => {
  const doc = fakeDocument();
  const s = new (adoptedSheetClass(doc))({ key: 'fleet' });
  expect(s.tags).toHaveLength(0);
  s.insert('.a{color:red;}');
  expect(s.tags).toHaveLength(1);
  expect(s.tags[0].nextElementSibling).toBeNull();
  s.flush();
  expect(s.sheet.cssRules).toHaveLength(0);
  expect(s.tags).toHaveLength(0);
  expect(doc.adoptedStyleSheets).toEqual([s.sheet]);
});

test('a rule the browser rejects is logged with the rule, not dropped silently', () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const doc = fakeDocument({ reject: r => r.startsWith('.bad') });
  const s = new (adoptedSheetClass(doc))({ key: 'fleet' });
  s.insert('.bad{');
  expect(errors).toHaveBeenCalledTimes(1);
  expect(String(errors.mock.calls[0][0])).toContain('.bad{');
  errors.mockRestore();
});

test('a vendor-only rule another engine rejects is skipped quietly, as @emotion/sheet does', () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const doc = fakeDocument({ reject: () => true });
  const s = new (adoptedSheetClass(doc))({ key: 'fleet' });
  s.insert('input:-moz-placeholder{opacity:1;}');
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test('createStyleCache puts emotion on the adopted sheet when the document supports it', () => {
  const doc = fakeDocument();
  const cache = createStyleCache(doc);
  expect(cache.key).toBe('fleet');
  cache.sheet.insert('.x{margin:0;}');
  expect(doc.adoptedStyleSheets).toEqual([cache.sheet.sheet]);
});

test('createStyleCache refuses a document without constructable stylesheets', () => {
  expect(() => createStyleCache({ defaultView: {} })).toThrow(/constructable stylesheets/);
});
