import { useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { get } from '../api.js';
import { fleetLabel } from '../components/FleetGroup.jsx';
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

// The "All fleets" scope (U3.3): one program per fleet's epic, from GET
// /api/programs, in a band (a lane) per fleet, with the cross-program edges
// the epics' **Depends on programs:** lines declare. A program a line names
// that no fleet here reads is in the last lane. A program is merged once every
// package of it is.
const UNWATCHED = 'Not watched here';

function programTitle(p) {
  if (p.error) return 'read failed';
  if (!p.watched) return 'not watched here';
  return `${p.merged}/${p.total} merged`;
}

// programGraph(answer, fleets) -> { packages, edges }: the programs as the
// graph's nodes, each in its fleet's lane.
export function programGraph(answer, fleets) {
  const byId = new Map(fleets.map(f => [f.id, f]));
  const packages = answer.programs.map(p => ({
    id: p.id,
    issue: p.epic,
    title: programTitle(p),
    phase: p.watched ? fleetLabel(byId.get(p.fleet) || { id: p.fleet, repo: p.repo, epic: p.epic, peer: p.peer }) : UNWATCHED,
    merged: Boolean(p.watched && !p.error && p.total > 0 && p.merged === p.total),
    launchable: false,
    program: p,
  }));
  return { packages, edges: answer.edges };
}

function ProgramPanel({ graph, id }) {
  if (id === null) return <Typography variant="body2" color="text.secondary">Select a program to see what it depends on.</Typography>;
  const { program: p } = graph.byId.get(id);
  const names = list => (list.length ? list.join(', ') : 'no program');
  return (
    <Box component="section" aria-label="Program detail">
      <Typography variant="subtitle1" component="h3">{p.id}</Typography>
      {p.title && <Typography variant="body2" sx={{ mb: 1 }}>{p.title}</Typography>}
      {p.error && <Alert severity="error" sx={{ mb: 1 }}>{p.error}</Alert>}
      <Typography variant="body2">{p.watched ? `Read by ${p.fleets.join(', ')}` : 'No fleet here reads it'}</Typography>
      {p.watched && !p.error && <Typography variant="body2">{`${p.merged} of ${p.total} packages merged`}</Typography>}
      <Typography variant="body2">{`Depends on ${names(graph.up.get(id))}`}</Typography>
      <Typography variant="body2">{`Needed by ${names(graph.down.get(id))}`}</Typography>
      {p.problems.map(t => <Alert key={t} severity="warning" sx={{ mt: 1 }}>{t}</Alert>)}
    </Box>
  );
}

function Programs({ all }) {
  const [state, setState] = useState({ status: 'loading' });
  const [hovered, setHovered] = useState(null);
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    let live = true;
    get('/api/programs').then(
      data => { if (live) setState({ status: 'ok', data }); },
      error => { if (live) setState({ status: 'error', error }); },
    );
    return () => { live = false; };
  }, []);

  const m = useMemo(() => {
    if (state.status !== 'ok') return null;
    try {
      const { packages, edges } = programGraph(state.data, all.map(e => e.fleet));
      const graph = buildGraph(packages, edges);
      return { graph, box: layout(graph) };
    } catch (error) {
      return { error };
    }
  }, [state, all]);

  let body;
  if (state.status === 'loading') body = <CircularProgress aria-label="loading programs" />;
  else if (state.status === 'error') body = <Alert severity="error">{state.error.message}</Alert>;
  else if (m.error) body = <Alert severity="error">{m.error.message}</Alert>;
  else {
    body = (
      <>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          A lane per fleet. An edge runs from a program to one whose epic declares it under Depends on programs. Solid edge: every package of the program is merged. Dashed: not yet.
        </Typography>
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
          <Box sx={{ overflow: 'auto', flex: 1, minWidth: 0 }}>
            <DependencyGraph
              label="Program graph"
              graph={m.graph}
              box={m.box}
              critical={[]}
              lit={lit(m.graph, hovered)}
              litEdges={litEdges(m.graph, hovered)}
              selected={selected}
              onHover={setHovered}
              onSelect={id => setSelected(s => (s === id ? null : id))}
            />
          </Box>
          <Paper variant="outlined" sx={{ p: 2, width: 280, flexShrink: 0 }}>
            <ProgramPanel graph={m.graph} id={selected} />
          </Paper>
        </Box>
      </>
    );
  }
  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 1 }}>Dependencies</Typography>
      {body}
    </Box>
  );
}

// One fleet's packages, or with all (the shell's "All fleets" entries) every
// fleet's programs.
export default function Dependencies({ fleet, packages, all }) {
  return all ? <Programs all={all} /> : <FleetDependencies fleet={fleet} packages={packages} />;
}
Dependencies.allFleets = true;

function FleetDependencies({ fleet, packages }) {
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
