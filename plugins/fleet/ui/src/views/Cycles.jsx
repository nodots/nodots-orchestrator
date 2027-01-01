import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { get } from '../api.js';
import { PeerNote } from '../components/FleetGroup.jsx';
import Loading from '../components/Loading.jsx';

// The Cycles view: the counts charts over the cycle records in
// <stateDir>/cycles/, from GET /api/fleets/:id/cycles (newest first,
// src/ui/model.js). A record's sections are not shown here: each cycle posts
// its report on the epic, and the record files are in <stateDir>/cycles/.

// The chart's series: one small chart each, each on its own scale.
const SERIES = [
  { key: 'merged', label: 'Merged' },
  { key: 'awaitingReview', label: 'Awaiting review' },
  { key: 'active', label: 'Active' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'queued', label: 'Queued' },
];

// The chart's drawing space. The SVG is drawn at 100% of its figure's width and
// scales this box to fit, so marks and text keep their proportions; its height
// follows the box's aspect ratio and is never under MIN_H px.
const W = 640;
const H = 200;
const MIN_H = 200;
const FONT = 12;
const PAD = { top: 12, right: 8, bottom: 24, left: 28 };

// One series over every record, oldest left. Its y scale runs from 0 to its
// own maximum. A record without the count is a hollow marker below the axis,
// titled "no count", never plotted as a value.
function SeriesChart({ label, field, records }) {
  const { palette } = useTheme();
  const values = records.map(r => (r.counts && typeof r.counts[field] === 'number' ? r.counts[field] : null));
  const counted = values.filter(v => v !== null);
  const max = Math.max(0, ...counted);
  const span = max || 1;
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const x = i => PAD.left + (records.length === 1 ? iw / 2 : (i * iw) / (records.length - 1));
  const y = v => PAD.top + ih - (v * ih) / span;
  const segments = [];
  let run = [];
  values.forEach((v, i) => {
    if (v === null) { if (run.length) segments.push(run); run = []; }
    else run.push(`${x(i)},${y(v)}`);
  });
  if (run.length) segments.push(run);
  const baseline = PAD.top + ih;
  const below = baseline + 7;
  return (
    <Paper component="figure" aria-label={label} variant="outlined" sx={{ m: 0, p: 1 }}>
      <Typography component="figcaption" variant="caption" color="text.secondary">{label}</Typography>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', height: 'auto', minHeight: MIN_H }}>
        <line data-testid="baseline" x1={PAD.left} x2={W - PAD.right} y1={baseline} y2={baseline} stroke={palette.divider} strokeWidth="1" />
        <text x={PAD.left - 4} y={PAD.top + 4} fontSize={FONT} textAnchor="end" fill={palette.text.secondary} data-testid="y-max">{counted.length ? max : '–'}</text>
        <text x={PAD.left - 4} y={baseline + 4} fontSize={FONT} textAnchor="end" fill={palette.text.secondary}>0</text>
        <text x={PAD.left} y={H - 2} fontSize={FONT} fill={palette.text.secondary}>{records.length ? String(records[0].at || '').slice(0, 10) : ''}</text>
        <text x={W - PAD.right} y={H - 2} fontSize={FONT} textAnchor="end" fill={palette.text.secondary}>{records.length > 1 ? String(records[records.length - 1].at || '').slice(0, 10) : ''}</text>
        {segments.filter(s => s.length > 1).map((s, i) => (
          <polyline key={i} points={s.join(' ')} fill="none" stroke={palette.primary.main} strokeWidth="2" strokeLinejoin="round" />
        ))}
        {values.map((v, i) => (
          <g key={i} data-testid="point">
            <title>{`${records[i].name || records[i].cycleId}: ${v === null ? 'no count' : v}`}</title>
            {/* A hit target larger than the mark, for the hover title. */}
            <circle cx={x(i)} cy={v === null ? below : y(v)} r="8" fill="transparent" />
            {v === null
              ? <circle data-testid="mark" cx={x(i)} cy={below} r="3" fill={palette.background.paper} stroke={palette.text.disabled} strokeWidth="1.5" />
              : <circle data-testid="mark" cx={x(i)} cy={y(v)} r="4" fill={palette.primary.main} stroke={palette.background.paper} strokeWidth="2" />}
          </g>
        ))}
      </svg>
    </Paper>
  );
}

