import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { get, send } from '../api.js';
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

// What one launch run did, from the route's answer (routes/launch.js): the
// package is dispatched only when `fleet launch` exited 0 and launched it.
export function launchOutcome(r, issue) {
  const report = (r && r.report) || {};
  const launched = Array.isArray(report.launched) && report.launched.some(l => l.issue === issue);
  if (r && r.exit === 0 && launched) return { ok: true, text: `dispatched in cycle ${r.cycleId}` };
  const alarms = (Array.isArray(report.alarms) ? report.alarms : []).map(a => `${a.code}: ${a.detail}`);
  // stdout is the JSON report, read above; only stderr is shown as text.
  const why = alarms.length ? alarms.join('; ') : (r && (r.stderrTail || '').trim()) || 'nothing launched';
  const exit = r && r.timedOut ? 'timed out' : `exit ${r ? r.exit : 'unknown'}`;
  return { ok: false, text: `not dispatched (${exit}): ${why}` };
}

// Dispatch for a package the read model marks launchable: POST
// /api/fleets/:id/actions/launch { issue }, which runs `fleet launch <issue>
// --apply`. Rendered for launchable packages only. Once a launch succeeds the
// button is disabled while it stays mounted; the packages are not read again,
// so a remounted button is enabled, and the server refuses a second launch
// (409: the package has a session).
export function DispatchButton({ fleet, p }) {
  const [state, setState] = useState({ status: 'idle' });
  if (!p.launchable) return null;
  const dispatch = () => {
    setState({ status: 'running' });
    send('POST', `/api/fleets/${encodeURIComponent(fleet.id)}/actions/launch`, { issue: p.issue }).then(
      r => setState({ status: 'done', ...launchOutcome(r, p.issue) }),
      e => setState({ status: 'done', ok: false, text: e.message }),
    );
  };
  const disabled = state.status === 'running' || (state.status === 'done' && state.ok);
  return (
    <Box sx={{ mt: 1 }}>
      <Button size="small" variant="contained" aria-label={`Dispatch ${p.id}`} disabled={disabled} onClick={dispatch}>
        {state.status === 'running' ? 'Dispatching…' : 'Dispatch'}
      </Button>
      {state.status === 'done' && (
        <Typography variant="body2" role="status" color={state.ok ? 'success.main' : 'error.main'} sx={{ mt: 0.5 }}>{state.text}</Typography>
      )}
    </Box>
  );
}

function attemptText(dispatchState, id) {
  if (dispatchState.status === 'loading') return 'attempt loading';
  if (dispatchState.status === 'error') return 'attempt unknown';
  if (dispatchState.status === 'peer') return 'attempt on the peer\'s machine';
  const list = dispatchState.dispatches[id];
  if (!Array.isArray(list) || list.length === 0) return 'not dispatched';
  const last = list[list.length - 1];
  return `attempt ${last.n} · tier ${last.tier}`;
}

// The PR head's check rollup: failing when any check fails, running while any
// is pending, passing when all pass. Nothing when the forge reports none.
const CI_LOOK = {
  fail: { word: 'failing', color: 'error' },
  pending: { word: 'running', color: 'warning' },
  pass: { word: 'passing', color: 'success' },
};
export function ciSummary(ci) {
  if (!ci) return null;
  const total = ci.pass + ci.fail + ci.pending;
  const key = ci.fail > 0 || ci.state === 'FAILURE' || ci.state === 'ERROR' ? 'fail'
    : ci.pending > 0 || ci.state === 'PENDING' || ci.state === 'EXPECTED' ? 'pending' : 'pass';
  const parts = [`${ci.pass} pass`];
  if (ci.fail) parts.push(`${ci.fail} fail`);
  if (ci.pending) parts.push(`${ci.pending} pending`);
  return { ...CI_LOOK[key], key, label: `CI ${CI_LOOK[key].word}`, detail: `${parts.join(', ')} of ${total}` };
}

function PullRequest({ pr }) {
  if (!pr) return <Typography variant="body2" color="text.secondary">no PR</Typography>;
  const text = `${pr.repo}#${pr.number}${pr.isDraft ? ' (draft)' : ''}`;
  const ci = pr.state === 'OPEN' ? ciSummary(pr.ci) : null;
  // A tracker URL is untrusted: only http(s) becomes a link.
  const link = typeof pr.url === 'string' && /^https?:\/\//i.test(pr.url)
    ? <Link variant="body2" href={pr.url} target="_blank" rel="noreferrer">{text}</Link>
    : <Typography variant="body2" component="span">{text}</Typography>;
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
      {link}
      {ci && <Chip size="small" variant="outlined" color={ci.color} label={ci.label} title={ci.detail} aria-label={`${ci.label}: ${ci.detail}`} />}
      {ci && <Typography variant="caption" color="text.secondary">{ci.detail}</Typography>}
    </Stack>
  );
}

function Stamp({ stamp }) {
  if (!stamp) return <Typography variant="body2" color="text.secondary">no stamp</Typography>;
  return (
    <Typography variant="body2" color={stamp.current ? 'success.main' : 'warning.main'}>
      {`stamp ${stamp.suite} @ ${String(stamp.sha).slice(0, 7)} (${stamp.current ? 'current' : 'stale'})`}
    </Typography>
  );
}

