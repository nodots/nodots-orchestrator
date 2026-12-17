// The view registry: the nav lists these in order, and the shell renders the
// selected one as <Component fleet={...} packages={...} />, where fleet is an
// entry of GET /api/fleets and packages is GET /api/fleets/:id/packages.
// icon names the view's glyph in components/ViewIcon.jsx, shown in the
// collapsed nav rail.
// Each view has its own file. A view package replaces that file, not this one.
import Now from './Now.jsx';
import Board from './Board.jsx';
import Dependencies from './Dependencies.jsx';
import Workers from './Workers.jsx';
import Alarms from './Alarms.jsx';
import Cycles from './Cycles.jsx';
import Config from './Config.jsx';

export const views = [
  { id: 'now', label: 'Now', icon: 'now', Component: Now },
  { id: 'board', label: 'Board', icon: 'board', Component: Board },
  { id: 'dependencies', label: 'Dependencies', icon: 'dependencies', Component: Dependencies },
  { id: 'workers', label: 'Workers', icon: 'workers', Component: Workers },
  { id: 'alarms', label: 'Alarms', icon: 'alarms', Component: Alarms },
  { id: 'cycles', label: 'Cycles', icon: 'cycles', Component: Cycles },
  { id: 'config', label: 'Config', icon: 'config', Component: Config },
];
