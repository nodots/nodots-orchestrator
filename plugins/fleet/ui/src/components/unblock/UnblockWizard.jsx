import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import Link from '@mui/material/Link';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Step from '@mui/material/Step';
import StepButton from '@mui/material/StepButton';
import Stepper from '@mui/material/Stepper';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { get, getUnblock, runUnblock } from '../../api.js';
import ActionButton, { actsOnDecisions, beganAfter } from '../actions/ActionButton.jsx';
import CloseFleetButton from '../actions/CloseFleetButton.jsx';
import Loading from '../Loading.jsx';

// The unblock wizard (UW): one step per blocked item, in the order
// `fleet unblock list` gives (gates first, then oldest), then Run cycle.
// Each step shows the item's source, its header fields, its question, its
// options as radio buttons with the recommended one preselected and labelled,
// decide-by and cost-of-waiting and a note. Preview (the dry-run plan) and
// Apply sit in the dialog footer beside Back, Next and Close, so they are in
// reach without scrolling. Apply is enabled once a preview of the same choice
// succeeded. Next on a step that is not applied asks first, and the step is
// then labelled skipped. An ask whose options were not parsed shows its raw
// text and takes a free-text decision. When the fleet is latched, the latch
// is the first item. Run cycle is disabled while nothing is applied, and while
// the fleet is latched and the latch has not been resumed.
// For a peer (data.readOnly) the wizard is a guide: Preview and Apply are
// disabled with the reason, and there is no Run cycle.
// The cycle lock (UW.2, A0.5b): an apply runs under it. lock is the newest one
// read, the packages poll's (the lock prop, from App) or else the list's
// (data.lock): { held: false } or { held: true, holder, reason }. While it is
// held the step says so; Apply is enabled once previewed, lock or no lock. A hold
// (an option with hold: true) is saved without the lock: its note says so.
// Apply waits by itself. An apply that exits 79 (another cycle held the lock),
// or that the server answers with a 409 because an action of the fleet runs,
// wrote nothing: the step says "Waiting for <holder> to end" with the time
// waited and Cancel, and the same request is sent again every WAIT_MS. It
// stops at the first other answer, on Cancel, when the wizard closes, or after
// WAIT_MAX_MS, when the step says "Not applied" with Retry. No other error is
// sent again. While a step waits, its choice and note are held.
// A refused item (item.refused, A0.5b) lists its commands under "Show the
// commands", closed at first; its question names the rules only.
//
// A1.0b. The list follows the fleet: after each apply that succeeded, and when a
// preview or an apply answers that its item is not listed, the wizard reads the
// list again (getUnblock). A step whose item is gone, and was not applied here,
// says "no longer blocked" and offers no Preview or Apply; a new item gets a
// step; applied steps keep their result; choices and notes are kept.
// Apply runs in the background: it puts the step in a queue, in the order of the
// clicks, and the wizard moves to the next open step at once. One apply is sent
// at a time (each waits for the lock as above); the next starts when it ends,
// and a failure leaves the others to run. A step is queued, applying, waiting,
// applied or failed, and the stepper says which. Cancel takes a queued or waiting
// step out; a request that was sent is never shown as canceled. The queue lives
// here, outside the dialog, by fleet (fleetStores): closing the wizard does not
// stop it, and opening it again shows the same states, until nothing is pending;
// the next opening then starts afresh. A page reload ends it, so the browser
// warns while applies are pending. Run cycle is off while any are.
// UW.3. A finished fleet: its latch item carries complete ({ merged: n }, every
// package is merged), says so, and recommends Stay latched. The step offers
// Close fleet, through CloseFleetButton and its dry run first, and no second
// way to close; a peer gets no button. After a close that succeeded the step
// says the fleet is closed and Run cycle offers no cycle. Run cycle also knows
// a cycle that began after the end of the last apply that succeeded: the lock's
// holder text says when it started; that cycle acts on the decisions, so the
// step says so and sends nothing (ActionButton ends a wait the same way).
// An ask of a package that was refused commands lists their rules as check
// boxes, "Also allow for this package", none checked: the answer then carries
// them (--allow).

export const NOTE_MAX = 2000;
// `fleet unblock apply` exits 79 when another cycle holds the lock (src/unblock.js EXIT.locked).
export const EXIT_LOCKED = 79;
// An apply refused by the lock or by a running action is sent again this often, for this long.
export const WAIT_MS = 5 * 1000;
export const WAIT_MAX_MS = 15 * 60 * 1000;

const FIELDS = [['bucket', 'Bucket'], ['kind', 'Kind'], ['reference', 'Reference'], ['owner', 'Owner'], ['unblocksWhen', 'Un-blocks when']];

