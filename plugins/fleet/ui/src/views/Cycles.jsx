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

// The series: one stat card each, each line on its own scale.
const SERIES = [
  { key: 'merged', label: 'Merged' },
  { key: 'awaitingReview', label: 'Awaiting review' },
  { key: 'active', label: 'Active' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'queued', label: 'Queued' },
];

// The line's drawing space: x and y both run 0 to 100, stretched to fill the
// card behind its text (preserveAspectRatio none, a stroke that does not scale).
// Its opacity keeps the card's text at least 4.5:1 over it in both modes
// (test/cycles.test.jsx).
export const LINE_OPACITY = 0.35;
// The card's height, and the room the line keeps from its edge.
const CARD_H = 120;
const INSET = 8;
// The change is the newest count less the one this many records back.
const CHANGE_OVER = 10;

const ARROWS = { up: '↑', down: '↓', flat: '→' };

// The newest count and the change behind it, or null for either when no record
// has a count, or when the newest counted record is the only one to compare.
// The change compares with the record CHANGE_OVER back, or the first one with a
// count after that point; its cycle count is the records between the two.
function summarize(values) {
  let newest = -1;
  values.forEach((v, i) => { if (v !== null) newest = i; });
  if (newest < 0) return { count: null, change: null };
  let base = Math.max(0, newest - CHANGE_OVER);
  while (values[base] === null) base += 1;
  if (base === newest) return { count: values[newest], change: null };
  return { count: values[newest], change: { delta: values[newest] - values[base], cycles: newest - base } };
}

const signed = d => (d > 0 ? `+${d}` : d < 0 ? `-${-d}` : '0');
const when = at => `${String(at).slice(0, 10)} ${String(at).slice(11, 16)} UTC`;

// One series over every record, oldest left, as a stat card: its newest count
// and the change, with the line behind them. Its y scale runs from 0 to its own
// maximum. A record without the count breaks the line and is never plotted as a
// value. Hovering the card, or focusing it and using the arrow keys, marks a
// record and reads out its count, cycle and time.
function SeriesChart({ label, field, records }) {
  const { palette } = useTheme();
  const [active, setActive] = useState(null);
  const n = records.length;
  const values = records.map(r => (r.counts && typeof r.counts[field] === 'number' ? r.counts[field] : null));
  const max = Math.max(0, ...values.filter(v => v !== null));
  const span = max || 1;
  const x = i => (n === 1 ? 50 : (i * 100) / (n - 1));
  const y = v => 100 - (v * 100) / span;
  const segments = [];
  let run = [];
  values.forEach((v, i) => {
    if (v === null) { if (run.length) segments.push(run); run = []; }
    else run.push([x(i), y(v)]);
  });
  if (run.length) segments.push(run);
  const { count, change } = summarize(values);

  const move = e => {
    const box = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - box.left - INSET) / (box.width - 2 * INSET);
    setActive(Math.round(Math.min(1, Math.max(0, f)) * (n - 1)));
  };
  const key = e => {
    const last = n - 1;
    const at = active === null ? last : active;
    const next = { ArrowLeft: Math.max(0, at - 1), ArrowRight: Math.min(last, at + 1), Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
  };
  const rec = active === null ? null : records[active];
  const shown = active === null ? null : values[active];

  return (
    <Paper
      component="figure"
      aria-label={label}
      variant="outlined"
      tabIndex={0}
      onMouseMove={move}
      onMouseLeave={() => setActive(null)}
      onFocus={() => setActive(a => (a === null ? n - 1 : a))}
      onBlur={() => setActive(null)}
      onKeyDown={key}
      sx={{ m: 0, height: CARD_H, position: 'relative', overflow: 'hidden', '&:focus-visible': { outline: `2px solid ${palette.primary.main}`, outlineOffset: 2 } }}
    >
      <Box sx={{ position: 'absolute', inset: INSET }}>
        <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ display: 'block', overflow: 'visible' }} aria-hidden="true">
          {segments.map((s, i) => (
            <polyline
              key={i}
              data-testid="line"
              // A lone value is a line of one point twice: a round dot.
              points={(s.length === 1 ? [s[0], s[0]] : s).map(p => p.join(',')).join(' ')}
              fill="none"
              stroke={palette.primary.main}
              strokeOpacity={LINE_OPACITY}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {values.map((v, i) => (
            <g key={i} data-testid="point"><title>{`${records[i].name || records[i].cycleId}: ${v === null ? 'no count' : v}`}</title></g>
          ))}
        </svg>
        {shown !== null && (
          <Box data-testid="marker" sx={{ position: 'absolute', left: `${x(active)}%`, top: `${y(shown)}%`, width: 10, height: 10, ml: '-5px', mt: '-5px', borderRadius: '50%', bgcolor: 'primary.main', border: 2, borderColor: 'background.paper', pointerEvents: 'none' }} />
        )}
      </Box>
      <Box sx={{ position: 'relative', px: 1.5, pt: 1, pointerEvents: 'none' }}>
        <Typography data-testid="label" variant="caption" color="text.secondary" component="div">{label}</Typography>
        <Typography data-testid="count" variant="h4" component="div" sx={{ fontWeight: 'bold' }}>{count === null ? '–' : count}</Typography>
        {change && (
          <Typography data-testid="change" variant="caption" color="text.secondary" component="div">
            {`${ARROWS[change.delta > 0 ? 'up' : change.delta < 0 ? 'down' : 'flat']} ${signed(change.delta)} over the last ${change.cycles} ${change.cycles === 1 ? 'cycle' : 'cycles'}`}
          </Typography>
        )}
      </Box>
      {rec && (
        <Typography data-testid="readout" variant="caption" component="div" sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, px: 1.5, py: 0.5, bgcolor: 'background.paper', wordBreak: 'break-word', pointerEvents: 'none' }}>
          {`${shown === null ? 'no count' : shown} · ${rec.name || rec.cycleId} · ${when(rec.at)}`}
        </Typography>
      )}
    </Paper>
  );
}

function CountsChart({ records }) {
  const oldestFirst = records.slice().reverse();
  return (
    <Box component="section" aria-label="Counts per cycle" sx={{ mb: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>Counts per cycle</Typography>
      {/* Five cards in a row from 1200 px, three from 900, two from 600, one below. */}
      <Box sx={{
        display: 'grid',
        gap: 2,
        gridTemplateColumns: 'minmax(0, 1fr)',
        '@media (min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
        '@media (min-width: 900px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
        '@media (min-width: 1200px)': { gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' },
      }}
      >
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
