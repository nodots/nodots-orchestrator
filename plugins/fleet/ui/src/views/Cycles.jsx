import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { get } from '../api.js';
import { useUrlParams } from '../urlState.js';
import FleetGroup, { PeerNote } from '../components/FleetGroup.jsx';
import Loading from '../components/Loading.jsx';

// The Cycles view: the cycle records in <stateDir>/cycles/, from
// GET /api/fleets/:id/cycles (newest first, src/ui/model.js). A counts chart
// over every record, a list filtered by outcome, and the selected record's
// counts and report sections. The sections and their lines follow the text
// report the cycle posts to the epic (src/report.js render).

// The chart's series: one small chart each, each on its own scale.
const SERIES = [
  { key: 'merged', label: 'Merged' },
  { key: 'awaitingReview', label: 'Awaiting review' },
  { key: 'active', label: 'Active' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'queued', label: 'Queued' },
];

// The counts in the report's order and words; wipFree and wipCap are one entry.
const COUNT_LABELS = [
  ['open', 'open'], ['queued', 'queued'], ['active', 'active'], ['awaitingReview', 'awaiting-review'],
  ['blocked', 'blocked'], ['merged', 'merged'], ['live', 'live sessions'], ['wipFree', 'WIP free'],
  ['awaitingLab', 'awaiting-lab'], ['verifying', 'verifying'], ['awaitingReviewer', 'awaiting-reviewer'], ['reviewing', 'reviewing'],
];

const issueRef = n => (n ? ` (#${n})` : '');
const withDetail = d => (d ? ` — ${d}` : '');
const prLine = v => `${v.target}#${v.pr}: ${v.action}${withDetail(v.detail)}`;
const list = v => (Array.isArray(v) ? v : []);

function standardsNote(s) {
  if (s === 'off') return ' · standards: off';
  if (!s || typeof s !== 'object') return '';
  return ` · standards: ${s.checks.join(', ')} (${s.applicable} of ${s.rules} rules in lane)`;
}

// Each titled section: the record fields it reads, and its lines. A section
// with no lines is not shown.
const SECTIONS = [
  { title: 'Movement', keys: ['movement'], lines: r => list(r.movement).map(m => `${m.package}${issueRef(m.issue)}: ${m.artifact.type} ${m.artifact.ref}${withDetail(m.artifact.detail)}`) },
  { title: 'Alarms', keys: ['alarms'], lines: r => list(r.alarms).map(a => `${a.code}${issueRef(a.issue)}: ${a.detail}`) },
  {
    title: 'Launched', keys: ['launched'],
    lines: r => list(r.launched).map(l => `${l.id}${issueRef(l.issue)} → worker:${l.worker} ${l.mode} tier=${l.tier} attempt=${l.attempt} on ${l.branch}${l.ci && l.ci.gate === 'external' ? ` · CI external: ${l.ci.verifiedBy}` : ''}${standardsNote(l.standards)}`),
  },
  { title: 'Reaped', keys: ['reaped'], lines: r => list(r.reaped).map(x => `${x.id}${issueRef(x.issue)} attempt ${x.attempt}: ${x.outcome}${withDetail(x.detail)}`) },
  { title: 'Escalations', keys: ['escalations'], lines: r => list(r.escalations).map(e => `ESCALATE ${e.package} n=${e.n} ${e.from}->${e.to} reason=${e.reason}`) },
  { title: 'Verify', keys: ['verify'], lines: r => list(r.verify).map(prLine) },
  { title: 'Review', keys: ['review'], lines: r => list(r.review).map(prLine) },
  { title: 'Merged', keys: ['merge'], lines: r => list(r.merge).filter(m => m.action === 'merged' || m.action === 'would-merge').map(prLine) },
  { title: 'Not merged', keys: ['merge'], lines: r => list(r.merge).filter(m => m.action !== 'merged' && m.action !== 'would-merge').map(prLine) },
  { title: 'Ready for review', keys: ['ready'], lines: r => list(r.ready).filter(x => x.ready).map(x => `${x.target}#${x.pr}: ${x.state}${x.change && x.change !== 'none' ? ` (${x.change})` : ''}`) },
  { title: 'Parked (coordinator decision needed)', keys: ['parked'], lines: r => list(r.parked).map(p => `${p.id}${issueRef(p.issue)}: ${p.detail}`) },
  { title: 'Held', keys: ['held'], lines: r => list(r.held).map(h => `${h.id}${issueRef(h.number)}: ${h.why}`) },
  { title: 'Promoted to cell:queued', keys: ['promoted'], lines: r => list(r.promoted).map(p => `${p.id}${issueRef(p.number)}`) },
  { title: 'Assigned', keys: ['assigned'], lines: r => list(r.assigned).map(a => `#${a.number}→worker:${a.worker}`) },
  // The assign stage's rows other than an assignment (cycle.js assignHeld); the text report leaves them out.
  { title: 'Not assigned', keys: ['assignHeld'], lines: r => list(r.assignHeld).map(a => `#${a.number}${a.worker ? ` worker:${a.worker}` : ''}: ${a.action}${withDetail(a.why)}`) },
  { title: 'Labels derived', keys: ['sync'], lines: r => list(r.sync && r.sync.changes).map(s => `#${s.number} ${s.from || 'none'}→${s.to}`) },
  { title: 'Latched', keys: ['latched'], lines: r => (r.latched ? [`${r.latched.reason}; run \`fleet resume --reason ...\` to continue`] : []) },
];

