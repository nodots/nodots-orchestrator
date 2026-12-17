// Runs before every unit test file (vite.config.js test.setupFiles).
//
// jsdom keeps location.hash from one test to the next in a file, and the shell
// keeps its state there (src/urlState.js): without this, a test that collapses
// the nav or picks a view would leave the next test's <App> on that place.
/* global window */
import { afterEach } from 'vitest';

afterEach(() => {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
});
