import { useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import DependencyGraph from '../components/graph/DependencyGraph.jsx';
import SidePanel from '../components/graph/SidePanel.jsx';
import { buildGraph, criticalPath, layout, lit, litEdges } from '../components/graph/graph.js';
import { DispatchButton } from './Board.jsx';

// The Dependencies view: what blocks what, from the packages and edges of GET
// /api/fleets/:id/packages. Packages are laid out by depth in phase bands; the
// critical path (the longest chain of unmerged packages) is red; a launchable
// package is the next to dispatch, and the side panel offers Dispatch for it.

function model(packages) {
  try {
    const graph = buildGraph(packages.packages, packages.edges || []);
    return { graph, box: layout(graph), critical: criticalPath(graph) };
  } catch (error) {
    return { error };
  }
}

function criticalText(m) {
  if (m.critical.length) return `Critical path: ${m.critical.join(' → ')}`;
  if (m.graph.packages.length === 0) return 'Critical path: none, the fleet has no packages';
  return 'Critical path: none, every package is merged';
}

export default function Dependencies({ fleet, packages }) {
  const m = useMemo(() => model(packages), [packages]);
  const [hovered, setHovered] = useState(null);
  const [selected, setSelected] = useState(null);

  if (m.error) {
    return (
      <Box>
        <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Dependencies</Typography>
        <Alert severity="error">{m.error.message}</Alert>
      </Box>
    );
  }

  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 1 }}>Dependencies</Typography>
      <Typography variant="body2" sx={{ mb: 0.5 }} color={m.critical.length ? 'error.main' : 'text.secondary'}>
        {criticalText(m)}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Solid edge: the dependency is merged. Dashed: it is not. Red: the critical path. Green box: launchable.
      </Typography>
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
        <Box sx={{ overflow: 'auto', flex: 1, minWidth: 0 }}>
          <DependencyGraph
            graph={m.graph}
            box={m.box}
            critical={m.critical}
            lit={lit(m.graph, hovered)}
            litEdges={litEdges(m.graph, hovered)}
            selected={selected}
            onHover={setHovered}
            onSelect={id => setSelected(s => (s === id ? null : id))}
          />
        </Box>
        <Paper variant="outlined" sx={{ p: 2, width: 280, flexShrink: 0 }}>
          <SidePanel graph={m.graph} id={selected} />
          {selected !== null && <DispatchButton key={selected} fleet={fleet} p={m.graph.byId.get(selected)} />}
        </Paper>
      </Box>
    </Box>
  );
}
