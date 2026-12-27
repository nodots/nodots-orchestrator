import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { get } from '../api.js';
import { KINDS, entryOf, kindOf } from '../alarm-codes.js';
import ActionButton from '../components/actions/ActionButton.jsx';
import FleetGroup, { PeerNote } from '../components/FleetGroup.jsx';
import Loading from '../components/Loading.jsx';
import { TrustFixLink } from './Trust.jsx';

// The Alarms view: what needs the coordinator. Alarms come from
// GET /api/fleets/:id/alarms (open: in the newest cycle record; resolved: in an
// older one only), the latch and streak from GET /api/fleets/:id/sessions, and
// the count of cycles each alarm was open from GET /api/fleets/:id/cycles.
// What a code means and what to do come from alarm-codes.js. Resume runs
// fleet resume through U2.1's route, then reads all three again.

const KIND_COLOR = { halt: 'error', decision: 'warning', fix: 'info' };

const keyOf = (code, issue) => `${code}#${issue === undefined || issue === null ? '' : issue}`;

// The number of cycle records each alarm (code and issue) appears in.
export function cyclesOpen(records) {
  const n = new Map();
  for (const rec of records) {
    for (const a of rec.alarms || []) {
      const k = keyOf(a.code, a.issue);
      n.set(k, (n.get(k) || 0) + 1);
    }
  }
  return n;
}

function packageText(issue, byIssue) {
  if (issue === null || issue === undefined) return 'fleet';
  const p = byIssue.get(issue);
  return p ? `${p.id} (#${issue})` : `#${issue}`;
}

function Latch({ sessions }) {
  const l = sessions.latched;
  return (
    <Paper component="section" aria-label="Latch" variant="outlined" sx={{ p: 2, mb: 2 }}>
      {l ? (
        <Alert severity="error" sx={{ mb: 1 }}>
          {`Latched at ${l.at} after ${l.streak} cycles: ${l.reason}. Read the last reports, then fleet resume --reason "<what you concluded>".`}
        </Alert>
      ) : (
        <Typography variant="body1" sx={{ mb: 1 }}>Not latched</Typography>
      )}
      <Typography variant="body2">{`Streak: ${sessions.streak}`}</Typography>
    </Paper>
  );
}

