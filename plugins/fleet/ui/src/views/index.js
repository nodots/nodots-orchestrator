// The view registry: the nav lists these in order, and the shell renders the
// selected one as <Component fleet={...} packages={...} />, where fleet is an
// entry of GET /api/fleets and packages is GET /api/fleets/:id/packages.
// A view package replaces its placeholder here with its own file.
import Board from './Board.jsx';
import { placeholder } from './Placeholder.jsx';

export const views = [
  { id: 'board', label: 'Board', Component: Board },
  { id: 'dependencies', label: 'Dependencies', Component: placeholder('Dependencies') },
  { id: 'workers', label: 'Workers', Component: placeholder('Workers') },
  { id: 'alarms', label: 'Alarms', Component: placeholder('Alarms') },
  { id: 'cycles', label: 'Cycles', Component: placeholder('Cycles') },
  { id: 'config', label: 'Config', Component: placeholder('Config') },
];
