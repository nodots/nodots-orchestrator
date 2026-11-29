import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { get } from '../api.js';
import { COLUMNS, columnOf, isBlocked } from '../columns.js';

// The Board: one column per cell: label group (columns.js), one card per
// package. Packages come from the shell (GET /api/fleets/:id/packages); tier
// and attempt come from the newest dispatch in GET /api/fleets/:id/sessions.

// What a package waits on, from the read model's own fields.
export function waitsOn(p) {
  const out = [];
  for (const problem of p.problems || []) out.push(`SCOPE.json: ${problem}`);
  for (const d of p.deps || []) if (!d.merged) out.push(d.id || d.branch);
  if (p.status === 'cell:queued' && !p.worker) out.push('a worker: label');
  if (columnOf(p.status) === 'review') out.push('review');
  return out;
}

function attemptText(dispatchState, id) {
  if (dispatchState.status === 'loading') return 'attempt loading';
  if (dispatchState.status === 'error') return 'attempt unknown';
  const list = dispatchState.dispatches[id];
  if (!Array.isArray(list) || list.length === 0) return 'not dispatched';
  const last = list[list.length - 1];
  return `attempt ${last.n} · tier ${last.tier}`;
}

function PullRequest({ pr }) {
  if (!pr) return <Typography variant="body2" color="text.secondary">no PR</Typography>;
  const text = `${pr.repo}#${pr.number}${pr.isDraft ? ' (draft)' : ''}`;
  // A tracker URL is untrusted: only http(s) becomes a link.
  if (typeof pr.url === 'string' && /^https?:\/\//i.test(pr.url)) {
    return <Link variant="body2" href={pr.url} target="_blank" rel="noreferrer">{text}</Link>;
  }
  return <Typography variant="body2">{text}</Typography>;
}

function Stamp({ stamp }) {
  if (!stamp) return <Typography variant="body2" color="text.secondary">no stamp</Typography>;
  return (
    <Typography variant="body2" color={stamp.current ? 'success.main' : 'warning.main'}>
      {`stamp ${stamp.suite} @ ${String(stamp.sha).slice(0, 7)} (${stamp.current ? 'current' : 'stale'})`}
    </Typography>
  );
}

function PackageCard({ p, dispatchState, showLabel }) {
  const waits = waitsOn(p);
  return (
    <Card component="article" aria-label={p.id} variant="outlined">
      <CardContent sx={{ '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
          <Typography variant="subtitle2" component="span">{p.id}</Typography>
          <Typography variant="body2" component="span" color="text.secondary">{`#${p.issue}`}</Typography>
          {isBlocked(p.status) && <Chip size="small" color="error" label="blocked" />}
          {showLabel && <Chip size="small" variant="outlined" label={p.status || 'no cell: label'} />}
        </Stack>
        <Typography variant="body1" sx={{ mb: 1 }}>{p.title}</Typography>
        <Typography variant="body2">{p.worker ? `worker ${p.worker}` : 'no worker'}</Typography>
        <Typography variant="body2">{attemptText(dispatchState, p.id)}</Typography>
        <PullRequest pr={p.pr} />
        <Stamp stamp={p.stamp} />
        {waits.length > 0 && (
          <Typography variant="body2" color="text.secondary">{`waits on ${waits.join(', ')}`}</Typography>
        )}
      </CardContent>
    </Card>
  );
}

const CANONICAL = { queued: 'cell:queued', active: 'cell:active', review: 'cell:awaiting-review', merged: 'cell:merged' };

function Column({ label, items, dispatchState, showLabel }) {
  return (
    <Box component="section" aria-label={label} sx={{ flex: 1, minWidth: 240 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`${label} (${items.length})`}</Typography>
      <Stack spacing={1}>
        {items.map(p => <PackageCard key={p.issue} p={p} dispatchState={dispatchState} showLabel={showLabel(p)} />)}
      </Stack>
    </Box>
  );
}

export default function Board({ fleet, packages }) {
  const [dispatchState, setDispatchState] = useState({ status: 'loading' });

  useEffect(() => {
    let live = true;
    setDispatchState({ status: 'loading' });
    get(`/api/fleets/${encodeURIComponent(fleet.id)}/sessions`).then(
      s => { if (live) setDispatchState({ status: 'ok', dispatches: (s && s.dispatches) || {} }); },
      e => { if (live) setDispatchState({ status: 'error', error: e }); },
    );
    return () => { live = false; };
  }, [fleet.id]);

  const rows = packages.packages;
  const byColumn = Object.fromEntries(COLUMNS.map(c => [c.key, []]));
  const unplaced = [];
  for (const p of rows) {
    const col = columnOf(p.status);
    if (col) byColumn[col].push(p);
    else unplaced.push(p);
  }

  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Board</Typography>
      {dispatchState.status === 'error' && <Alert severity="error" sx={{ mb: 2 }}>{dispatchState.error.message}</Alert>}
      <Stack direction="row" spacing={2} sx={{ overflowX: 'auto', alignItems: 'flex-start' }}>
        {COLUMNS.map(c => (
          <Column
            key={c.key}
            label={c.label}
            items={byColumn[c.key]}
            dispatchState={dispatchState}
            showLabel={p => !isBlocked(p.status) && p.status !== CANONICAL[c.key]}
          />
        ))}
      </Stack>
      {unplaced.length > 0 && (
        <Box sx={{ mt: 3 }}>
          <Column label="No column" items={unplaced} dispatchState={dispatchState} showLabel={() => true} />
        </Box>
      )}
    </Box>
  );
}
