import { useEffect, useId, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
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
import { runUnblock } from '../../api.js';
import ActionButton from '../actions/ActionButton.jsx';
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
// held the step says so; Apply is enabled once previewed, lock or no lock.
// Apply waits by itself. An apply that exits 79 (another cycle held the lock),
// or that the server answers with a 409 because an action of the fleet runs,
// wrote nothing: the step says "Waiting for <holder> to end" with the time
// waited and Cancel, and the same request is sent again every WAIT_MS. It
// stops at the first other answer, on Cancel, when the wizard closes, or after
// WAIT_MAX_MS, when the step says "Not applied" with Retry. No other error is
// sent again. While a step waits, its choice and note are held.
// A refused item (item.refused, A0.5b) lists its commands under "Show the
// commands", closed at first; its question names the rules only.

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

// What a step's state means: the choice, its request body, and whether it can
// be previewed, applied, or has been. state.apply is one of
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
  const body = { item: item.id, option: choice, ...(note.trim() ? { note } : {}) };
  const key = JSON.stringify(body);
  return {
    choice, note, needsNote, ready, body, key,
    previewed: Boolean(state.preview && state.preview.status === 'done' && state.preview.key === key && state.preview.result.exit === 0),
    // A wait wrote nothing: the step is not applied.
    waiting: Boolean(state.apply && state.apply.status === 'waiting'),
    expired: Boolean(state.apply && state.apply.status === 'expired'),
    applied: Boolean(state.apply && state.apply.status === 'done'),
    succeeded: Boolean(state.apply && state.apply.status === 'done' && state.apply.result.exit === 0),
    busy: Boolean((state.preview && state.preview.status === 'running') || (state.apply && (state.apply.status === 'running' || state.apply.status === 'waiting'))),
  };
}

