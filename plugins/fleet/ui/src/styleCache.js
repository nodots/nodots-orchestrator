// Emotion (MUI's styling engine) under fleet-ui's Content-Security-Policy.
//
// The server sends default-src 'self' with no 'unsafe-inline'
// (plugins/fleet/src/ui/server.js SECURITY_HEADERS), so every <style> element
// emotion injects is blocked and MUI renders unstyled. A constructable
// stylesheet adopted by the document is not an inline style, and CSP does not
// govern it. AdoptedSheet implements the part of @emotion/sheet's StyleSheet
// that @emotion/cache and @emotion/react's <Global> use (insert, flush,
// hydrate, tags, before, and the constructor <Global> calls through
// cache.sheet.constructor), writing to an adopted CSSStyleSheet instead.
import createCache from '@emotion/cache';

export const CACHE_KEY = 'fleet';

// Rules one engine's prefixes make another reject; @emotion/sheet skips these quietly too.
const VENDOR_ONLY = /:(-moz-placeholder|-moz-focus-inner|-moz-focusring|-ms-input-placeholder|-moz-read-write|-moz-read-only|-ms-clear|-ms-expand|-ms-reveal)\{/;

// <Global> reads tags[tags.length - 1].nextElementSibling to decide where to
// re-insert; an adopted sheet has no element, so its one tag has no sibling.
const NO_ELEMENT = Object.freeze({ nextElementSibling: null });

export function adoptedSheetClass(doc) {
  return class AdoptedSheet {
    constructor({ key, nonce, container, speedy } = {}) {
      this.key = key;
      this.nonce = nonce;
      this.container = container;
      this.isSpeedy = speedy === undefined ? true : speedy;
      this.before = null;
      this.ctr = 0;
      this.sheet = new doc.defaultView.CSSStyleSheet();
      // Emotion puts a <Global> sheet before the component sheet; keep that order.
      const global = typeof key === 'string' && key.endsWith('-global');
      doc.adoptedStyleSheets = global ? [this.sheet, ...doc.adoptedStyleSheets] : [...doc.adoptedStyleSheets, this.sheet];
    }

    get tags() {
      return this.ctr > 0 ? [NO_ELEMENT] : [];
    }

    // Server-rendered <style> nodes to take over: fleet-ui renders nothing on the server.
    hydrate() {}

    insert(rule) {
      try {
        this.sheet.insertRule(rule, this.sheet.cssRules.length);
        this.ctr += 1;
      } catch (e) {
        if (!VENDOR_ONLY.test(rule)) console.error(`fleet ui: the browser rejected the style rule ${JSON.stringify(rule)}: ${e && e.message}`);
      }
    }

    flush() {
      while (this.sheet.cssRules.length) this.sheet.deleteRule(this.sheet.cssRules.length - 1);
      this.ctr = 0;
    }
  };
}

// The emotion cache for the app, writing to adopted stylesheets of doc. A
// document without constructable stylesheets cannot be styled under the CSP,
// so it is refused rather than styled through <style> elements CSP blocks.
export function createStyleCache(doc) {
  const view = doc && doc.defaultView;
  if (!view || typeof view.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) {
    throw new Error('fleet ui: this browser has no constructable stylesheets (document.adoptedStyleSheets), which the UI needs to style itself under the server Content-Security-Policy');
  }
  const cache = createCache({ key: CACHE_KEY });
  const Sheet = adoptedSheetClass(doc);
  cache.sheet = new Sheet({ key: CACHE_KEY, nonce: cache.sheet.nonce, container: cache.sheet.container, speedy: true });
  return cache;
}