function PackageCard({ fleet, p, dispatchState, showLabel, showFleet }) {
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
        {showFleet && <Chip size="small" variant="outlined" color="primary" label={`fleet ${fleet.id}`} sx={{ mb: 0.5 }} />}
        <Typography variant="body1" sx={{ mb: 1 }}>{p.title}</Typography>
        <Typography variant="body2">{p.worker ? `worker ${p.worker}` : 'no worker'}</Typography>
        <Typography variant="body2">{attemptText(dispatchState, p.id)}</Typography>
        <PullRequest pr={p.pr} />
        <Stamp stamp={p.stamp} />
        {waits.length > 0 && (
          <Typography variant="body2" color="text.secondary">{`waits on ${waits.join(', ')}`}</Typography>
        )}
        <DispatchButton fleet={fleet} p={p} />
      </CardContent>
    </Card>
  );
}

const CANONICAL = { queued: 'cell:queued', active: 'cell:active', review: 'cell:awaiting-review', merged: 'cell:merged' };

// items are { fleet, p }; dispatch maps a fleet id to its dispatch state.
function Column({ label, items, dispatch, showLabel, showFleet }) {
  return (
    <Box component="section" aria-label={label} sx={{ flex: 1, minWidth: 240 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`${label} (${items.length})`}</Typography>
      <Stack spacing={1}>
        {items.map(({ fleet, p }) => (
          <PackageCard
            key={`${fleet.id}/${p.issue}`}
            fleet={fleet}
            p={p}
            dispatchState={dispatch[fleet.id] || { status: 'loading' }}
            showLabel={showLabel(p)}
            showFleet={showFleet}
          />
        ))}
      </Stack>
    </Box>
  );
}

// Each fleet's dispatch history, keyed by fleet id. A peer's sessions are on
// its own machine: there is no dispatch history to read here.
function useDispatches(fleets) {
  const [dispatch, setDispatch] = useState({});
  const key = fleets.map(f => `${f.id}:${f.peer ? 1 : 0}`).join(',');
  useEffect(() => {
    let live = true;
    const set = (id, state) => { if (live) setDispatch(d => ({ ...d, [id]: state })); };
    setDispatch(Object.fromEntries(fleets.map(f => [f.id, { status: f.peer ? 'peer' : 'loading' }])));
    for (const f of fleets) {
      if (f.peer) continue;
      get(`/api/fleets/${encodeURIComponent(f.id)}/sessions`).then(
        s => set(f.id, { status: 'ok', dispatches: (s && s.dispatches) || {} }),
        e => set(f.id, { status: 'error', error: e }),
      );
    }
    return () => { live = false; };
    // key names every fleet and whether it is a peer: the reads depend on nothing else.
  }, [key]);
  return dispatch;
}

// One fleet's board, or with all (the shell's "All fleets" entries) one board
// of every fleet's packages, each card naming its fleet. A fleet whose
// packages did not load shows its error above the columns.
export default function Board({ fleet, packages, all }) {
  const loaded = all ? all.filter(e => e.status === 'ok') : [{ fleet, data: packages }];
  const failed = all ? all.filter(e => e.status === 'error') : [];
  const dispatch = useDispatches(loaded.map(e => e.fleet));

  const byColumn = Object.fromEntries(COLUMNS.map(c => [c.key, []]));
  const unplaced = [];
  for (const e of loaded) {
    for (const p of e.data.packages) {
      const col = columnOf(p.status);
      (col ? byColumn[col] : unplaced).push({ fleet: e.fleet, p });
    }
  }
  const errors = loaded.filter(e => dispatch[e.fleet.id] && dispatch[e.fleet.id].status === 'error');
  const showFleet = Boolean(all);

  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Board</Typography>
      {failed.map(e => (
        <Alert key={e.fleet.id} severity="error" sx={{ mb: 2 }}>{`fleet ${e.fleet.id}: ${e.error.message}`}</Alert>
      ))}
      {errors.map(e => (
        <Alert key={e.fleet.id} severity="error" sx={{ mb: 2 }}>
          {all ? `fleet ${e.fleet.id}: ${dispatch[e.fleet.id].error.message}` : dispatch[e.fleet.id].error.message}
        </Alert>
      ))}
      <Stack direction="row" spacing={2} sx={{ overflowX: 'auto', alignItems: 'flex-start' }}>
        {COLUMNS.map(c => (
          <Column
            key={c.key}
            label={c.label}
            items={byColumn[c.key]}
            dispatch={dispatch}
            showFleet={showFleet}
            showLabel={p => !isBlocked(p.status) && p.status !== CANONICAL[c.key]}
          />
        ))}
      </Stack>
      {unplaced.length > 0 && (
        <Box sx={{ mt: 3 }}>
          <Column label="No column" items={unplaced} dispatch={dispatch} showFleet={showFleet} showLabel={() => true} />
        </Box>
      )}
    </Box>
  );
}
Board.allFleets = true;
