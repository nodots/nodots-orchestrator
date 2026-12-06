// The view registry: the nav lists these in order, and the shell renders the
// selected one as <Component fleet={...} packages={...} />, where fleet is an
// entry of GET /api/fleets and packages is GET /api/fleets/:id/packages.
// Each view has its own file. A view package replaces that file, not this one.
import Now from './Now.jsx';
import Board from './Board.jsx';
import Dependencies from './Dependencies.jsx';
import Workers from './Workers.jsx';
import Alarms from './Alarms.jsx';
import Cycles from './Cycles.jsx';
import Config from './Config.jsx';

export const views = [
  { id: 'now', label: 'Now', Component: Now },
  { id: 'board', label: 'Board', Component: Board },
  { id: 'dependencies', label: 'Dependencies', Component: Dependencies },
  { id: 'workers', label: 'Workers', Component: Workers },
  { id: 'alarms', label: 'Alarms', Component: Alarms },
  { id: 'cycles', label: 'Cycles', Component: Cycles },
  { id: 'config', label: 'Config', Component: Config },
];
