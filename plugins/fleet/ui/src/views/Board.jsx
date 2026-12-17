import { useEffect, useId, useState } from 'react';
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
import { COLUMNS, columnOf, faultOf, isBlocked, placeOf } from '../columns.js';
import { useUrlParams } from '../urlState.js';

// The Board: one column per cell: label group (columns.js), one card per
// package. A closed issue is not shown, unless it merged (Merged). A package
// with a missing or unknown cell: label is in Backlog, the first column; a
// Backlog card that is a fault (faultOf) carries a warning chip naming why. An
// open issue that is not a package is under Not a package, collapsed. Packages
// come from the shell (GET /api/fleets/:id/packages); tier and attempt come
// from the newest dispatch in GET /api/fleets/:id/sessions.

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

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' };

function prText(pr) {
  return pr ? `${pr.repo}#${pr.number}${pr.isDraft ? ' (draft)' : ''}` : 'no PR';
}

function stampText(stamp) {
  return stamp ? `stamp ${stamp.suite} @ ${String(stamp.sha).slice(0, 7)} (${stamp.current ? 'current' : 'stale'})` : 'no stamp';
}

// PullRequest and Stamp are spans: they share one card line. When the line is
// too narrow the PR is ellipsized first, so the stamp's state stays readable.
function PullRequest({ pr }) {
  if (!pr) return <Typography variant="body2" component="span" color="text.secondary">no PR</Typography>;
  // A tracker URL is untrusted: only http(s) becomes a link.
  if (typeof pr.url === 'string' && /^https?:\/\//i.test(pr.url)) {
    return <Link variant="body2" href={pr.url} target="_blank" rel="noreferrer">{prText(pr)}</Link>;
  }
  return <Typography variant="body2" component="span">{prText(pr)}</Typography>;
}

// The open PR's CI rollup, on its own line under the PR and the stamp.
function CiLine({ pr }) {
  const ci = pr && pr.state === 'OPEN' ? ciSummary(pr.ci) : null;
  if (!ci) return null;
  return (
    <Stack data-line="ci" direction="row" spacing={1} alignItems="center">
      <Chip size="small" variant="outlined" color={ci.color} label={ci.label} title={ci.detail} aria-label={`${ci.label}: ${ci.detail}`} />
      <Typography variant="caption" color="text.secondary" noWrap>{ci.detail}</Typography>
    </Stack>
  );
}

function Stamp({ stamp }) {
  return (
    <Typography variant="body2" component="span" color={!stamp ? 'text.secondary' : stamp.current ? 'success.main' : 'warning.main'}>
      {stampText(stamp)}
    </Typography>
  );
}

// One line, ellipsized; the details toggle lists every entry, one per line.
function WaitsOn({ waits }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <Box>
      <Box data-line="waits" sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5 }}>
        <Typography variant="body2" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }} title={`waits on ${waits.join(', ')}`}>
          {`waits on ${waits.join(', ')}`}
        </Typography>
        <Button
          size="small"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(v => !v)}
          sx={{ p: 0, minWidth: 0, flexShrink: 0, lineHeight: 1.43, textTransform: 'none' }}
        >
          details
        </Button>
      </Box>
      {open && (
        <Box component="ul" id={listId} sx={{ m: 0, pl: 2 }}>
          {waits.map((w, i) => (
            <Typography key={i} component="li" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{w}</Typography>
          ))}
        </Box>
      )}
    </Box>
  );
}

