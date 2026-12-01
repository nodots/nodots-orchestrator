import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

// The side panel for the selected package: what blocks it (its unmerged
// dependencies), what it unblocks (its direct dependents), and how many
// packages sit upstream and downstream of it.

function Names({ label, items }) {
  if (items.length === 0) return <Typography variant="body2" sx={{ mt: 1 }}>{`${label}: nothing`}</Typography>;
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="body2">{label}</Typography>
      <Box component="ul" aria-label={label} sx={{ m: 0, pl: 3 }}>
        {items.map((text, i) => <Typography key={i} component="li" variant="body2">{text}</Typography>)}
      </Box>
    </Box>
  );
}

export default function SidePanel({ graph, id }) {
  if (id === null) {
    return (
      <Typography variant="body2" color="text.secondary">
        Select a package to see what it waits on and what it unblocks.
      </Typography>
    );
  }
  const p = graph.byId.get(id);
  // A SCOPE.json that cannot be read has no known dependencies: what blocks the
  // package is unknown, never "nothing".
  const unknown = Boolean(p.problems && p.problems.length > 0);
  const blockedBy = (p.deps || []).filter(d => !d.merged).map(d => (d.id ? `${d.id} #${d.issue}` : `${d.branch} (no package on this branch)`));
  const unblocks = graph.down.get(id).map(d => `${d} #${graph.byId.get(d).issue}`);
  return (
    <Box component="aside" aria-label={id}>
      <Typography variant="subtitle1" component="h3">{p.title}</Typography>
      <Typography variant="body2" color="text.secondary">{`#${p.issue} · ${p.status || 'no cell: label'}${p.merged ? ' · merged' : ''}`}</Typography>
      {unknown && (
        <Typography variant="body2" color="error.main" sx={{ mt: 1 }}>{`Dependencies unknown: ${p.problems.join('; ')}`}</Typography>
      )}
      {unknown
        ? <Typography variant="body2" sx={{ mt: 1 }}>Blocked by: unknown</Typography>
        : <Names label="Blocked by" items={blockedBy} />}
      <Names label="Unblocks" items={unblocks} />
      <Typography variant="body2" sx={{ mt: 1 }}>{`Upstream: ${graph.upstreamOf(id).size}`}</Typography>
      <Typography variant="body2">{`Downstream: ${graph.downstreamOf(id).size}`}</Typography>
    </Box>
  );
}
