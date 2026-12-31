# HANDOFF: A0.8 Now is the first view and the default

## Done
- `plugins/fleet/ui/src/views/index.js`: Now is first in `views`. `App.jsx` already takes `allViews[0]` for a URL with no or an unknown `view` (`App.jsx:146`), so it needed no change; Now opens on All fleets through `preferAll`.
- New tests: `src/App.test.jsx` (no view shows Now on All fleets; `#view=board` and `#view=alarms&fleet=two` open what they name), `test/now.test.jsx` (no view reads the inbox; `#view=board` reads none; unknown view shows Now).
- Tests that opened with no `view` and work on the Board now open with `view=board`: a `beforeEach` hash in the unit files, `&view=board` on the `page.goto` in the e2e specs.

## Changed expects (each states the default view or the view order)
- `App.test.jsx`: registry order (Now first); unknown view and unknown fleet open Now on All fleets (was Board of the first fleet; the `alert` check became "nothing names the unknown view", because Now reads routes that file's fixture does not serve).
- `test/now.test.jsx`: "a URL with no view" opens Now on All fleets, reads the inbox.
- `test/url-state.test.jsx`: the default-start tests await the Now heading; Back lands on Now (was Board).
- `test/nav-rail.test.jsx` `NAV_LABELS`, `e2e/nav-rail.spec.js` `VIEWS`, `e2e/board.spec.js` `VIEWS`, `e2e/now.spec.js`: view order.
- `e2e/gate-b0-polish.spec.js` negative test: unknown view opens Now.
- Hash expects gain `view: 'board'` because the test now opens with it: `test/fleet-color-ui.test.jsx` (2), `e2e/gate-b0-polish.spec.js:173`, `e2e/url-state-views.spec.js:117,123`.

## Next
Nothing; wait for CI at the head.

## Plan check

Package issue still matches: yes
