import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

// The "All fleets" scope (U3.3): a view shows every fleet this machine runs or
// watches, its rows grouped by fleet. Each group is a section named
// "fleet <id>", headed by the fleet's label.

// The value of the fleet picker's "All fleets" entry. A fleet id is made of
// [A-Za-z0-9._-] (src/ui/model.js fleetIds), so no fleet has it.
export const ALL_FLEETS = '*';

// fleetLabel(fleet) -> "<id> · <repo> #<epic>", and " · peer" for a peer.
export function fleetLabel(f) {
  return `${f.id} · ${f.repo} #${f.epic}${f.peer ? ' · peer' : ''}`;
}

// One fleet's group. entry is { fleet, status, data, error } as the shell reads
// it; a fleet whose packages did not load shows its error, and no rows.
export default function FleetGroup({ entry, children }) {
  return (
    <Box component="section" aria-label={`fleet ${entry.fleet.id}`} sx={{ mb: 4 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{fleetLabel(entry.fleet)}</Typography>
      {entry.status === 'error'
        ? <Alert severity="error">{entry.error.message}</Alert>
        : children(entry.data)}
    </Box>
  );
}

// A peer's note: where its state lives, and that nothing is run on it from here.
export function PeerNote({ children }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      {children || 'A peer, read-only from GitHub: its sessions, cycle records and actions are on its own machine.'}
    </Typography>
  );
}