// A compact card: id, #issue and chips; the title, clamped to two lines;
// worker · attempt · tier; PR · stamp; then what it waits on.
function PackageCard({ fleet, p, dispatchState, showLabel, showFault, showFleet }) {
  const waits = waitsOn(p);
  const fault = showFault ? faultOf(p) : null;
  const run = `${p.worker ? `worker ${p.worker}` : 'no worker'} · ${attemptText(dispatchState, p.id)}`;
  const prLine = `${prText(p.pr)} · ${stampText(p.stamp)}`;
  return (
    <Card component="article" aria-label={p.id} variant="outlined">
      <CardContent sx={{ p: 1, '&:last-child': { pb: 1 } }}>
        <Stack data-line="head" direction="row" useFlexGap flexWrap="wrap" columnGap={0.75} rowGap={0.25} alignItems="center">
          <Typography variant="subtitle2" component="span">{p.id}</Typography>
          <Typography variant="body2" component="span" color="text.secondary">{`#${p.issue}`}</Typography>
          {isBlocked(p.status) && <Chip size="small" color="error" label="blocked" />}
          {showLabel && <Chip size="small" variant="outlined" label={p.status || 'no cell: label'} />}
          {fault && <Chip size="small" color="warning" label={fault} sx={{ maxWidth: '100%' }} />}
          {showFleet && <Chip size="small" variant="outlined" color="primary" label={`fleet ${fleet.id}`} />}
        </Stack>
        <Typography
          data-line="title"
          variant="body2"
          title={p.title}
          sx={{ fontWeight: 500, my: 0.25, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
        >
          {p.title}
        </Typography>
        <Typography data-line="run" variant="body2" noWrap title={run}>{run}</Typography>
        <Typography data-line="pr" variant="body2" component="div" title={prLine} sx={{ display: 'flex', whiteSpace: 'pre' }}>
          <Box component="span" sx={{ ...ELLIPSIS, flexShrink: 1000 }}><PullRequest pr={p.pr} /></Box>
          <Box component="span" sx={{ flexShrink: 0 }}>{' · '}</Box>
          <Box component="span" sx={ELLIPSIS}><Stamp stamp={p.stamp} /></Box>
        </Typography>
        <CiLine pr={p.pr} />
        {waits.length > 0 && <WaitsOn waits={waits} />}
        <DispatchButton fleet={fleet} p={p} />
      </CardContent>
    </Card>
  );
}

// A card shows its cell: label when it is not its column's own. In Backlog it
// never does: there the fault chip names an unknown label.
const CANONICAL = { queued: 'cell:queued', active: 'cell:active', review: 'cell:awaiting-review', merged: 'cell:merged' };

// items are { fleet, p }; dispatch maps a fleet id to its dispatch state.
function Column({ label, items, dispatch, showLabel, showFault = false, showFleet }) {
  return (
    <Box component="section" aria-label={label} sx={{ flex: 1, minWidth: 240 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`${label} (${items.length})`}</Typography>
      <Stack spacing={0.75}>
        {items.map(({ fleet, p }) => (
          <PackageCard
            key={`${fleet.id}/${p.issue}`}
            fleet={fleet}
            p={p}
            dispatchState={dispatch[fleet.id] || { status: 'loading' }}
            showLabel={showLabel(p)}
            showFault={showFault}
            showFleet={showFleet}
          />
        ))}
      </Stack>
    </Box>
  );
}

// Each fleet's dispatch history, keyed by fleet id. A GitHub peer's sessions
// are on its own machine: there is no dispatch history to read here. A drop
// fleet's snapshot carries its sessions, read as a local fleet's are.
const githubPeer = f => f.peer && !f.drop;
function useDispatches(fleets) {
  const [dispatch, setDispatch] = useState({});
  const key = fleets.map(f => `${f.id}:${githubPeer(f) ? 1 : 0}`).join(',');
  useEffect(() => {
    let live = true;
    const set = (id, state) => { if (live) setDispatch(d => ({ ...d, [id]: state })); };
    setDispatch(Object.fromEntries(fleets.map(f => [f.id, { status: githubPeer(f) ? 'peer' : 'loading' }])));
    for (const f of fleets) {
      if (githubPeer(f)) continue;
      get(`/api/fleets/${encodeURIComponent(f.id)}/sessions`).then(
        s => set(f.id, { status: 'ok', dispatches: (s && s.dispatches) || {} }),
        e => set(f.id, { status: 'error', error: e }),
      );
    }
    return () => { live = false; };
    // key names every fleet and whether it is a GitHub peer: the reads depend on nothing else.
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
  // Not a package shown is other=1 in the URL fragment (urlState.js), written
  // in place, so a reload keeps it.
  const [params, setParams] = useUrlParams();
  const showOther = params.other === '1';
  const toggleOther = () => setParams({ other: showOther ? null : '1' });

  const byColumn = Object.fromEntries(COLUMNS.map(c => [c.key, []]));
  const other = [];
  for (const e of loaded) {
    for (const p of e.data.packages) {
      const place = placeOf(p);
      if (place === null) continue;
      const list = place === 'other' ? other : byColumn[place];
      list.push({ fleet: e.fleet, p });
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
            showLabel={c.key === 'backlog' ? () => false : p => !isBlocked(p.status) && p.status !== CANONICAL[c.key]}
            showFault={c.key === 'backlog'}
          />
        ))}
      </Stack>
      {other.length > 0 && (
        <Box sx={{ mt: 3 }}>
          <Button size="small" aria-expanded={showOther} onClick={toggleOther}>
            {`${showOther ? 'Hide' : 'Show'} Not a package (${other.length})`}
          </Button>
          {showOther && (
            <Box sx={{ mt: 1 }}>
              <Column label="Not a package" items={other} dispatch={dispatch} showFleet={showFleet} showLabel={() => false} />
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
Board.allFleets = true;
