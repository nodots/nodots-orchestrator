import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// The "All fleets" scope (U3.3): a view shows every fleet this machine runs or
// watches, its rows grouped by fleet. Each group is a section named
// "fleet <id>", headed by the fleet's label.

// The value of the fleet picker's "All fleets" entry. A fleet id is made of
// [A-Za-z0-9._-] (src/ui/model.js fleetIds), so no fleet has it.
export const ALL_FLEETS = '*';

// fleetLabel(fleet) -> "<id> · <repo> #<epic>", then " · drop <host>" for a
// drop fleet (a peer read from a snapshot its machine uploads) and " · peer"
// for a GitHub peer.
export function fleetLabel(f) {
  const kind = f.drop ? ` · drop ${f.host}` : f.peer ? ' · peer' : '';
  return `${f.id} · ${f.repo} #${f.epic}${kind}`;
}

// ageText(seconds) -> "5 min" under an hour, "2 h" or "2 h 7 min" over it.
export function ageText(seconds) {
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

// A drop fleet's snapshot: its age, and "stale" in the warning color when the
// server says it is (packages.snapshot.stale), so data hours old is not read as
// current. A snapshot with no age says so, in the warning color: its age is
// not known, never guessed.
export function DropBadge({ snapshot }) {
  const age = snapshot && typeof snapshot.ageSeconds === 'number' && Number.isFinite(snapshot.ageSeconds) ? snapshot.ageSeconds : null;
  if (age === null) return <Chip size="small" color="warning" label="snapshot age unknown" />;
  const stale = snapshot.stale === true;
  return (
    <Chip
      size="small"
      color={stale ? 'warning' : 'default'}
      label={`snapshot ${ageText(age)}${stale ? ' · stale' : ''}`}
      title={snapshot.at ? `uploaded by ${snapshot.host} at ${snapshot.at}` : undefined}
    />
  );
}

// One fleet's group. entry is { fleet, status, data, error } as the shell reads
// it; a fleet whose packages did not load shows its error, and no rows.
export default function FleetGroup({ entry, children }) {
  return (
    <Box component="section" aria-label={`fleet ${entry.fleet.id}`} sx={{ mb: 4 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="h6" component="h3">{fleetLabel(entry.fleet)}</Typography>
        {entry.fleet.drop && entry.status === 'ok' && <DropBadge snapshot={entry.data.snapshot} />}
      </Stack>
      {entry.status === 'error'
        ? <Alert severity="error">{entry.error.message}</Alert>
        : children(entry.data)}
    </Box>
  );
}

export const DROP_NOTE = 'A drop fleet, read-only from a snapshot its machine uploads: no action runs on it from here.';

// A peer's note: where its state lives, and that nothing is run on it from
// here. drop: a drop fleet's.
export function PeerNote({ children, drop = false }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      {children || (drop ? DROP_NOTE : 'A peer, read-only from GitHub: its sessions, cycle records and actions are on its own machine.')}
    </Typography>
  );
}
