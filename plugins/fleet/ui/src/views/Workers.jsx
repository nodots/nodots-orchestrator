import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import SvgIcon from '@mui/material/SvgIcon';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { get, send } from '../api.js';
import FleetGroup, { PeerNote, useFleetStripe } from '../components/FleetGroup.jsx';

// The Workers view: one card per configured worker (fleet.workers, in config
// order). A worker's session, the fleet's session timeout, its log tail and its
// worktree come from GET /api/fleets/:id/workers/:worker (routes/worker-detail.js);
// attempts and dispatch history from GET /api/fleets/:id/sessions; an external
// worker's branch and PR from the shell's packages, since fleet cannot see its
// session. Budget spend is shown only when the session record carries costUsd.
//
// The detail panel shows a worker's activity (its transcript's last events and
// its running commands), its log tail and its worktree, and refetches the
// detail every 15 s while the selected worker's session is alive.
//
// A live session has a Stop button: it asks for a reason, then runs
// POST /api/fleets/:id/actions/stop (routes/stop.js, `fleet stop --apply`) and
// reloads the workers.

const LIVE = ['launching', 'running'];
const STATE_COLOR = { running: 'success', stopped: 'error', parked: 'warning', assigned: 'info', idle: 'default' };
const TICK_MS = 30 * 1000;
const POLL_MS = 15 * 1000;
const MAX_REASON = 500;

// The open, unmerged packages labeled for a worker.
function openPackages(worker, packages) {
  return packages.filter(p => p.worker === worker && p.state === 'OPEN' && !p.merged);
}

// stopped: a session a coordinator stopped (stopRequested) whose process is
// gone, until a relaunch replaces it; one still alive (a stop that failed) is
// running. running: a session launching or running. parked: a session parked
// on a BLOCKER.md. assigned: no such session, and an open package labeled for
// it. idle: none of these.
export function workerState(worker, session, packages) {
  if (session && session.stopRequested && !(LIVE.includes(session.status) && session.alive)) return 'stopped';
  if (session && LIVE.includes(session.status)) return 'running';
  if (session && session.status === 'parked') return 'parked';
  if (openPackages(worker, packages).length) return 'assigned';
  return 'idle';
}

function hm(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

// The wall clock: a live session against sessionTimeoutMinutes; an ended one, how long it ran.
export function elapsedText(session, timeoutMinutes, now) {
  const start = Date.parse(session.startedAt);
  if (!Number.isFinite(start)) return 'start time unknown';
  if (LIVE.includes(session.status)) {
    const ms = now - start;
    // A drop fleet's sessions come without its timeout: the elapsed time alone.
    if (typeof timeoutMinutes !== 'number') return `elapsed ${hm(ms)}`;
    return `elapsed ${hm(ms)} of ${timeoutMinutes}m${ms > timeoutMinutes * 60000 ? ' (over)' : ''}`;
  }
  const end = Date.parse(session.endedAt);
  const ran = Number.isFinite(end) ? ` after ${hm(end - start)}` : '';
  return `session ${session.status}${session.outcome ? ` (${session.outcome})` : ''}${ran}`;
}

function dispatchText(d) {
  return `dispatch ${d.n} · ${d.tier}${d.reason ? ` · ${d.reason}` : ''} · ${d.ts}`;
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

function packageLine(id, issue, title) {
  return `${id} #${issue}${title ? ` · ${title}` : ''}`;
}

// The packages labeled for a worker that has no session fleet can show.
function PackageList({ list, dispatchState }) {
  if (!list.length) return <Typography variant="body2" color="text.secondary">no open package</Typography>;
  return (
    <Stack spacing={1}>
      {list.map(p => (
        <Box key={p.issue}>
          <Typography variant="body2">{packageLine(p.id, p.issue, p.title)}</Typography>
          <Typography variant="body2">{p.branch ? `branch ${p.branch}` : 'no branch'}</Typography>
          <PullRequest pr={p.pr} />
          <Typography variant="body2">{attemptText(dispatchState, p.id)}</Typography>
        </Box>
      ))}
    </Stack>
  );
}

// MUI's ContentCopy glyph, inline: the UI depends on @mui/material only, not
// @mui/icons-material.
function CopyIcon(props) {
  return (
    <SvgIcon {...props}>
      <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" />
    </SvgIcon>
  );
}

// How to reach a worker running in tmux (N-D5): `fleet attach <package id>`,
// with a copy button, and the tmux target under it. Only for a live, running
// session whose record says tmux, on a fleet this machine runs: a detached
// session, an ended one, and a drop fleet's (readOnly) have no terminal to
// attach to here.
export function attachCommand(session, readOnly) {
  if (readOnly || !session) return null;
  const t = session.terminal;
  if (!t || t.kind !== 'tmux') return null;
  if (!LIVE.includes(session.status) || !session.alive) return null;
  return `fleet attach ${session.id}`;
}

function AttachLine({ command, target }) {
  const [copy, setCopy] = useState(null);   // { ok: true } | { ok: false, message }
  useEffect(() => { setCopy(null); }, [command]);
  const onCopy = () => {
    // A browser with no clipboard API throws here; it is reported like a refused write.
    Promise.resolve().then(() => navigator.clipboard.writeText(command)).then(
      () => setCopy({ ok: true }),
      e => setCopy({ ok: false, message: (e && e.message) || String(e) }),
    );
  };
  return (
    <Box sx={{ mt: 1 }}>
      <Stack direction="row" spacing={0.5} alignItems="center">
        <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{command}</Typography>
        <IconButton size="small" aria-label={`Copy ${command}`} onClick={onCopy}>
          <CopyIcon fontSize="inherit" />
        </IconButton>
        {copy && copy.ok && <Typography variant="caption" color="success.main">copied</Typography>}
      </Stack>
      {typeof target === 'string' && target && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ fontFamily: 'monospace' }}>{target}</Typography>
      )}
      {copy && !copy.ok && <Typography variant="caption" color="error.main" component="p">{`copy failed: ${copy.message}`}</Typography>}
    </Box>
  );
}

