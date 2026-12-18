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
// decide-by and cost-of-waiting, a note, Preview (the dry-run plan) and Apply.
// Apply is enabled once a preview of the same choice succeeded. An ask whose
// options were not parsed shows its raw text and takes a free-text decision.
// For a peer (data.readOnly) the wizard is a guide: Preview and Apply are
// disabled with the reason, and there is no Run cycle.

export const NOTE_MAX = 2000;

const FIELDS = [['bucket', 'Bucket'], ['kind', 'Kind'], ['reference', 'Reference'], ['owner', 'Owner'], ['unblocksWhen', 'Un-blocks when']];

export function stepLabel(item) {
  if (item.source === 'blocker') return item.decisionId;
  if (item.source === 'alarm') return item.package ? `${item.package} ${item.alarm.code}` : item.alarm.code;
  return `${item.package} held`;
}

function sourceLabel(item) {
  if (item.source === 'blocker') return 'Parked BLOCKER.md ask';
  if (item.source === 'alarm') return `Decision alarm: ${item.alarm.code}`;
  return 'Held package';
}

function optionText(item, o) {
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

function ItemStep({ fleetId, item, items, readOnly, reason, state, setState, goTo }) {
  const noteId = useId();
  const choice = state.choice === undefined ? item.recommended : state.choice;
  const note = state.note || '';
  const option = item.options.find(o => o.key === choice) || null;
  const needsNote = Boolean(option && option.noteRequired);
  const ready = Boolean(option) && (!needsNote || note.trim() !== '') && note.length <= NOTE_MAX;
  const body = { item: item.id, option: choice, ...(note.trim() ? { note } : {}) };
  const key = JSON.stringify(body);
  const previewed = state.preview && state.preview.status === 'done' && state.preview.key === key && state.preview.result.exit === 0;
  const applied = state.apply && state.apply.status === 'done';
  const busy = (state.preview && state.preview.status === 'running') || (state.apply && state.apply.status === 'running');

  const change = patch => setState({ ...state, ...patch });
  const preview = () => {
    change({ preview: { status: 'running', key } });
    runUnblock(fleetId, 'preview', body).then(
      result => setState(s => ({ ...s, preview: { status: 'done', key, result } })),
      error => setState(s => ({ ...s, preview: { status: 'error', key, error } })),
    );
  };
  const apply = () => {
    change({ apply: { status: 'running' } });
    runUnblock(fleetId, 'apply', body).then(
      result => setState(s => ({ ...s, apply: { status: 'done', result } })),
      error => setState(s => ({ ...s, apply: { status: 'error', error } })),
    );
  };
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
          <Stack direction="row" spacing={1}>
            <Button variant="outlined" disabled={readOnly || !ready || busy || applied} onClick={preview}>Preview</Button>
            <Button variant="contained" disabled={readOnly || !previewed || busy || applied} onClick={apply}>Apply</Button>
          </Stack>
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
            {plan.map((s, i) => <ListItem key={i}>{`${s.step}: ${s.detail}`}</ListItem>)}
          </List>
        </Box>
      )}
      {state.apply && state.apply.status === 'running' && <Loading label="applying" rows={2} />}
      {state.apply && state.apply.status === 'error' && <Alert severity="error">{state.apply.error.message}</Alert>}
      {applied && <Result result={state.apply.result} />}
    </Stack>
  );
}

export default function UnblockWizard({ open, fleetId, data, onClose }) {
  const titleId = useId();
  const items = data.items;
  const [active, setActive] = useState(0);
  const [states, setStates] = useState({});
  const last = items.length;   // the Run cycle step
  const label = i => (i === last ? 'Run cycle' : stepLabel(items[i]));
  const setStateOf = id => next => setStates(all => ({ ...all, [id]: typeof next === 'function' ? next(all[id] || {}) : next }));
  const appliedCount = items.filter(i => states[i.id] && states[i.id].apply && states[i.id].apply.status === 'done'
    && states[i.id].apply.result.exit === 0).length;

  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="md">
      <DialogTitle id={titleId}>Unblock fleet</DialogTitle>
      <DialogContent>
        <Stepper nonLinear activeStep={active} alternativeLabel sx={{ mb: 3 }} role="tablist">
          {[...items.map((_, i) => i), last].map(i => {
            const s = i < last ? states[items[i].id] : null;
            return (
              <Step key={i} completed={Boolean(s && s.apply && s.apply.status === 'done' && s.apply.result.exit === 0)}>
                <StepButton role="tab" aria-label={label(i)} aria-selected={i === active} onClick={() => setActive(i)}>{label(i)}</StepButton>
              </Step>
            );
          })}
        </Stepper>
        <Box role="tabpanel" aria-label={label(active)}>
          {active < last
            ? (
              <ItemStep
                key={items[active].id}
                fleetId={fleetId}
                item={items[active]}
                items={items}
                readOnly={data.readOnly}
                reason={data.reason}
                state={states[items[active].id] || {}}
                setState={setStateOf(items[active].id)}
                goTo={setActive}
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
                      <Box><ActionButton fleetId={fleetId} action="cycle" buttonProps={{ variant: 'contained' }} /></Box>
                    </>
                  )}
              </Stack>
            )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button disabled={active === 0} onClick={() => setActive(a => a - 1)}>Back</Button>
        <Button disabled={active === last} onClick={() => setActive(a => a + 1)}>Next</Button>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