function ItemStep({ item, items, readOnly, reason, state, setState, goTo, lock, retry, cancel }) {
  const noteId = useId();
  const { choice, note, needsNote, applied, waiting, expired, previewed, busy } = derive(item, state);
  // The choice and the note are held once applied, and while an apply waits.
  const held = applied || waiting;
  const change = patch => setState(s => ({ ...s, ...patch }));
  const target = item.goto ? items.findIndex(i => i.id === item.goto) : -1;
  const plan = state.preview && state.preview.status === 'done' && state.preview.result.report && Array.isArray(state.preview.result.report.plan)
    ? state.preview.result.report.plan : null;

  return (
    <Stack spacing={2}>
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
      {!readOnly && !applied && !waiting && lock.held && <Alert severity="info">{`${lock.reason}. Apply waits for it to end.`}</Alert>}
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
export default function UnblockWizard({ open, fleetId, data, lock: polled, onClose, initialItem, initialOption }) {
  const titleId = useId();
  const confirmId = useId();
  const items = data.items;
  // The newest lock read: the poll's, else the list's; a peer's is null (free here).
  const lock = polled || data.lock || FREE;
  const [active, setActive] = useState(() => {
    if (initialItem === undefined) return 0;
    const at = items.findIndex(i => i.id === initialItem);
    if (at < 0) throw new Error(`UnblockWizard: no item ${JSON.stringify(initialItem)} among ${JSON.stringify(items.map(i => i.id))}`);
    return at;
  });
  const [states, setStates] = useState(() => {
    if (initialOption === undefined) return {};
    const item = items.find(i => i.id === initialItem);
    if (!item) throw new Error(`UnblockWizard: initialOption ${JSON.stringify(initialOption)} needs an initialItem among ${JSON.stringify(items.map(i => i.id))}, got ${JSON.stringify(initialItem)}`);
    if (!item.options.some(o => o.key === initialOption)) throw new Error(`UnblockWizard: no option ${JSON.stringify(initialOption)} of ${JSON.stringify(item.id)} among ${JSON.stringify(item.options.map(o => o.key))}`);
    return { [item.id]: { choice: initialOption } };
  });
  const [confirming, setConfirming] = useState(false);
  // The applies that wait, by item id: { timer, stopped }. A step's wait goes on
  // while another step is shown.
  const waits = useRef(new Map());
  const stopWait = id => {
    const loop = waits.current.get(id);
    if (!loop) return;
    loop.stopped = true;
    if (loop.timer !== null) clearTimeout(loop.timer);
    waits.current.delete(id);
  };
  // The wizard closes (open false, or unmounted): every wait stops, and a step
  // that waited is as it was before Apply.
  useEffect(() => {
    if (open) return undefined;
    for (const id of [...waits.current.keys()]) stopWait(id);
    setStates(all => Object.fromEntries(Object.entries(all).map(([id, s]) => [id, s.apply && s.apply.status === 'waiting' ? { ...s, apply: undefined } : s])));
    return undefined;
  }, [open]);
  useEffect(() => () => { for (const id of [...waits.current.keys()]) stopWait(id); }, []);
  const last = items.length;   // the Run cycle step
  const label = i => (i === last ? 'Run cycle' : stepLabel(items[i]));
  const setStateOf = id => next => setStates(all => ({ ...all, [id]: typeof next === 'function' ? next(all[id] || {}) : next }));
  const stateOf = i => states[items[i].id] || {};
  const succeeded = items.filter((it, i) => derive(it, stateOf(i)).succeeded);
  const appliedCount = succeeded.length;
  const latch = items.find(i => i.source === 'latch');
  const resumed = Boolean(latch) && succeeded.includes(latch) && states[latch.id].apply.result.report
    && Array.isArray(states[latch.id].apply.result.report.ran) && states[latch.id].apply.result.report.ran.some(r => r.step === 'resume' && r.ok);
  const latchedNow = Boolean(latch) && !resumed;
  const cycleBlock = appliedCount === 0
    ? 'Nothing is applied: a cycle now would meet the same blocks.'
    : latchedNow ? 'the fleet is latched; resume it first' : null;

  const onItem = active < last;
  const item = onItem ? items[active] : null;
  const current = onItem ? derive(item, stateOf(active)) : null;
  const setCurrent = onItem ? setStateOf(item.id) : null;
  const preview = () => {
    const { body, key } = current;
    setCurrent(s => ({ ...s, preview: { status: 'running', key } }));
    runUnblock(fleetId, 'preview', body).then(
      result => setCurrent(s => ({ ...s, preview: { status: 'done', key, result } })),
      error => setCurrent(s => ({ ...s, preview: { status: 'error', key, error } })),
    );
  };
  // One apply of the current step: the request, and the same request again
  // every WAIT_MS while its answer says something else runs (holderOf). Any
  // other answer ends it and is shown, whenever it comes: it is what the
  // command did. A stopped loop (Cancel, or the wizard closed) sends nothing
  // more, and drops an answer that says nothing was written.
  const apply = () => {
    const { body } = current;
    const id = item.id;
    const set = setStateOf(id);
    stopWait(id);
    const loop = { timer: null, stopped: false };
    waits.current.set(id, loop);
    const since = Date.now();
    set(s => ({ ...s, apply: { status: 'running' } }));
    const send = () => {
      loop.timer = null;
      runUnblock(fleetId, 'apply', body).then(result => ({ result }), error => ({ error })).then(answer => {
        const holder = holderOf(answer);
        if (holder === null) {
          if (waits.current.get(id) === loop) waits.current.delete(id);
          set(s => ({ ...s, apply: answer.error ? { status: 'error', error: answer.error } : { status: 'done', result: answer.result } }));
          return;
        }
        if (loop.stopped) return;
        if (Date.now() - since >= WAIT_MAX_MS) {
          waits.current.delete(id);
          set(s => ({ ...s, apply: { status: 'expired', holder } }));
          return;
        }
        set(s => ({ ...s, apply: { status: 'waiting', holder, since } }));
        loop.timer = setTimeout(send, WAIT_MS);
      });
    };
    send();
  };
  // Cancel: the wait of the current step stops, and the step is as it was before Apply.
  const cancel = () => {
    stopWait(item.id);
    setCurrent(s => ({ ...s, apply: undefined }));
  };
  // Next on an item step not applied asks first; continuing marks it skipped.
  const next = () => {
    if (onItem && !data.readOnly && !current.succeeded) setConfirming(true);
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
            const skipped = Boolean(d && !d.succeeded && stateOf(i).skipped);
            return (
              <Step key={i} completed={Boolean(d && d.succeeded)}>
                <StepButton
                  role="tab"
                  aria-label={label(i)}
                  aria-selected={i === active}
                  onClick={() => setActive(i)}
                  optional={skipped ? <Typography variant="caption" color="warning.main">skipped</Typography> : undefined}
                >
                  {label(i)}
                </StepButton>
              </Step>
            );
          })}
        </Stepper>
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
                retry={apply}
                cancel={cancel}
              />
            )
            : (
              <Stack spacing={2}>
                <Typography>{`${appliedCount} of ${items.length} item${items.length === 1 ? '' : 's'} applied.`}</Typography>
                {data.readOnly
                  ? <Alert severity="info">{data.reason}</Alert>
                  : (
                    <>
                      <Typography variant="body2">The next cycle acts on the decisions: it reaps an unparked package, re-dispatches on a REWORK, and launches what is ready.</Typography>
                      {cycleBlock && <Alert severity="warning">{cycleBlock}</Alert>}
                      <Box><ActionButton fleetId={fleetId} action="cycle" disabled={Boolean(cycleBlock)} buttonProps={{ variant: 'contained' }} /></Box>
                    </>
                  )}
              </Stack>
            )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button disabled={active === 0} onClick={() => setActive(a => a - 1)}>Back</Button>
        {onItem && item.options.length > 0 && (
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
