import { useId, useState } from 'react';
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
// The cycle lock (UW.2): an apply runs under it. lock is the newest one read,
// the packages poll's (the lock prop, from App) or else the list's (data.lock):
// { held: false } or { held: true, holder, reason }. While it is held, Apply
// is disabled with the holder named. An apply refused with exit 79 (another
// cycle held the lock) writes nothing: the step shows the holder, "nothing
// written" and Retry, and counts the lock held until the next lock read.

export const NOTE_MAX = 2000;
// `fleet unblock apply` exits 79 when another cycle holds the lock (src/unblock.js EXIT.locked).
export const EXIT_LOCKED = 79;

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

// What a step's state means: the choice, its request body, and whether it can
// be previewed, applied, or has been.
// The report of an apply refused by the cycle lock, or null.
function lockRefusal(apply) {
  if (!apply || apply.status !== 'done' || apply.result.exit !== EXIT_LOCKED) return null;
  const report = apply.result.report;
  return report && typeof report === 'object' && typeof report.locked === 'string' ? report : null;
}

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
    // A refusal by the lock wrote nothing: the step is not applied, and can be retried.
    refused: lockRefusal(state.apply),
    applied: Boolean(state.apply && state.apply.status === 'done' && !lockRefusal(state.apply)),
    succeeded: Boolean(state.apply && state.apply.status === 'done' && state.apply.result.exit === 0),
    busy: Boolean((state.preview && state.preview.status === 'running') || (state.apply && state.apply.status === 'running')),
  };
}

function ItemStep({ item, items, readOnly, reason, state, setState, goTo, lock, retry }) {
  const noteId = useId();
  const { choice, note, needsNote, applied, refused, previewed, busy } = derive(item, state);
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
                <FormControlLabel value={o.key} control={<Radio disabled={applied} />} label={optionText(item, o)} />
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
            disabled={applied}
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
      {!readOnly && !applied && lock.held && <Alert severity="warning">{`Apply waits: ${lock.reason}. It is enabled again when the lock is free.`}</Alert>}
      {refused && (
        <Alert
          severity="warning"
          action={<Button color="inherit" size="small" disabled={lock.held || busy || !previewed} onClick={retry}>Retry</Button>}
        >
          {`Not applied: ${refused.locked}; nothing written.`}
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
  const read = polled || data.lock || FREE;
  // A refusal (exit 79) counts the lock held until the next read replaces this one.
  const [refusal, setRefusal] = useState(null);
  const lock = refusal && refusal.against === read ? refusal.lock : read;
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
  const apply = () => {
    const { body } = current;
    setCurrent(s => ({ ...s, apply: { status: 'running' } }));
    runUnblock(fleetId, 'apply', body).then(
      result => {
        const refused = lockRefusal({ status: 'done', result });
        if (refused) setRefusal({ against: read, lock: { held: true, reason: refused.locked } });
        setCurrent(s => ({ ...s, apply: { status: 'done', result } }));
      },
      error => setCurrent(s => ({ ...s, apply: { status: 'error', error } })),
    );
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
            <Button variant="contained" disabled={data.readOnly || !current.previewed || current.busy || current.applied || lock.held} onClick={apply}>Apply</Button>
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