function CountsChart({ records }) {
  const oldestFirst = records.slice().reverse();
  return (
    <Box component="section" aria-label="Counts per cycle" sx={{ mb: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>Counts per cycle</Typography>
      {/* The charts fill the content width: one per row, two per row at 1200 px and over. */}
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'minmax(0, 1fr)', '@media (min-width: 1200px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }}>
        {SERIES.map(s => <SeriesChart key={s.key} label={s.label} field={s.key} records={oldestFirst} />)}
      </Box>
    </Box>
  );
}

// The counts over all fleets, oldest first (each fleet's records come newest
// first, as the route returns them). A point is the sum over fleets at that
// time: each fleet counts with its newest record at or before it, and adds
// nothing before its first. A fleet whose newest record has no count for a
// series adds nothing to it, never 0; a point no fleet has a count for is "no
// count". A point is named for the fleet and cycle that moved it, so two
// fleets with the same cycle id are two points.
export function sumOverFleets(perFleet) {
  const events = [];
  perFleet.forEach(({ id, cycles }, order) => {
    cycles.slice().reverse().forEach((r, n) => events.push({ id, r, order, n }));
  });
  events.sort((a, b) => {
    const x = String(a.r.at || '');
    const y = String(b.r.at || '');
    if (x !== y) return x < y ? -1 : 1;
    return a.order - b.order || a.n - b.n;
  });
  const newest = new Map();
  return events.map(({ id, r }) => {
    newest.set(id, r);
    const counts = {};
    for (const { key } of SERIES) {
      let sum = null;
      for (const rec of newest.values()) {
        const v = rec.counts && rec.counts[key];
        if (typeof v === 'number') sum = (sum || 0) + v;
      }
      if (sum !== null) counts[key] = sum;
    }
    return { cycleId: r.cycleId, name: `${id} ${r.cycleId}, total`, at: r.at, counts };
  }).reverse();
}

// With all (the shell's "All fleets" entries): one set of charts over every
// fleet shown. A fleet whose records cannot be read is named with its error
// and left out; a GitHub peer has no records here.
function AllCycles({ entries }) {
  const readable = entries.filter(e => !e.fleet.peer || e.fleet.drop);
  const peers = entries.filter(e => e.fleet.peer && !e.fleet.drop);
  const key = readable.map(e => e.fleet.id).join('\n');
  const [state, setState] = useState({ status: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    Promise.all(readable.map(e => get(`/api/fleets/${encodeURIComponent(e.fleet.id)}/cycles`).then(
      d => ({ id: e.fleet.id, cycles: d.cycles }),
      error => ({ id: e.fleet.id, error }),
    ))).then(results => { if (live) setState({ status: 'ok', results }); });
    return () => { live = false; };
  }, [key]);

  if (state.status === 'loading') return <Loading label="loading cycles" />;
  const failed = state.results.filter(r => r.error);
  const read = state.results.filter(r => !r.error);
  const points = sumOverFleets(read);
  const left = [
    ...failed.map(r => `${r.id} (unreadable)`),
    ...peers.map(e => `${e.fleet.id} (a peer)`),
  ];
  return (
    <>
      {failed.map(r => <Alert key={r.id} severity="error" sx={{ mb: 1 }}>{`fleet ${r.id}: ${r.error.message}`}</Alert>)}
      {peers.length > 0 && (
        <PeerNote>{`A peer, read-only from GitHub, has no cycle records here, so it is not in the charts: ${peers.map(e => e.fleet.id).join(', ')}.`}</PeerNote>
      )}
      {points.length === 0
        ? <Typography color="text.secondary">no cycle records yet</Typography>
        : (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }} data-testid="charts-scope">
              {`Total over ${read.map(r => r.id).join(', ')}.${left.length ? ` Left out: ${left.join(', ')}.` : ''}`}
            </Typography>
            <CountsChart records={points} />
          </>
        )}
    </>
  );
}

// One fleet's charts, or with all the one summed set over every fleet. A drop
// fleet's are its snapshot's records, read-only. A peer has no records here:
// its one line says so.
export default function Cycles({ fleet, all }) {
  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Cycles</Typography>
      {all
        ? <AllCycles entries={all} />
        : fleet.peer && !fleet.drop
          ? <PeerNote>A peer, read-only from GitHub: its cycle records are on its own machine, so there is no chart here.</PeerNote>
          : <FleetCycles fleet={fleet} readOnly={Boolean(fleet.drop)} />}
    </Box>
  );
}
Cycles.allFleets = true;

// readOnly: a drop fleet's, headed by the drop note; the view has no action to
// remove. The view reads no URL parameter: an old link with outcome or cycle
// in it opens the charts.
function FleetCycles({ fleet, readOnly = false }) {
  const [state, setState] = useState({ status: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    get(`/api/fleets/${encodeURIComponent(fleet.id)}/cycles`).then(
      d => { if (live) setState({ status: 'ok', cycles: d.cycles }); },
      e => { if (live) setState({ status: 'error', error: e }); },
    );
    return () => { live = false; };
  }, [fleet.id]);

  let body;
  if (state.status === 'loading') body = <Loading label="loading cycles" />;
  else if (state.status === 'error') body = <Alert severity="error">{state.error.message}</Alert>;
  else if (state.cycles.length === 0) body = <Typography color="text.secondary">no cycle records yet</Typography>;
  else body = <CountsChart records={state.cycles} />;

  if (!readOnly) return body;
  return (
    <>
      <PeerNote drop />
      {body}
    </>
  );
}