// Fields shown in the header or the counts, not as sections.
const HEADER = new Set(['cycleId', 'at', 'dryRun', 'outcome', 'counts', 'streak']);
const TITLED = new Set(SECTIONS.flatMap(s => s.keys));

function isEmpty(v) {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

// recordSections(r) -> [{ title, lines }]: each non-empty section of the
// record, in report order. A field this view has no title for is shown by its
// key, one JSON line per entry, so a record never carries a section the view drops.
export function recordSections(r) {
  const out = [];
  for (const s of SECTIONS) {
    const lines = s.lines(r);
    if (lines.length) out.push({ title: s.title, lines });
  }
  for (const [key, v] of Object.entries(r)) {
    if (HEADER.has(key) || TITLED.has(key) || isEmpty(v)) continue;
    out.push({ title: key, lines: (Array.isArray(v) ? v : [v]).map(x => (typeof x === 'string' ? x : JSON.stringify(x))) });
  }
  return out;
}

// countLines(counts) -> the record's counts as lines, WIP as free/cap.
export function countLines(c) {
  if (!c || typeof c !== 'object') return [];
  const out = [];
  for (const [k, label] of COUNT_LABELS) {
    if (c[k] === undefined) continue;
    out.push(k === 'wipFree' && c.wipCap !== undefined ? `${label} ${c[k]}/${c.wipCap}` : `${label} ${c[k]}`);
  }
  if (c.wipCap !== undefined && c.wipFree === undefined) out.push(`WIP cap ${c.wipCap}`);
  // A count this view has no word for is shown by its key.
  const known = new Set([...COUNT_LABELS.map(([k]) => k), 'wipCap']);
  for (const [k, v] of Object.entries(c)) if (!known.has(k)) out.push(`${k} ${v}`);
  return out;
}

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
          <g key={records[i].cycleId} data-testid="point">
            <title>{`${records[i].cycleId}: ${v === null ? 'no count' : v}`}</title>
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

function Section({ title, lines }) {
  return (
    <Box component="section" aria-label={title} sx={{ mb: 2 }}>
      <Typography variant="subtitle2" component="h4">{title}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 3 }}>
        {lines.map((l, i) => <Typography key={i} component="li" variant="body2">{l}</Typography>)}
      </Box>
    </Box>
  );
}