function SessionBlock({ detail, dispatchState, packages, now, readOnly }) {
  const s = detail.session;
  const attach = attachCommand(s, readOnly);
  const pkg = packages.find(p => p.issue === s.issue);
  const history = dispatchState.status === 'ok' ? dispatchState.dispatches[s.id] || [] : null;
  return (
    <Box>
      <Typography variant="body2">{packageLine(s.id, s.issue, pkg && pkg.title)}</Typography>
      <Typography variant="body2">{`attempt ${s.attempt} · tier ${s.tier}`}</Typography>
      <Typography variant="body2">{elapsedText(s, detail.sessionTimeoutMinutes, now)}</Typography>
      {s.stopRequested && (
        <Typography variant="body2">{`stopped by the coordinator at ${s.stopRequested.at}: ${s.stopRequested.reason}`}</Typography>
      )}
      {LIVE.includes(s.status) && !s.alive && !s.stopRequested && (
        <Typography variant="body2" color="error.main">process not alive</Typography>
      )}
      {typeof s.costUsd === 'number' && (
        <Typography variant="body2">
          {`spent $${s.costUsd.toFixed(2)}${typeof detail.maxBudgetUsd === 'number' ? ` of $${detail.maxBudgetUsd}` : ''}`}
        </Typography>
      )}
      {history === null
        ? <Typography variant="body2" color="text.secondary">dispatch history unknown</Typography>
        : history.map(d => <Typography key={d.n} variant="body2" color="text.secondary">{dispatchText(d)}</Typography>)}
      {attach && <AttachLine command={attach} target={s.terminal.target} />}
    </Box>
  );
}

// A stop's result, as the card shows it: the run's exit, and its stderr's last
// line, which `fleet stop` writes its summary to.
export function stopNote(result) {
  const last = String(result.stderrTail || '').trim().split('\n').pop();
  if (result.exit === 0) return { severity: 'success', text: last || 'stopped' };
  const how = result.exit === null ? `was killed (${result.signal || 'timed out'})` : `exited ${result.exit}`;
  return { severity: 'error', text: `fleet stop ${how}${last ? `: ${last}` : ''}` };
}

