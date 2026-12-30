// The view registry: the nav lists these in order, and the shell renders the
// selected one as <Component fleet={...} packages={...} />, where fleet is an
// entry of GET /api/fleets and packages is GET /api/fleets/:id/packages.
// icon names the view's glyph in components/ViewIcon.jsx, shown in the
// collapsed nav rail.
// Each view has its own file. A view package replaces that file, not this one.
import Board from './Board.jsx';
import Dependencies from './Dependencies.jsx';
import Workers from './Workers.jsx';
import Alarms from './Alarms.jsx';
import Cycles from './Cycles.jsx';
import Config from './Config.jsx';
import Trust, { TRUST_VIEW } from './Trust.jsx';
import Now from './Now.jsx';

// The views the nav lists. Now (A0.5) is a standalone view (Now.standalone):
// the shell gives it the fleets shown, <Component fleets={[...]} />, and it
// makes its own reads; opened with no fleet in the URL it shows All fleets.
export const views = [
  { id: 'board', label: 'Board', icon: 'board', Component: Board },
  { id: 'dependencies', label: 'Dependencies', icon: 'dependencies', Component: Dependencies },
  { id: 'workers', label: 'Workers', icon: 'workers', Component: Workers },
  { id: 'alarms', label: 'Alarms', icon: 'alarms', Component: Alarms },
  { id: 'cycles', label: 'Cycles', icon: 'cycles', Component: Cycles },
  { id: 'config', label: 'Config', icon: 'config', Component: Config },
  { id: 'now', label: 'Now', icon: 'now', Component: Now },
];

// Hidden views: the nav skips them, so they need no icon. Each is reached by
// its URL, #view=<id>&fleet=<fleet id>, from a link in another view. Trust is
// the target of a launch-trust fix link.
export const hiddenViews = [
  { id: TRUST_VIEW, label: 'Trust', hidden: true, Component: Trust },
];

// Every view the shell can show, by the URL's view parameter.
export const allViews = [...views, ...hiddenViews];