function Detail({ r }) {
  const counts = countLines(r.counts);
  // Movement leads, as in the report; the counts follow it, then the rest.
  const secs = recordSections(r);
  const movement = secs.filter(s => s.title === 'Movement');
  const rest = secs.filter(s => s.title !== 'Movement');
  return (
    <Paper component="section" aria-label={`Cycle ${r.cycleId}`} variant="outlined" sx={{ p: 2, flex: 1, minWidth: 320 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="h6" component="h3">{r.cycleId}</Typography>
        <Chip size="small" label={r.outcome || 'no outcome'} />
        {r.dryRun && <Chip size="small" variant="outlined" label="dry run" />}
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{`${r.at} · streak ${r.streak}`}</Typography>
      {movement.map(s => <Section key={s.title} title={s.title} lines={s.lines} />)}
      <Box component="section" aria-label="Counts" sx={{ mb: 2 }}>
        <Typography variant="subtitle2" component="h4">Counts</Typography>
        <Typography variant="body2">{counts.length ? counts.join(' · ') : 'no counts in this record'}</Typography>
      </Box>
      {rest.map(s => <Section key={s.title} title={s.title} lines={s.lines} />)}
    </Paper>
  );
}

// summaryLines(s) -> [{ title, lines }]: the sections of a peer's cycle summary
// (U3.1): its alarms and its launches, each section shown when it has lines.
export function summaryLines(s) {
  const out = [];
  const alarms = list(s.alarms).map(a => `${a.code}${issueRef(a.issue)}${a.detail ? `: ${a.detail}` : ''}`);
  const launched = list(s.launched).map(l => `${l.id}${issueRef(l.issue)} → worker:${l.worker}`);
  if (alarms.length) out.push({ title: 'Alarms', lines: alarms });
  if (launched.length) out.push({ title: 'Launched', lines: launched });
  return out;
}

// A peer's cycles: its records are on its own machine, so the newest cycle
// summary its coordinators posted on its epic (U3.1, read by peers.js) stands
// for them. Read-only.
function PeerCycles({ packages }) {
  const s = packages.summary;
  let body;
  if (packages.summaryError) body = <Alert severity="error">{packages.summaryError}</Alert>;
  else if (!s) body = <Typography color="text.secondary">{`No cycle summary from its coordinators (${(packages.coordinators || []).join(', ')}).`}</Typography>;
  else {
    const counts = countLines(s.counts);
    body = (
      <Paper component="section" aria-label={`Cycle ${s.cycleId}`} variant="outlined" sx={{ p: 2, maxWidth: 640 }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          <Typography variant="h6" component="h4">{s.cycleId}</Typography>
          <Chip size="small" label={s.outcome || 'no outcome'} />
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {`${s.at} · streak ${s.streak}${s.latched ? ' · latched' : ''}${s.comment ? ` · posted by ${s.comment.author}` : ''}`}
        </Typography>
        <Box component="section" aria-label="Counts" sx={{ mb: 2 }}>
          <Typography variant="subtitle2" component="h5">Counts</Typography>
          <Typography variant="body2">{counts.length ? counts.join(' · ') : 'no counts in this summary'}</Typography>
        </Box>
        {summaryLines(s).map(sec => <Section key={sec.title} title={sec.title} lines={sec.lines} />)}
      </Paper>
    );
  }
  return (
    <>
      <PeerNote>A peer, read-only from GitHub: its cycle records are on its own machine. This is the newest cycle summary its coordinators posted.</PeerNote>
      {body}
    </>
  );
}

// One fleet's cycles, or with all (the shell's "All fleets" entries) every
// fleet's, grouped by fleet. A drop fleet's are its snapshot's records, read-only.
export default function Cycles({ fleet, packages, all }) {
  const one = (f, data) => (f.peer && !f.drop
    ? <PeerCycles packages={data} />
    : <FleetCycles fleet={f} inUrl={!all} readOnly={Boolean(f.drop)} />);
  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Cycles</Typography>
      {all
        ? all.map(entry => <FleetGroup key={entry.fleet.id} entry={entry}>{data => one(entry.fleet, data)}</FleetGroup>)
        : one(fleet, packages)}
    </Box>
  );
}
Cycles.allFleets = true;

// inUrl: the outcome filter and the selected record live in the URL fragment
// (urlState.js) as outcome and cycle, written in place, so a reload keeps
// them. All fleets shows one of these per fleet: there they are each group's
// own, and the URL's are neither read nor written. readOnly: a drop fleet's,
// headed by the drop note; the view has no action to remove.
function FleetCycles({ fleet, inUrl, readOnly = false }) {
  const [state, setState] = useState({ status: 'loading' });
  const [params, setParams] = useUrlParams();
  const [ownOutcome, setOwnOutcome] = useState('all');
  const [ownSelected, setOwnSelected] = useState(null);
  const wanted = inUrl ? params.outcome || 'all' : ownOutcome;
  const selected = inUrl ? params.cycle || null : ownSelected;
  const setOutcome = v => (inUrl ? setParams({ outcome: v === 'all' ? null : v }) : setOwnOutcome(v));
  const setSelected = id => (inUrl ? setParams({ cycle: id }) : setOwnSelected(id));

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
  else {
    const all = state.cycles;
    const outcomes = [...new Set(all.map(r => r.outcome))].sort();
    // An outcome no record has is all; a cycle not shown is the newest shown.
    const outcome = outcomes.includes(wanted) ? wanted : 'all';
    const shown = outcome === 'all' ? all : all.filter(r => r.outcome === outcome);
    const current = shown.find(r => r.cycleId === selected) || shown[0] || null;
    body = (
      <>
        <CountsChart records={all} />
        <TextField
          select
          size="small"
          id="cycles-outcome"
          label="Outcome"
          value={outcome}
          onChange={e => setOutcome(e.target.value)}
          SelectProps={{ native: true }}
          sx={{ mb: 2, minWidth: 180 }}
        >
          <option value="all">all</option>
          {outcomes.map(o => <option key={o} value={o}>{o}</option>)}
        </TextField>
        <Stack direction="row" spacing={2} alignItems="flex-start">
          <List component="ol" aria-label="Cycle records" dense sx={{ width: 320, flexShrink: 0, p: 0 }}>
            {shown.map(r => (
              <ListItem key={r.cycleId} disablePadding>
                <ListItemButton aria-label={r.cycleId} selected={current && r.cycleId === current.cycleId} onClick={() => setSelected(r.cycleId)}>
                  <Stack>
                    <Typography variant="body2">{r.cycleId}</Typography>
                    <Typography variant="caption" color="text.secondary">{`${r.outcome || 'no outcome'} · streak ${r.streak}${r.dryRun ? ' · dry run' : ''}${r.latched ? ' · latched' : ''}`}</Typography>
                  </Stack>
                </ListItemButton>
              </ListItem>
            ))}
          </List>
          {current
            ? <Detail r={current} />
            : <Typography color="text.secondary">no cycle record with this outcome</Typography>}
        </Stack>
      </>
    );
  }

  if (!readOnly) return body;
  return (
    <>
      <PeerNote drop />
      {body}
    </>
  );
}
