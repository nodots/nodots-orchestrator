import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { FleetDot } from '../FleetGroup.jsx';

// The Status block of the Now view (A0.6): the status of each fleet in a few
// plain lines, as ui/src/status.js statusOf gives it.
//
//   entries     [{ fleet, status }]: a fleet's entry of GET /api/fleets and
//               its statusOf answer, in the order the fleets are listed
//   onNeedsYou  called with the fleet's id when "<n> for you" is pressed; the
//               view shows that fleet in Needs you. Without it the line is
//               text: the shell keeps its state in the URL hash
//               (src/urlState.js), so the line is never a "#..." link.
//
// One block per fleet, the dot and the name first. The fleets that need the
// operator (one that cannot be read, one that is stopped, one with something
// for the operator) come before the others; each group keeps the order given.
// A fleet that is done, with nothing for the operator, is its headline alone.

const needsOperator = s => s.state === 'unread' || s.state === 'stopped' || (typeof s.forYou === 'number' && s.forYou > 0);

function Line({ line, fleet, onNeedsYou }) {
  const linked = line.link === 'needs-you' && typeof onNeedsYou === 'function';
  return (
    <Typography component="li" variant="body2" color="text.secondary" title={line.text === line.title ? undefined : line.title}>
      {linked
        ? <Link component="button" type="button" variant="body2" onClick={() => onNeedsYou(fleet.id)}>{line.text}</Link>
        : line.text}
    </Typography>
  );
}

function FleetStatus({ fleet, status, onNeedsYou }) {
  const oneLine = status.state === 'done' && status.forYou === 0;
  return (
    <Box component="section" aria-label={`status of fleet ${fleet.id}`}>
      <Typography component="h3" variant="body1" sx={{ display: 'flex', alignItems: 'center', columnGap: 1, flexWrap: 'wrap' }}>
        <FleetDot fleet={fleet} />
        <Box component="span" sx={{ fontWeight: 600 }}>{fleet.id}</Box>
        <Box component="span" title={status.headline === status.title ? undefined : status.title}>{status.headline}</Box>
      </Typography>
      {!oneLine && (
        <Box component="ul" sx={{ m: 0, pl: 3 }}>
          {status.lines.map((l, n) => <Line key={n} line={l} fleet={fleet} onNeedsYou={onNeedsYou} />)}
        </Box>
      )}
    </Box>
  );
}

export default function Status({ entries, onNeedsYou }) {
  if (!entries.length) return null;
  // Array.prototype.filter keeps the order given in each group.
  const ordered = [...entries.filter(e => needsOperator(e.status)), ...entries.filter(e => !needsOperator(e.status))];
  return (
    <Stack spacing={1.5}>
      {ordered.map(e => <FleetStatus key={e.fleet.id} fleet={e.fleet} status={e.status} onNeedsYou={onNeedsYou} />)}
    </Stack>
  );
}