export function stepLabel(item) {
  if (item.source === 'latch') return 'latched';
  if (item.source === 'blocker') return item.decisionId;
  if (item.source === 'alarm') return item.package ? `${item.package} ${item.alarm.code}` : item.alarm.code;
  return `${item.package} held`;
}

function sourceLabel(item) {
  if (item.source === 'latch') return 'Fleet latched';
  if (item.source === 'blocker') return 'Parked BLOCKER.md ask';
  if (item.source === 'alarm') return `Decision alarm: ${item.alarm.code}`;
  return 'Held package';
}

// An option's text as the wizard shows it: a parsed ask's letter before its
// label, and the recommended one marked. The Now view's Needs you shows the
// same text.
export function optionText(item, o) {
  const text = item.source === 'blocker' && item.optionsParsed && /^[a-z]$/.test(o.key) ? `(${o.key}) ${o.label}` : o.label;
  return o.key === item.recommended ? `${text} (recommended)` : text;
}

function Fields({ fields }) {
  const rows = FIELDS.filter(([k]) => fields[k]);
  if (!rows.length) return null;
  return (
    <Table size="small" aria-label="BLOCKER.md fields">
      <TableBody>
        {rows.map(([k, label]) => (
          <TableRow key={k}>
            <TableCell component="th" scope="row" sx={{ width: 140, fontWeight: 600 }}>{label}</TableCell>
            <TableCell>{fields[k]}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// What one ran step left: its URL, its commit, or its error.
function ranLine(r) {
  if (!r.ok) return `${r.step}: failed: ${r.error}`;
  if (r.sha) return `${r.step}: commit ${r.sha}`;
  return r.url ? null : `${r.step}: done`;
}

function Result({ result }) {
  const report = result.report && typeof result.report === 'object' ? result.report : null;
  if (!report || !Array.isArray(report.ran)) {
    return <Alert severity="error">{`fleet unblock apply exited ${result.exit}: ${(result.stderrTail || '').trim() || 'no report'}`}</Alert>;
  }
  return (
    <>
      {report.failed
        ? <Alert severity="error">{`Step ${report.failed.step} failed: ${report.failed.error}. Not run: ${(report.notRun || []).join(', ') || 'nothing'}.`}</Alert>
        : <Alert severity="success">{`Applied: ${report.ran.map(r => r.step).join(', ')}.`}</Alert>}
      <List dense aria-label="Steps run">
        {report.ran.map((r, i) => (
          <ListItem key={i}>
            {ranLine(r) || (
              <span>{`${r.step}: `}<Link href={r.url} target="_blank" rel="noreferrer">{r.url}</Link></span>
            )}
          </ListItem>
        ))}
      </List>
    </>
  );
}

// Who holds an apply off, when its answer says it wrote nothing because
// something else runs; null for any other answer.
//   a result that exited 79 with report.locked (src/store.js lockReason:
//     "cycle <pid>@<host> started <at> still holds the lock"): that text
//     without "still holds the lock";
//   a 409 of src/ui/actions.js runExclusive ("fleet <id>: <action> is running
//     (started <at>); one action at a time"): "<action> (started <at>)".
// A 409 that names no running action is an error like any other.
export function holderOf({ result, error }) {
  if (error) {
    if (error.status !== 409) return null;
    const m = /: (\S+) is running \(started ([^)]+)\)/.exec(String(error.message));
    return m ? `${m[1]} (started ${m[2]})` : null;
  }
  if (!result || result.exit !== EXIT_LOCKED) return null;
  const report = result.report;
  if (!report || typeof report !== 'object' || typeof report.locked !== 'string') return null;
  return report.locked.replace(/\s+still holds the lock$/, '');
}

// m:ss of a time waited, in milliseconds.
function waitedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// The time waited since `since`, read each second.
function Waited({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <Box component="span">{` · waited ${waitedText(now - since)}`}</Box>;
}

// The commands of a refused item, each with the rule that would allow it,
// behind a disclosure that is closed at first.
function Refused({ refused }) {
  const listId = useId();
  const [shown, setShown] = useState(false);
  return (
    <Box>
      <Button size="small" aria-expanded={shown} aria-controls={shown ? listId : undefined} onClick={() => setShown(v => !v)}>
        {shown ? 'Hide the commands' : 'Show the commands'}
      </Button>
      {shown && (
        <List dense id={listId} aria-label="Refused commands">
          {refused.map((x, i) => (
            <ListItem key={i} sx={{ display: 'block' }}>
              <Box component="code" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13 }}>{x.command}</Box>
              <Typography component="span" variant="body2" color="text.secondary">{` (${x.rule})`}</Typography>
            </ListItem>
          ))}
        </List>
      )}
    </Box>
  );
}

// --- The queue (A1.0b), one store per fleet, outside the React tree ---------------
//   states   item id -> the step's state: { choice, note, allow, preview, apply, skipped, gone }
//   items    the list as last read, gone items kept (null before the wizard first opens)
//   listed   the ids the last read listed (null before the first read)
//   queue    the jobs not yet sent, in the order of the clicks: { id, body }
//   current  the job that is sent or waiting: { id, body, timer, stopped }
//   lastApplyAt  when the last apply that succeeded ended (ms), null before one
//   closed   the fleet was closed from the wizard
const fleetStores = new Map();

function storeOf(fleetId) {
  let s = fleetStores.get(fleetId);
  if (!s) {
    s = { fleetId, states: {}, items: null, listed: null, listError: null, queue: [], current: null, version: 0, readSeq: 0, lastApplyAt: null, closed: false, listeners: new Set() };
    fleetStores.set(fleetId, s);
  }
  return s;
}

const pendingOf = s => s.queue.length + (s.current ? 1 : 0);

// The browser warns before a page reload or close while any apply is pending.
const warnUnload = e => { e.preventDefault(); e.returnValue = ''; return ''; };
let warning = false;
function syncWarning() {
  const want = [...fleetStores.values()].some(s => pendingOf(s) > 0);
  if (want === warning || typeof window === 'undefined') return;
  warning = want;
  if (want) window.addEventListener('beforeunload', warnUnload);
  else window.removeEventListener('beforeunload', warnUnload);
}

function emit(s) {
  s.version += 1;
  for (const l of [...s.listeners]) l();
  syncWarning();
}

function patchStep(s, id, next) {
  s.states = { ...s.states, [id]: typeof next === 'function' ? next(s.states[id] || {}) : next };
  emit(s);
}

// Everything stops and is forgotten (tests, between runs).
export function resetUnblockQueues() {
  for (const s of fleetStores.values()) {
    if (s.current) { s.current.stopped = true; if (s.current.timer !== null) clearTimeout(s.current.timer); }
  }
  fleetStores.clear();
  syncWarning();
}

// The wizard opens on a store with nothing pending: it starts afresh, on the
// items it was given. Without that, the store is as the last wizard left it.
function begin(s, items) {
  if (pendingOf(s) > 0) return false;
  s.states = {};
  s.lastApplyAt = null;
  s.closed = false;
  s.items = items;
  s.listed = null;
  s.listError = null;
  return true;
}

const notListed = result => Boolean(result && result.exit === 1 && result.report && typeof result.report.error === 'string' && /^no blocked item /.test(result.report.error));

// The list as read again: a new item gets a step; an item no longer listed is
// gone unless it was applied here (its result is kept) or its request is out; a
// queued one is taken out of the queue, with no request sent for it.
function follow(s, fresh) {
  const listed = new Set(fresh.map(i => i.id));
  const known = new Set(s.items.map(i => i.id));
  s.items = [...s.items.map(p => fresh.find(f => f.id === p.id) || p), ...fresh.filter(f => !known.has(f.id))];
  s.listed = listed;
  const states = { ...s.states };
  for (const it of s.items) {
    const st = states[it.id] || {};
    const status = st.apply && st.apply.status;
    if (listed.has(it.id)) { if (st.gone) states[it.id] = { ...st, gone: false }; continue; }
    if (status === 'done' || status === 'running' || status === 'waiting') continue;
    if (status === 'queued') s.queue = s.queue.filter(j => j.id !== it.id);
    states[it.id] = { ...st, apply: undefined, gone: true };
  }
  s.states = states;
  emit(s);
}

function refresh(s) {
  const seq = ++s.readSeq;
  return getUnblock(s.fleetId).then(
    data => { if (seq === s.readSeq) { s.listError = null; follow(s, data.items); } },
    error => { if (seq === s.readSeq) { s.listError = error.message; emit(s); } },
  );
}

function previewStep(s, id, body, key) {
  patchStep(s, id, st => ({ ...st, preview: { status: 'running', key } }));
  runUnblock(s.fleetId, 'preview', body).then(
    result => {
      patchStep(s, id, st => ({ ...st, preview: { status: 'done', key, result }, ...(notListed(result) ? { gone: true } : {}) }));
      if (notListed(result)) refresh(s);
    },
    error => patchStep(s, id, st => ({ ...st, preview: { status: 'error', key, error } })),
  );
}

// The job's answer is in: shown, and the list read again when it succeeded,
// before the next job is sent (a step that the answer removed sends nothing).
function finish(s, job, answer) {
  if (s.current === job) s.current = null;
  const { result, error } = answer;
  if (result && result.exit === 0) s.lastApplyAt = Date.now();
  if (notListed(result)) patchStep(s, job.id, st => ({ ...st, apply: undefined, gone: true }));
  else patchStep(s, job.id, st => ({ ...st, apply: error ? { status: 'error', error } : { status: 'done', result } }));
  const read = notListed(result) || (result && result.exit === 0) ? refresh(s) : Promise.resolve();
  read.then(() => pump(s));
}

// Sends the first job when none is out. An answer that says another cycle holds
// the lock, or that an action of the fleet runs (holderOf), wrote nothing: the
// same request is sent again every WAIT_MS, up to WAIT_MAX_MS.
function pump(s) {
  if (s.current || !s.queue.length) return;
  const job = { ...s.queue.shift(), timer: null, stopped: false };
  s.current = job;
  const since = Date.now();
  patchStep(s, job.id, st => ({ ...st, apply: { status: 'running' } }));
  const send = () => {
    job.timer = null;
    runUnblock(s.fleetId, 'apply', job.body).then(result => ({ result }), error => ({ error })).then(answer => {
      const holder = holderOf(answer);
      if (holder === null) { finish(s, job, answer); return; }
      if (job.stopped) return;
      if (Date.now() - since >= WAIT_MAX_MS) {
        s.current = null;
        patchStep(s, job.id, st => ({ ...st, apply: { status: 'expired', holder } }));
        pump(s);
        return;
      }
      patchStep(s, job.id, st => ({ ...st, apply: { status: 'waiting', holder, since } }));
      job.timer = setTimeout(send, WAIT_MS);
    });
  };
  send();
}

function enqueue(s, id, body) {
  s.queue.push({ id, body });
  patchStep(s, id, st => ({ ...st, apply: { status: 'queued' } }));
  pump(s);
}

// Cancel takes out a step that is queued (no request is sent for it) or waiting
// (the request last answered wrote nothing). One that is sent has no Cancel.
function cancelStep(s, id) {
  const st = s.states[id] || {};
  const status = st.apply && st.apply.status;
  if (status === 'queued') s.queue = s.queue.filter(j => j.id !== id);
  else if (status === 'waiting' && s.current && s.current.id === id) {
    s.current.stopped = true;
    if (s.current.timer !== null) clearTimeout(s.current.timer);
    s.current = null;
  } else return;
  patchStep(s, id, x => ({ ...x, apply: undefined }));
  pump(s);
}

// What a step's state means: the choice, its request body, and whether it can
// be previewed, applied, or has been. state.apply is one of
//   { status: 'queued' }                   clicked, not sent: one apply is sent at a time
//   { status: 'running' }                  the first request is out
//   { status: 'waiting', holder, since }   refused by the lock or a running action; sent again every WAIT_MS
//   { status: 'expired', holder }          WAIT_MAX_MS passed; nothing written
//   { status: 'done', result }             any other answer of the command
//   { status: 'error', error }             any other error
function derive(item, state) {
  const choice = state.choice === undefined ? item.recommended : state.choice;
  const note = state.note || '';
  const option = item.options.find(o => o.key === choice) || null;
  const needsNote = Boolean(option && option.noteRequired);
  const ready = Boolean(option) && (!needsNote || note.trim() !== '') && note.length <= NOTE_MAX;
  // The rules to allow for the package, in the item's order.
  const allow = (item.allowable || []).filter(r => (state.allow || []).includes(r));
  const body = { item: item.id, option: choice, ...(note.trim() ? { note } : {}), ...(allow.length ? { allow } : {}) };
  const key = JSON.stringify(body);
  const status = state.apply && state.apply.status;
  const done = status === 'done';
  return {
    choice, note, needsNote, ready, body, key, allow,
    previewed: Boolean(state.preview && state.preview.status === 'done' && state.preview.key === key && state.preview.result.exit === 0),
    // A wait wrote nothing: the step is not applied.
    queued: status === 'queued',
    running: status === 'running',
    waiting: status === 'waiting',
    expired: status === 'expired',
    applied: done,
    succeeded: done && state.apply.result.exit === 0,
    failed: status === 'error' || (done && state.apply.result.exit !== 0),
    gone: Boolean(state.gone),
    // Queued or sent: the step is in the queue's hands.
    active: status === 'queued' || status === 'running' || status === 'waiting',
    busy: Boolean((state.preview && state.preview.status === 'running') || status === 'queued' || status === 'running' || status === 'waiting'),
  };
}

// What the stepper says of a step, or null.
function caption(d, state) {
  if (d.gone) return ['no longer blocked', 'text.secondary'];
  if (d.queued) return ['queued', 'text.secondary'];
  if (d.running) return ['applying', 'info.main'];
  if (d.waiting) return ['waiting', 'info.main'];
  if (d.succeeded) return ['applied', 'success.main'];
  if (d.failed) return ['failed', 'error.main'];
  if (d.expired) return ['not applied', 'warning.main'];
  if (state.skipped) return ['skipped', 'warning.main'];
  return null;
}

// Close fleet on a finished fleet's latch (UW.3). CloseFleetButton needs the
// fleet's id, repo and epic: the fleet prop when the caller has it, else the
// entry of GET /api/fleets. A read that fails is shown, and no button is.
function CloseFleet({ fleetId, fleet, closed, onClosed }) {
  const [entry, setEntry] = useState(fleet ? { status: 'ok', fleet } : { status: 'loading' });
  useEffect(() => {
    if (fleet) { setEntry({ status: 'ok', fleet }); return undefined; }
    let live = true;
    get('/api/fleets').then(
      r => {
        if (!live) return;
        const found = (r.fleets || []).find(f => f.id === fleetId);
        setEntry(found ? { status: 'ok', fleet: found } : { status: 'error', message: `fleet ${fleetId} is not in GET /api/fleets` });
      },
      error => { if (live) setEntry({ status: 'error', message: error.message }); },
    );
    return () => { live = false; };
  }, [fleetId, fleet]);
  if (closed && entry.status !== 'ok') return <Alert severity="success">The fleet is closed.</Alert>;
  if (entry.status === 'loading') return <Loading label="reading the fleet" rows={1} />;
  if (entry.status === 'error') return <Alert severity="warning">{`Close fleet is not offered: ${entry.message}`}</Alert>;
  // closed: false, whatever the entry says: a closed fleet has no wizard items.
  // Once closed the button is hidden, not unmounted: its dialog still shows the result.
  return (
    <Box>
      {closed && <Alert severity="success">The fleet is closed.</Alert>}
      <CloseFleetButton
        fleet={{ ...entry.fleet, closed: false }}
        buttonProps={{ variant: 'outlined', color: 'error', style: closed ? { display: 'none' } : undefined }}
        onDone={result => { if (result && result.exit === 0 && result.report && result.report.closed === true && result.report.dryRun === false) onClosed(); }}
      />
    </Box>
  );
}

// An option whose text grants something: a permission, a path, a directory.
const GRANTS = /\ballow|permission|may run|may write|add-dir/i;

function ItemStep({ item, items, readOnly, reason, state, setState, goTo, lock, retry, cancel, close }) {
  const noteId = useId();
  const { choice, note, needsNote, applied, waiting, queued, running, expired, previewed, busy, gone, allow } = derive(item, state);
  // The choice and the note are held once applied, and while the apply is queued, sent or waits.
  const held = applied || waiting || queued || running;
  const change = patch => setState(s => ({ ...s, ...patch }));
  const toggleRule = rule => setState(s => {
    const have = s.allow || [];
    return { ...s, allow: have.includes(rule) ? have.filter(r => r !== rule) : [...have, rule] };
  });
  const chosen = item.options.find(o => o.key === choice) || null;
  const grantsNothing = Boolean(item.ask) && Boolean(chosen) && !chosen.hold && GRANTS.test(chosen.label) && allow.length === 0;
  const target = item.goto ? items.findIndex(i => i.id === item.goto) : -1;
  const plan = state.preview && state.preview.status === 'done' && state.preview.result.report && Array.isArray(state.preview.result.report.plan)
    ? state.preview.result.report.plan : null;

  const head = (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap', rowGap: 1 }}>
      <Chip label={sourceLabel(item)} color={item.source === 'alarm' ? 'warning' : 'default'} size="small" />
      {item.gate && <Chip label="gate" color="secondary" size="small" />}
      {item.issue && (
        <Typography variant="subtitle1">
          {item.url ? <Link href={item.url} target="_blank" rel="noreferrer">{`#${item.issue}`}</Link> : `#${item.issue}`}
          {item.title ? ` ${item.title}` : ''}
        </Typography>
      )}
    </Stack>
  );
  // An item the fleet no longer lists, and not applied here: nothing to preview or apply.
  if (gone) {
    return (
      <Stack spacing={2}>
        {head}
        <Alert severity="info">no longer blocked</Alert>
      </Stack>
    );
  }

  return (
    <Stack spacing={2}>
      {head}
      {readOnly && <Alert severity="info">{reason}</Alert>}
      {item.blocker && <Fields fields={item.blocker.fields} />}
      {item.alarm && <Typography variant="body2" color="text.secondary">{item.alarm.detail}</Typography>}
      {item.held && (
        <Box>
          {item.held.dependencyLine && <Typography variant="body2">{item.held.dependencyLine}</Typography>}
          {item.held.dependsOn.map(d => (
            <Typography key={d.branch} variant="body2" color="text.secondary">{`${d.branch}: ${d.merged ? 'merged' : 'not merged'}`}</Typography>
          ))}
        </Box>
      )}
      {item.question && <Typography variant="h6" component="p">{item.question}</Typography>}
      {item.complete && !readOnly && close}
      {Array.isArray(item.refused) && item.refused.length > 0 && <Refused refused={item.refused} />}
      {!item.optionsParsed && item.raw && (
        <>
          <Alert severity="warning">options not parsed</Alert>
          <Box component="pre" sx={{ m: 0, p: 1, bgcolor: 'action.hover', borderRadius: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13 }}>{item.raw}</Box>
        </>
      )}
      {item.recommendation && <Typography variant="body2">{`Recommendation: ${item.recommendation}`}</Typography>}
      {item.otherAsks && item.otherAsks.length > 0 && (
        <Alert severity="info">{`Other open asks of this BLOCKER.md: ${item.otherAsks.join(', ')}. It stays on the branch until they are decided too.`}</Alert>
      )}
      {item.note && <Alert severity="info">{item.note}</Alert>}
      {item.goto !== undefined && (
        target >= 0
          ? <Box><Button variant="outlined" onClick={() => goTo(target)}>Go to the ask</Button></Box>
          : <Alert severity="info">{'This package\'s ask is not among the blocked items.'}</Alert>
      )}
      {item.options.length > 0 && (
        <FormControl>
          <FormLabel id={`${noteId}-options`}>Options</FormLabel>
          <RadioGroup aria-labelledby={`${noteId}-options`} value={choice || ''} onChange={e => change({ choice: e.target.value })}>
            {item.options.map(o => (
              <Box key={o.key}>
                <FormControlLabel value={o.key} control={<Radio disabled={held} />} label={optionText(item, o)} />
                {o.manual && o.key === choice && (
                  <Box sx={{ ml: 4 }}><Link href={o.manual} target="_blank" rel="noreferrer">{`Open ${o.manual}`}</Link></Box>
                )}
              </Box>
            ))}
          </RadioGroup>
        </FormControl>
      )}
      {Array.isArray(item.allowable) && item.allowable.length > 0 && (
        <FormControl component="fieldset">
          <FormLabel component="legend">Also allow for this package</FormLabel>
          {item.allowable.map(rule => (
            <Box key={rule}>
              <FormControlLabel
                control={<Checkbox checked={allow.includes(rule)} disabled={held || readOnly} onChange={() => toggleRule(rule)} />}
                label={rule}
              />
              {(item.allowableWriters || []).includes(rule) && (
                <Typography variant="body2" color="warning.main" sx={{ ml: 4 }}>{`${rule} lets the worker write outside its lane.`}</Typography>
              )}
            </Box>
          ))}
        </FormControl>
      )}
      {grantsNothing && (
        <Alert severity="warning">This option grants a permission, but no rule is selected: the worker will meet the same refusal.</Alert>
      )}
      {item.decideBy && <Typography variant="body2">{`Decide by: ${item.decideBy}`}</Typography>}
      {item.costOfWaiting && <Typography variant="body2">{`Cost of waiting: ${item.costOfWaiting}`}</Typography>}
      {item.options.length > 0 && (
        <>
          <TextField
            id={noteId}
            label={needsNote ? 'Note (required)' : 'Note'}
            multiline
            minRows={2}
            fullWidth
            value={note}
            disabled={held}
            onChange={e => change({ note: e.target.value })}
            inputProps={{ maxLength: NOTE_MAX }}
            helperText="Recorded on the epic with the decision."
          />
        </>
      )}
      {state.preview && state.preview.status === 'running' && <Loading label="previewing" rows={2} />}
      {state.preview && state.preview.status === 'error' && <Alert severity="error">{state.preview.error.message}</Alert>}
      {state.preview && state.preview.status === 'done' && !plan && (
        <Alert severity="error">{`fleet unblock apply exited ${state.preview.result.exit}: ${(state.preview.result.stderrTail || '').trim() || 'no plan'}`}</Alert>
      )}
      {plan && !applied && (
        <Box>
          <Alert severity="info">Dry run: nothing was written. Apply takes these steps, in order, and stops at the first that fails.</Alert>
          <List dense aria-label="Plan">
            {plan.map((s, i) => (
              <ListItem key={i}>
                <span>
                  {`${s.step}: ${s.detail}`}
                  {s.url && item.issue && <>{' '}<Link href={s.url} target="_blank" rel="noreferrer">{`#${item.issue}`}</Link></>}
                </span>
              </ListItem>
            ))}
          </List>
        </Box>
      )}
      {!readOnly && !applied && !waiting && !queued && lock.held && (
        <Alert severity="info">{chosen && chosen.hold ? `${lock.reason}. A hold is saved without waiting for it.` : `${lock.reason}. Apply waits for it to end.`}</Alert>
      )}
      {queued && (
        <Alert severity="info" action={<Button color="inherit" size="small" onClick={cancel}>Cancel</Button>}>
          Queued: it is sent when the applies before it end.
        </Alert>
      )}
      {waiting && (
        <Alert severity="info" action={<Button color="inherit" size="small" onClick={cancel}>Cancel</Button>}>
          {`Waiting for ${state.apply.holder} to end`}
          <Waited since={state.apply.since} />
        </Alert>
      )}
      {expired && (
        <Alert
          severity="warning"
          action={<Button color="inherit" size="small" disabled={busy || !previewed} onClick={retry}>Retry</Button>}
        >
          {`Not applied: ${state.apply.holder} did not end in ${WAIT_MAX_MS / 60000} minutes; nothing written.`}
        </Alert>
      )}
      {state.apply && state.apply.status === 'running' && <Loading label="applying" rows={2} />}
      {state.apply && state.apply.status === 'error' && <Alert severity="error">{state.apply.error.message}</Alert>}
      {applied && <Result result={state.apply.result} />}
    </Stack>
  );
}

const FREE = { held: false };

// initialItem (G0.8): the id of the item the wizard opens at, for a caller that
// opens it for one item (a Blocked card); without it, the first. An id that
// names no listed item throws: no other item is shown in its place.
// initialOption (A0.5): the key of the option chosen on that item when the
// wizard opens, for a caller whose button is one option (Needs you); without
// it, the recommended one. It needs initialItem, and a key that is none of the
// item's options throws: no other option is chosen in its place.
export default function UnblockWizard({ open, fleetId, fleet, data, lock: polled, onClose, initialItem, initialOption }) {
  const titleId = useId();
  const confirmId = useId();
  const store = storeOf(fleetId);
  // Opening on a store with nothing pending starts afresh, on the items given;
  // one with applies pending is shown as it is (begin).
  const opened = useRef(false);
  if (open && !opened.current) {
    opened.current = true;
    if (begin(store, data.items) && initialOption !== undefined) {
      // The option chosen on opening, on a store begun now.
      const chosen = store.items.find(i => i.id === initialItem);
      if (!chosen) throw new Error(`UnblockWizard: initialOption ${JSON.stringify(initialOption)} needs an initialItem among ${JSON.stringify(store.items.map(i => i.id))}, got ${JSON.stringify(initialItem)}`);
      if (!chosen.options.some(o => o.key === initialOption)) throw new Error(`UnblockWizard: no option ${JSON.stringify(initialOption)} of ${JSON.stringify(chosen.id)} among ${JSON.stringify(chosen.options.map(o => o.key))}`);
      store.states = { [chosen.id]: { choice: initialOption } };
    }
  }
  if (!open) opened.current = false;
  const items = store.items || data.items;
  const subscribe = useCallback(cb => { store.listeners.add(cb); return () => { store.listeners.delete(cb); }; }, [store]);
  useSyncExternalStore(subscribe, () => store.version);
  const states = store.states;
  // The newest lock read: the poll's, else the list's; a peer's is null (free here).
  const lock = polled || data.lock || FREE;
  const [active, setActive] = useState(() => {
    if (initialItem === undefined) return 0;
    const at = items.findIndex(i => i.id === initialItem);
    if (at < 0) throw new Error(`UnblockWizard: no item ${JSON.stringify(initialItem)} among ${JSON.stringify(items.map(i => i.id))}`);
    return at;
  });
  const [confirming, setConfirming] = useState(false);
  const last = items.length;   // the Run cycle step
  const label = i => (i === last ? 'Run cycle' : stepLabel(items[i]));
  const setStateOf = id => next => patchStep(store, id, next);
  const stateOf = i => states[items[i].id] || {};
  const pending = pendingOf(store);
  const succeeded = items.filter((it, i) => derive(it, stateOf(i)).succeeded);
  const appliedCount = succeeded.length;
  const latch = items.find(i => i.source === 'latch');
  const resumed = Boolean(latch) && succeeded.includes(latch) && states[latch.id].apply.result.report
    && Array.isArray(states[latch.id].apply.result.report.ran) && states[latch.id].apply.result.report.ran.some(r => r.step === 'resume' && r.ok);
  const latchedNow = Boolean(latch) && !resumed;
  // A cycle that holds the lock and began after the last apply acts on the decisions.
  const holder = lock.held && typeof lock.reason === 'string' ? lock.reason.replace(/\s+still holds the lock$/, '') : null;
  const acts = holder !== null && beganAfter(holder, store.lastApplyAt);
  const cycleBlock = pending > 0
    ? `${pending} ${pending === 1 ? 'apply is' : 'applies are'} pending: Run cycle is off until ${pending === 1 ? 'it ends' : 'they end'}.`
    : acts ? actsOnDecisions(holder)
    : appliedCount === 0
      ? 'Nothing is applied: a cycle now would meet the same blocks.'
      : latchedNow ? 'the fleet is latched; resume it first' : null;

  const onItem = active < last;
  const item = onItem ? items[active] : null;
  const current = onItem ? derive(item, stateOf(active)) : null;
  const setCurrent = onItem ? setStateOf(item.id) : null;
  // Another step can be previewed while an apply runs: a preview is a dry run.
  const preview = () => previewStep(store, item.id, current.body, current.key);
  // The next step after `from` that is still open: not gone, not applied, not in
  // the queue, not skipped. None: the wizard stays where it is.
  const nextOpen = from => {
    for (let j = from + 1; j < last; j++) {
      const d = derive(items[j], stateOf(j));
      if (!d.gone && !d.applied && !d.active && !stateOf(j).skipped) return j;
    }
    return from;
  };
  // Apply puts the step in the queue and moves on at once.
  const apply = () => {
    enqueue(store, item.id, current.body);
    setActive(a => nextOpen(a));
  };
  // Retry of a step that was not applied stays on it.
  const retry = () => enqueue(store, item.id, current.body);
  const cancel = () => cancelStep(store, item.id);
  // Next on an item step not applied asks first; continuing marks it skipped.
  // A step that is queued or sent, or gone, is not asked about.
  const next = () => {
    if (onItem && !data.readOnly && !current.succeeded && !current.active && !current.gone) setConfirming(true);
    else setActive(a => a + 1);
  };
  const skip = () => {
    setCurrent(s => ({ ...s, skipped: true }));
    setConfirming(false);
    setActive(a => a + 1);
  };

  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="md">
      <DialogTitle id={titleId}>Unblock fleet</DialogTitle>
      <DialogContent>
        <Stepper nonLinear activeStep={active} alternativeLabel sx={{ mb: 3 }} role="tablist">
          {[...items.map((_, i) => i), last].map(i => {
            const d = i < last ? derive(items[i], stateOf(i)) : null;
            const cap = d ? caption(d, stateOf(i)) : null;
            return (
              <Step key={i} completed={Boolean(d && d.succeeded)}>
                <StepButton
                  role="tab"
                  aria-label={label(i)}
                  aria-selected={i === active}
                  onClick={() => setActive(i)}
                  optional={cap ? <Typography variant="caption" color={cap[1]}>{cap[0]}</Typography> : undefined}
                >
                  {label(i)}
                </StepButton>
              </Step>
            );
          })}
        </Stepper>
        {store.listError && <Alert severity="warning" sx={{ mb: 2 }}>{`The list could not be read again: ${store.listError}`}</Alert>}
        <Box role="tabpanel" aria-label={label(active)}>
          {onItem
            ? (
              <ItemStep
                key={item.id}
                item={item}
                items={items}
                readOnly={data.readOnly}
                reason={data.reason}
                state={stateOf(active)}
                setState={setCurrent}
                goTo={setActive}
                lock={lock}
                retry={retry}
                cancel={cancel}
                close={<CloseFleet fleetId={fleetId} fleet={fleet} closed={store.closed} onClosed={() => { store.closed = true; emit(store); }} />}
              />
            )
            : (
              <Stack spacing={2}>
                <Typography>{`${appliedCount} of ${items.length} item${items.length === 1 ? '' : 's'} applied.`}</Typography>
                {data.readOnly
                  ? <Alert severity="info">{data.reason}</Alert>
                  : store.closed
                    ? <Alert severity="info">The fleet is closed: no cycle runs.</Alert>
                    : (
                    <>
                      <Typography variant="body2">The next cycle acts on the decisions: it reaps an unparked package, re-dispatches on a REWORK, and launches what is ready.</Typography>
                      {cycleBlock && <Alert severity={acts && pending === 0 ? 'info' : 'warning'}>{cycleBlock}</Alert>}
                      <Box><ActionButton fleetId={fleetId} action="cycle" disabled={Boolean(cycleBlock)} decidedAt={store.lastApplyAt === null ? undefined : store.lastApplyAt} buttonProps={{ variant: 'contained' }} /></Box>
                    </>
                  )}
              </Stack>
            )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button disabled={active === 0} onClick={() => setActive(a => a - 1)}>Back</Button>
        {onItem && item.options.length > 0 && !current.gone && (
          <>
            <Button variant="outlined" disabled={data.readOnly || !current.ready || current.busy || current.applied} onClick={preview}>Preview</Button>
            <Button variant="contained" disabled={data.readOnly || !current.previewed || current.busy || current.applied} onClick={apply}>Apply</Button>
          </>
        )}
        <Button disabled={active === last} onClick={next}>Next</Button>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
      <Dialog open={confirming} onClose={() => setConfirming(false)} aria-labelledby={confirmId}>
        <DialogTitle id={confirmId}>Continue without applying?</DialogTitle>
        <DialogContent>
          <Typography>{onItem ? `${label(active)} is not applied; continue without applying?` : ''}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirming(false)}>Stay</Button>
          <Button variant="contained" onClick={skip}>Continue</Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}