// Asks for the reason a stop records on the issue; Stop is enabled once it is not blank.
function StopDialog({ target, busy, onCancel, onStop }) {
  const [reason, setReason] = useState('');
  useEffect(() => { setReason(''); }, [target]);
  if (!target) return null;
  const s = target.session;
  const blank = !reason.trim();
  return (
    <Dialog open onClose={busy ? undefined : onCancel} aria-labelledby="stop-title">
      <DialogTitle id="stop-title">{`Stop worker ${target.worker}`}</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>
          {`Stops ${s.id} #${s.issue} (pid ${s.pid}) and holds the package: agent-ready comes off the issue, and putting it back releases it.`}
        </DialogContentText>
        <TextField
          autoFocus
          fullWidth
          label="Reason"
          value={reason}
          onChange={e => setReason(e.target.value)}
          inputProps={{ maxLength: MAX_REASON }}
          helperText="Commented on the issue"
          disabled={busy}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button color="error" variant="contained" disabled={busy || blank} onClick={() => onStop(reason)}>
          {busy ? 'Stopping' : 'Stop'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// G0.11: the card's left border is a stripe in its fleet's color.
function WorkerCard({ fleet, id, mode, detailState, dispatchState, packages, now, onShow, onStop, note, readOnly = false }) {
  const stripe = useFleetStripe(fleet);
  const ok = detailState && detailState.status === 'ok';
  const detail = ok ? detailState.data : null;
  const session = detail ? detail.session : null;
  const state = ok ? workerState(id, session, packages) : null;
  let body;
  if (!detailState || detailState.status === 'loading') body = <Typography variant="body2" color="text.secondary">loading</Typography>;
  else if (detailState.status === 'error') body = <Alert severity="error">{detailState.error.message}</Alert>;
  else if (mode === 'external') {
    body = (
      <>
        <PackageList list={openPackages(id, packages)} dispatchState={dispatchState} />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{"fleet cannot see an external worker's session"}</Typography>
      </>
    );
  } else if (session) {
    body = (
      <>
        <SessionBlock detail={detail} dispatchState={dispatchState} packages={packages} now={now} readOnly={readOnly} />
        {!readOnly && (
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <Button size="small" onClick={onShow}>Show log and worktree</Button>
            {LIVE.includes(session.status) && session.alive && (
              <Button size="small" color="error" onClick={onStop}>Stop</Button>
            )}
          </Stack>
        )}
      </>
    );
  } else {
    const list = openPackages(id, packages);
    body = (
      <>
        <Typography variant="body2" color="text.secondary">no session</Typography>
        {list.length > 0 && <PackageList list={list} dispatchState={dispatchState} />}
      </>
    );
  }
  return (
    <Card component="article" aria-label={`worker ${id}`} variant="outlined" sx={{ width: 320 }} style={stripe}>
      <CardContent sx={{ '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          <Typography variant="subtitle1" component="h3">{`Worker ${id}`}</Typography>
          <Chip size="small" variant="outlined" label={mode} />
          {state && <Chip size="small" color={STATE_COLOR[state]} label={state} />}
        </Stack>
        {body}
        {note && <Alert severity={note.severity} sx={{ mt: 1 }}>{note.text}</Alert>}
      </CardContent>
    </Card>
  );
}

// An event's time, as HH:MM:SS UTC; the raw value when it is not a date.
function eventTime(at) {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 19) : String(at ?? 'time unknown');
}

const MONO = { fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word' };

// What a live worker is doing now: the session transcript's last events, newest
// last, and the commands running under its session. Every string is rendered as
// a React text node, never as HTML.
function ActivityBody({ activity, processes }) {
  let events;
  if (!activity) events = <Typography variant="body2" color="text.secondary">no session id in the session record</Typography>;
  else if (!activity.exists) events = <Typography variant="body2">{`no transcript at ${activity.path}`}</Typography>;
  else {
    events = (
      <>
        <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{activity.path}</Typography>
        {activity.skipped > 0 && (
          <Typography variant="caption" color="text.secondary" component="p">
            {`${activity.skipped} line${activity.skipped === 1 ? '' : 's'} of the transcript ${activity.skipped === 1 ? 'was' : 'were'} not JSON`}
          </Typography>
        )}
        {activity.events.length === 0
          ? <Typography variant="body2">no event in the transcript yet</Typography>
          : (
            <Box sx={{ p: 1, bgcolor: 'action.hover', overflow: 'auto', maxHeight: 400 }}>
              {activity.events.map((e, i) => (
                <Box key={i} data-testid="activity-event" sx={{ ...MONO, py: 0.25 }}>
                  <Box component="span" sx={{ color: 'text.secondary' }}>{eventTime(e.at)}</Box>
                  {' '}
                  <Box component="span" sx={{ fontWeight: 600, color: e.isError ? 'error.main' : 'inherit' }}>
                    {e.kind === 'tool_result' && e.isError ? 'tool_result (error)' : e.kind}
                  </Box>
                  {' '}
                  <Box component="span">{e.text}</Box>
                </Box>
              ))}
            </Box>
          )}
      </>
    );
  }
  let procs;
  if (!Array.isArray(processes)) procs = <Typography variant="body2" color="text.secondary">the session is not alive</Typography>;
  else if (processes.length === 0) procs = <Typography variant="body2">no running command</Typography>;
  else {
    procs = (
      <Box sx={{ p: 1, bgcolor: 'action.hover', overflow: 'auto' }}>
        {processes.map(p => (
          <Box key={p.pid} data-testid="process" sx={MONO}>{`${p.pid} ${p.elapsed} ${p.args}`}</Box>
        ))}
      </Box>
    );
  }
  return (
    <>
      {events}
      <Typography variant="body2" sx={{ mt: 1 }}>Running commands (pid, elapsed, command)</Typography>
      {procs}
    </>
  );
}

function DetailPanel({ detail, refreshError }) {
  const { log, worktree } = detail;
  let logBody;
  if (!log) logBody = <Typography variant="body2" color="text.secondary">no log path in the session record</Typography>;
  else if (!log.exists) logBody = <Typography variant="body2">{`no log file at ${log.path}`}</Typography>;
  else {
    logBody = (
      <>
        <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{log.path}</Typography>
        <Typography variant="caption" color="text.secondary">
          {log.truncated ? `the last ${log.lines.length} lines` : `${log.lines.length} lines`}
        </Typography>
        <Box component="pre" data-testid="log-tail" sx={{ m: 0, p: 1, bgcolor: 'action.hover', overflow: 'auto', maxHeight: 400, fontSize: 12 }}>
          {log.lines.join('\n')}
        </Box>
      </>
    );
  }
  let wtBody;
  if (!worktree) wtBody = <Typography variant="body2" color="text.secondary">no worktree in the session record</Typography>;
  else if (!worktree.exists) wtBody = <Typography variant="body2">{`no worktree at ${worktree.path}`}</Typography>;
  else {
    wtBody = (
      <>
        <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{`${worktree.path} on ${worktree.branch ?? 'an unknown branch'}`}</Typography>
        {worktree.lastCommit && (
          <Typography variant="body2">{`last commit ${String(worktree.lastCommit.sha).slice(0, 7)} ${worktree.lastCommit.subject}`}</Typography>
        )}
        {Array.isArray(worktree.status) && (worktree.status.length === 0
          ? <Typography variant="body2">worktree clean</Typography>
          : (
            <Box component="pre" data-testid="worktree-status" sx={{ m: 0, p: 1, bgcolor: 'action.hover', overflow: 'auto', fontSize: 12 }}>
              {worktree.status.join('\n')}
            </Box>
          ))}
        {Array.isArray(worktree.diffStat) && worktree.diffStat.length > 0 && (
          <Box component="pre" data-testid="worktree-diffstat" sx={{ m: 0, mt: 1, p: 1, bgcolor: 'action.hover', overflow: 'auto', fontSize: 12 }}>
            {worktree.diffStat.join('\n')}
          </Box>
        )}
        {(worktree.errors || []).map(e => <Alert key={e} severity="error" sx={{ mt: 1 }}>{e}</Alert>)}
      </>
    );
  }
  return (
    <Paper component="section" aria-label={`worker ${detail.worker} detail`} variant="outlined" sx={{ mt: 3, p: 2 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`Worker ${detail.worker}: log and worktree`}</Typography>
      {refreshError && <Alert severity="error" sx={{ mb: 1 }}>{`refresh failed, showing the last read: ${refreshError.message}`}</Alert>}
      <Typography variant="subtitle2" component="h4">Activity</Typography>
      <ActivityBody activity={detail.activity} processes={detail.processes} />
      <Typography variant="subtitle2" component="h4" sx={{ mt: 2 }}>Log tail</Typography>
      {logBody}
      <Typography variant="subtitle2" component="h4" sx={{ mt: 2 }}>Worktree</Typography>
      {wtBody}
    </Paper>
  );
}

// A peer's workers: the worker labels on its packages, in package order. Its
// sessions are on its own machine, so a card shows the open packages labeled
// for the worker, from GitHub, and no button.
export function peerWorkers(packages) {
  const ids = [];
  for (const p of packages) if (p.worker && !ids.includes(p.worker)) ids.push(p.worker);
  return ids.map(id => ({ id, open: openPackages(id, packages) }));
}

function PeerWorkers({ fleet, packages }) {
  const workers = peerWorkers(packages.packages);
  const stripe = useFleetStripe(fleet);
  return (
    <>
      <PeerNote />
      {workers.length === 0 && <Typography color="text.secondary">no package of this peer is labeled for a worker</Typography>}
      <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap', rowGap: 2, alignItems: 'flex-start' }}>
        {workers.map(w => (
          <Card key={w.id} component="article" aria-label={`worker ${w.id}`} variant="outlined" sx={{ width: 320 }} style={stripe}>
            <CardContent sx={{ '&:last-child': { pb: 2 } }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
                <Typography variant="subtitle1" component="h3">{`Worker ${w.id}`}</Typography>
                <Chip size="small" variant="outlined" label="peer" />
                <Chip size="small" color={STATE_COLOR[w.open.length ? 'assigned' : 'idle']} label={w.open.length ? 'assigned' : 'idle'} />
              </Stack>
              {w.open.length === 0 && <Typography variant="body2" color="text.secondary">no open package</Typography>}
              <Stack spacing={1}>
                {w.open.map(p => (
                  <Box key={p.issue}>
                    <Typography variant="body2">{packageLine(p.id, p.issue, p.title)}</Typography>
                    <Typography variant="body2">{p.branch ? `branch ${p.branch}` : 'no branch'}</Typography>
                    <PullRequest pr={p.pr} />
                  </Box>
                ))}
              </Stack>
            </CardContent>
          </Card>
        ))}
      </Stack>
    </>
  );
}

// One fleet's workers, or with all (the shell's "All fleets" entries) every
// fleet's, grouped by fleet. A peer's have no button: a GitHub peer's are the
// worker labels on its packages, a drop fleet's its snapshot's workers and sessions.
export default function Workers({ fleet, packages, all }) {
  const one = (f, data) => (f.peer && !f.drop
    ? <PeerWorkers fleet={f} packages={data} />
    : <FleetWorkers fleet={f} packages={data} readOnly={Boolean(f.drop)} />);
  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Workers</Typography>
      {all
        ? all.map(entry => <FleetGroup key={entry.fleet.id} entry={entry}>{data => one(entry.fleet, data)}</FleetGroup>)
        : one(fleet, packages)}
    </Box>
  );
}
Workers.allFleets = true;

// A worker's session among the fleet's (GET /sessions): one launching, running
// or parked first, else the newest started; null when it has none. The rule of
// GET /workers/:worker (src/ui/routes/worker-detail.js sessionOf).
const HELD = ['launching', 'running', 'parked'];
export function sessionOfWorker(sessions, worker) {
  const mine = sessions.filter(s => s.worker === worker);
  const held = mine.filter(s => HELD.includes(s.status));
  const pool = held.length ? held : mine;
  return pool.reduce((best, s) => (!best || String(s.startedAt) > String(best.startedAt) ? s : best), null);
}

// readOnly: a drop fleet's. Its workers have no detail route (a 404), so each
// card is built from GET /sessions, and it has no Stop and no log or worktree.
function FleetWorkers({ fleet, packages, readOnly = false }) {
  const workers = Object.entries(fleet.workers || {});
  const [dispatchState, setDispatchState] = useState({ status: 'loading' });
  const [details, setDetails] = useState({});
  const [selected, setSelected] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState(null);   // { worker, session } while the dialog is open
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState({});           // worker -> { severity, text }
  const [reload, setReload] = useState(0);

  const runStop = reason => {
    const { worker, session } = stopping;
    setBusy(true);
    send('POST', `/api/fleets/${encodeURIComponent(fleet.id)}/actions/stop`, { issue: session.issue, reason }).then(
      r => setNotes(n => ({ ...n, [worker]: stopNote(r) })),
      e => setNotes(n => ({ ...n, [worker]: { severity: 'error', text: e.message } })),
    ).finally(() => {
      setBusy(false);
      setStopping(null);
      setReload(x => x + 1);
    });
  };

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  const ids = workers.map(([id]) => id).join('\n');
  useEffect(() => {
    let live = true;
    const base = `/api/fleets/${encodeURIComponent(fleet.id)}`;
    setDispatchState({ status: 'loading' });
    const list = ids ? ids.split('\n') : [];
    setDetails(Object.fromEntries(list.map(id => [id, { status: 'loading' }])));
    get(`${base}/sessions`).then(
      s => {
        if (!live) return;
        setDispatchState({ status: 'ok', dispatches: (s && s.dispatches) || {} });
        // A drop fleet's card: its worker's session from the snapshot. No
        // timeout or budget is in it, so none is shown.
        if (readOnly) {
          const all = s && Array.isArray(s.sessions) ? s.sessions : [];
          setDetails(Object.fromEntries(list.map(id => [id, {
            status: 'ok',
            data: { worker: id, session: sessionOfWorker(all, id), sessionTimeoutMinutes: null, maxBudgetUsd: null },
          }])));
        }
      },
      e => {
        if (!live) return;
        setDispatchState({ status: 'error', error: e });
        if (readOnly) setDetails(Object.fromEntries(list.map(id => [id, { status: 'error', error: e }])));
      },
    );
    if (readOnly) return () => { live = false; };
    for (const id of list) {
      get(`${base}/workers/${encodeURIComponent(id)}`).then(
        data => { if (live) setDetails(d => ({ ...d, [id]: { status: 'ok', data } })); },
        e => { if (live) setDetails(d => ({ ...d, [id]: { status: 'error', error: e } })); },
      );
    }
    return () => { live = false; };
  }, [fleet.id, ids, reload, readOnly]);

  const rows = packages.packages;
  const shown = selected && details[selected] && details[selected].status === 'ok' ? details[selected].data : null;

  // While the selected worker's session is alive, its detail is fetched again
  // every POLL_MS; it stops when the session is not alive, another worker is
  // selected, or the view unmounts. A failed refetch is shown on the panel,
  // over the detail it last read, and the next one tries again.
  const selectedAlive = !!(shown && shown.session && LIVE.includes(shown.session.status) && shown.session.alive);
  useEffect(() => {
    if (!selectedAlive) return undefined;
    let live = true;
    const path = `/api/fleets/${encodeURIComponent(fleet.id)}/workers/${encodeURIComponent(selected)}`;
    const t = setInterval(() => {
      get(path).then(
        data => { if (live) setDetails(d => ({ ...d, [selected]: { status: 'ok', data } })); },
        e => { if (live) setDetails(d => ({ ...d, [selected]: { ...d[selected], refreshError: e } })); },
      );
    }, POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [fleet.id, selected, selectedAlive]);

  return (
    <Box>
      {readOnly && <PeerNote drop />}
      {dispatchState.status === 'error' && <Alert severity="error" sx={{ mb: 2 }}>{dispatchState.error.message}</Alert>}
      {workers.length === 0 && <Typography color="text.secondary">this fleet configures no worker</Typography>}
      <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap', rowGap: 2, alignItems: 'flex-start' }}>
        {workers.map(([id, mode]) => (
          <WorkerCard
            key={id}
            fleet={fleet}
            id={id}
            mode={mode}
            detailState={details[id]}
            dispatchState={dispatchState}
            packages={rows}
            now={now}
            onShow={() => setSelected(id)}
            onStop={() => setStopping({ worker: id, session: details[id].data.session })}
            note={notes[id]}
            readOnly={readOnly}
          />
        ))}
      </Stack>
      {shown && <DetailPanel detail={shown} refreshError={details[selected].refreshError} />}
      <StopDialog target={stopping} busy={busy} onCancel={() => setStopping(null)} onStop={runStop} />
    </Box>
  );
}