// fixFleet: the id of the fleet a fix page opens on, or null when the alarm is
// not one to fix from here (a resolved one, or a read-only fleet's).
function Detail({ alarm, byIssue, counts, fixFleet = null }) {
  if (!alarm) {
    return (
      <Paper component="section" aria-label="Alarm detail" variant="outlined" sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">Pick an alarm to read what it means and what to do.</Typography>
      </Paper>
    );
  }
  const kind = kindOf(alarm.code);
  const entry = entryOf(alarm.code);
  const n = counts.get(keyOf(alarm.code, alarm.issue)) || 0;
  return (
    <Paper component="section" aria-label="Alarm detail" variant="outlined" sx={{ p: 2 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="h6" component="h3">{alarm.code}</Typography>
        <Chip size="small" color={KIND_COLOR[kind]} label={KINDS[kind]} />
      </Stack>
      <Typography variant="body2" sx={{ mb: 1 }}>{packageText(alarm.issue, byIssue)}</Typography>
      {entry ? (
        <>
          <Typography variant="subtitle2">What it means</Typography>
          <Typography variant="body2" sx={{ mb: 1 }}>{entry.meaning}</Typography>
          <Typography variant="subtitle2">What to do</Typography>
          <Typography variant="body2" sx={{ mb: 1 }}>{entry.action}</Typography>
        </>
      ) : (
        <Alert severity="warning" sx={{ mb: 1 }}>{`No entry for ${alarm.code} in the alarm code table.`}</Alert>
      )}
      {/* G0.7: an untrusted workspace is fixed on the Trust page. */}
      {alarm.code === 'launch-trust' && fixFleet !== null && (
        <Typography variant="body2" sx={{ mb: 1 }}>
          <TrustFixLink fleetId={fixFleet} aria-label="Fix: accept workspace trust">Fix</TrustFixLink>
          {': accept workspace trust for the repo on the Trust page.'}
        </Typography>
      )}
      <Typography variant="subtitle2">Detail</Typography>
      <Typography variant="body2" sx={{ mb: 1, whiteSpace: 'pre-wrap' }}>{alarm.detail === undefined ? '(none)' : String(alarm.detail)}</Typography>
      <Typography variant="body2">{`Open ${n} ${n === 1 ? 'cycle' : 'cycles'}: first ${alarm.firstSeen}, last ${alarm.lastSeen}`}</Typography>
    </Paper>
  );
}

function AlarmTable({ rows, byIssue, counts, selected, onSelect }) {
  if (!rows.length) return <Typography variant="body2" color="text.secondary">No alarms.</Typography>;
  return (
    <Table size="small" aria-label="Alarms">
      <TableHead>
        <TableRow>
          <TableCell>Code</TableCell>
          <TableCell>Kind</TableCell>
          <TableCell>Package</TableCell>
          <TableCell>Cycles open</TableCell>
          <TableCell>Last seen</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map(a => {
          const k = keyOf(a.code, a.issue);
          const kind = kindOf(a.code);
          return (
            <TableRow key={k} data-code={a.code} selected={k === selected} hover>
              <TableCell>
                <Link component="button" variant="body2" onClick={() => onSelect(k)} aria-label={a.issue === null || a.issue === undefined ? a.code : `${a.code} #${a.issue}`}>
                  {a.code}
                </Link>
              </TableCell>
              <TableCell><Chip size="small" color={KIND_COLOR[kind]} label={KINDS[kind]} /></TableCell>
              <TableCell>{packageText(a.issue, byIssue)}</TableCell>
              <TableCell>{counts.get(k) || 0}</TableCell>
              <TableCell>{a.lastSeen}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

// Parked sessions: stopped on a BLOCKER.md, waiting on a decision. They raise
// no alarm code, so they are listed beside the decision alarms.
function Parked({ list }) {
  if (!list.length) return null;
  return (
    <Box component="section" aria-label="Parked" sx={{ mt: 2 }}>
      <Typography variant="subtitle1" component="h3">{`Parked, waiting on a decision (${list.length})`}</Typography>
      {list.map(s => (
        <Typography key={s.issue} variant="body2">{`${s.id} (#${s.issue})${s.worker ? ` · worker ${s.worker}` : ''}`}</Typography>
      ))}
    </Box>
  );
}

// A peer's alarms: those of the newest cycle summary its coordinators posted
// on its epic (U3.1, read by peers.js). Read-only: no Resume, and a code is
// text, not a button.
function PeerAlarms({ packages }) {
  const s = packages.summary;
  const byIssue = new Map(packages.packages.map(p => [p.issue, p]));
  let body;
  if (packages.summaryError) body = <Alert severity="error">{packages.summaryError}</Alert>;
  else if (!s) body = <Typography variant="body2" color="text.secondary">{`No cycle summary from its coordinators (${(packages.coordinators || []).join(', ')}).`}</Typography>;
  else {
    const list = Array.isArray(s.alarms) ? s.alarms : [];
    body = (
      <>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {`From cycle ${s.cycleId}${s.comment ? `, posted ${s.comment.at} by ${s.comment.author}` : ''}`}
        </Typography>
        {s.latched
          ? <Alert severity="error" sx={{ mb: 1 }}>{`Latched${s.latched.reason ? `: ${s.latched.reason}` : ''}`}</Alert>
          : <Typography variant="body2">Not latched</Typography>}
        <Typography variant="body2" sx={{ mb: 1 }}>{`Streak: ${s.streak}`}</Typography>
        {list.length === 0
          ? <Typography variant="body2" color="text.secondary">No alarms.</Typography>
          : (
            <Table size="small" aria-label="Alarms">
              <TableHead>
                <TableRow>
                  <TableCell>Code</TableCell>
                  <TableCell>Kind</TableCell>
                  <TableCell>Package</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {list.map(a => {
                  const kind = kindOf(a.code);
                  return (
                    <TableRow key={keyOf(a.code, a.issue)} data-code={a.code}>
                      <TableCell>{a.code}</TableCell>
                      <TableCell><Chip size="small" color={KIND_COLOR[kind]} label={KINDS[kind]} /></TableCell>
                      <TableCell>{packageText(a.issue, byIssue)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
      </>
    );
  }
  return (
    <>
      <PeerNote />
      {body}
    </>
  );
}

// One fleet's alarms, or with all (the shell's "All fleets" entries) every
// fleet's, grouped by fleet. A peer's have no Resume: a GitHub peer's are its
// newest cycle summary's, a drop fleet's its snapshot's, read-only.
const githubPeer = f => f.peer && !f.drop;
export default function Alarms({ fleet, packages, all }) {
  if (!all && !githubPeer(fleet)) return <FleetAlarms fleet={fleet} packages={packages} heading readOnly={Boolean(fleet.drop)} />;
  const one = (f, data) => (githubPeer(f) ? <PeerAlarms packages={data} /> : <FleetAlarms fleet={f} packages={data} readOnly={Boolean(f.drop)} />);
  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Alarms</Typography>
      {all
        ? all.map(entry => <FleetGroup key={entry.fleet.id} entry={entry}>{data => one(entry.fleet, data)}</FleetGroup>)
        : one(fleet, packages)}
    </Box>
  );
}
Alarms.allFleets = true;

// readOnly: a drop fleet's. No Resume: nothing runs on it from here.
function FleetAlarms({ fleet, packages, heading = false, readOnly = false }) {
  const [state, setState] = useState({ status: 'loading' });
  const [tab, setTab] = useState('open');
  const [kind, setKind] = useState('all');
  const [selected, setSelected] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    const base = `/api/fleets/${encodeURIComponent(fleet.id)}`;
    setState({ status: 'loading' });
    Promise.all([get(`${base}/alarms`), get(`${base}/sessions`), get(`${base}/cycles`)]).then(
      ([alarms, sessions, cycles]) => { if (live) setState({ status: 'ok', alarms, sessions, counts: cyclesOpen(cycles.cycles) }); },
      e => { if (live) setState({ status: 'error', error: e }); },
    );
    return () => { live = false; };
  }, [fleet.id, reload]);

  let body;
  if (state.status === 'error') body = <Alert severity="error">{state.error.message}</Alert>;
  else if (state.status === 'loading') body = <Loading label="loading alarms" />;
  else {
    const { alarms, sessions, counts } = state;
    const byIssue = new Map(packages.packages.map(p => [p.issue, p]));
    const list = tab === 'open' ? alarms.open : alarms.resolved;
    const rows = list.filter(a => kind === 'all' || kindOf(a.code) === kind);
    const current = rows.find(a => keyOf(a.code, a.issue) === selected) || null;
    const parked = tab === 'open' && (kind === 'all' || kind === 'decision')
      ? sessions.sessions.filter(s => s.status === 'parked')
      : [];
    body = (
      <>
        <Latch sessions={sessions} />
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {alarms.newest ? `Newest cycle: ${alarms.newest}` : 'No cycle records.'}
        </Typography>
        <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 2 }}>
          <Tabs value={tab} onChange={(_, v) => { setTab(v); setSelected(null); }} aria-label="Open or resolved">
            <Tab value="open" label={`Open (${alarms.open.length})`} />
            <Tab value="resolved" label={`Resolved (${alarms.resolved.length})`} />
          </Tabs>
          <TextField
            select
            size="small"
            id="alarm-kind"
            label="Kind"
            value={kind}
            onChange={e => { setKind(e.target.value); setSelected(null); }}
            SelectProps={{ native: true }}
            sx={{ minWidth: 200 }}
          >
            <option value="all">all kinds</option>
            {Object.entries(KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </TextField>
        </Stack>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems="flex-start">
          <Box sx={{ flex: 2, minWidth: 0 }}>
            <AlarmTable rows={rows} byIssue={byIssue} counts={counts} selected={selected} onSelect={setSelected} />
            <Parked list={parked} />
          </Box>
          <Box sx={{ flex: 1, minWidth: 280 }}>
            <Detail alarm={current} byIssue={byIssue} counts={counts} fixFleet={tab === 'open' && !readOnly ? fleet.id : null} />
          </Box>
        </Stack>
      </>
    );
  }

  return (
    <Box>
      {/* Resume sits outside the body: a reload shows the spinner, and the
          dialog with the result stays open through it. */}
      <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 2 }}>
        {heading
          ? <Typography variant="h5" component="h2" sx={{ flexGrow: 1 }}>Alarms</Typography>
          : <Box sx={{ flexGrow: 1 }} />}
        {!readOnly && <ActionButton fleetId={fleet.id} action="resume" onDone={() => setReload(n => n + 1)} buttonProps={{ variant: 'outlined' }} />}
      </Stack>
      {readOnly && <PeerNote drop />}
      {body}
    </Box>
  );
}
